"""Polish the decoder of a trained autoencoder for truer colours. The encoder is not touched.

  python -B -u scripts/ai/mapgen/polish_decoder.py DATASET AUTOENCODER.pt OUT.pt [auto|cpu|cuda]
      [--minutes 30] [--batch 24] [--workers 6] [--check-every 250] [--gain 0.03]

The autoencoder turns a map into latent numbers and back. Its colours come back with a slight
tint: every channel is a little off on its own, which shows as a cast on grey rock and in dark
maps. This tool trains the decoder alone a little longer, with two more terms that the first
training does not have: one for the difference between the channels (the hue) and one that counts
an error against how bright the colour is (dark colours).

Because the encoder stays as it is, every latent grid stays what it was: the map network and the
objects network need no new training, and maps they draw simply come out in truer colours.

Writes OUT.pt in the layout of train_autoencoder.py and OUT.json with the held-out scores before
and after. install-decoder.ts makes it part of the installed model. When the polished decoder is not clearly better, or outlines got worse, nothing is
written and the exit status is 3. "Worse" is also checked on disturbed latents: maps come from
latents that another network drew, which are never as exact as those of the encoder.
"""
import argparse
import hashlib
import json
import os
import sys

import torch

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from gpu_budget import configure, mixed_precision, peak_mib, progress, resolve_device, training_lock  # noqa: E402
from exits import run  # noqa: E402
from clock import Clock  # noqa: E402
from data import SLICES, Crops, Library, featurise, split  # noqa: E402
from autoencoder import AutoEncoder, cosine, reconstruction_loss, scores  # noqa: E402
from steps import parameters  # noqa: E402
from steps import Steps  # noqa: E402

# A colour this dark or darker counts in full in the relative term.
DARK = .12
# How far the latents of the second check are moved, in spreads of a batch: the most the
# autoencoder itself was trained to bear.
DISTURBED = .2


def chroma(rgb):
    """Differences between the channels of colours [B, 3, H, W]: what the eye reads as hue."""
    return torch.stack((rgb[:, 0] - rgb[:, 1], rgb[:, 1] - rgb[:, 2], rgb[:, 2] - rgb[:, 0]), 1)


def colour_terms(out, target):
    """The two extra terms of the polish, each a mean over the painted pixels."""
    rgba = target[:, SLICES['rgba']]
    painted = (rgba[:, 3:4] > 0).float()
    count = painted.sum().clamp(min=1)
    drawn = out[:, SLICES['rgba']].float().sigmoid()
    hue = ((chroma(drawn[:, :3]) - chroma(rgba[:, :3])).abs() * painted).sum() / (3 * count)
    brightness = rgba[:, :3].mean(1, keepdim=True)
    dark = (((drawn[:, :3] - rgba[:, :3]).abs() / (brightness + DARK)) * painted).sum() / (3 * count)
    return hue, dark


@torch.no_grad()
def colour_scores(out, target):
    """Held-out colour quality as plain numbers: on opaque painted pixels."""
    rgba = target[:, SLICES['rgba']]
    opaque = rgba[:, 3] > .9
    if not opaque.any():
        return dict(tint=0., dark=0.)
    drawn = out[:, SLICES['rgba']].float().sigmoid()
    tint = (chroma(drawn[:, :3]) - chroma(rgba[:, :3])).abs().mean(1)
    brightness = rgba[:, :3].mean(1)
    relative = (drawn[:, :3] - rgba[:, :3]).abs().mean(1) / (brightness + DARK)
    shaded = opaque & (brightness > .08) & (brightness < .4)
    return dict(tint=tint[opaque].mean().item(), dark=relative[shaded].mean().item() if shaded.any() else 0.)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('dataset')
    parser.add_argument('autoencoder')
    parser.add_argument('out')
    parser.add_argument('device', nargs='?', default='auto')
    parser.add_argument('--minutes', type=float, default=30.)
    parser.add_argument('--batch', type=int, default=24)
    parser.add_argument('--workers', type=int, default=6)
    parser.add_argument('--crop', type=int, default=256)
    parser.add_argument('--lr', type=float, default=1e-4)
    parser.add_argument('--check-every', type=int, default=250, help='steps between two held-out checks')
    parser.add_argument('--gain', type=float, default=.03, help='how much better the colours must get to be kept (0.03 = 3 %%)')
    args = parser.parse_args()

    device = resolve_device(args.device)
    budget = configure(device)
    print('GPU budget', budget, flush=True)
    library = Library(args.dataset)
    train, held = split(library)
    saved = torch.load(args.autoencoder, map_location='cpu', weights_only=True)
    with open(args.autoencoder, 'rb') as f:
        source = hashlib.sha256(f.read()).hexdigest()  # install-decoder.ts: only that file may be replaced
    model = AutoEncoder(**saved['config'])
    model.load_state_dict(saved['model'])
    model = model.to(device)
    if device == 'cuda':
        model = model.to(memory_format=torch.channels_last)
    model.encoder.eval().requires_grad_(False)
    amp = mixed_precision(device)
    optimizer = torch.optim.AdamW(model.decoder.parameters(), lr=args.lr, weight_decay=.01, betas=(.9, .99), fused=device == 'cuda')
    print('Polishing', parameters(model.decoder), 'decoder parameters on', len(train), 'training maps', device, flush=True)

    # The same probe as the trainer: the same held-out crops in every process.
    probe_set = iter(Crops(library, held, args.crop, per_map=2, seed=1, fixed=True))
    probe = torch.stack([next(probe_set) for _ in range(192)])
    loader = torch.utils.data.DataLoader(Crops(library, train, args.crop, per_map=4, seed=3), batch_size=args.batch,
                                         num_workers=args.workers, persistent_workers=args.workers > 0,
                                         prefetch_factor=4 if args.workers else None, pin_memory=device == 'cuda')

    def ready(x):
        return x.contiguous(memory_format=torch.channels_last) if device == 'cuda' else x

    @torch.no_grad()
    def evaluate(disturb=0.):
        """Held-out scores of the decoder on the latents of the encoder, or with every latent moved
        by `disturb` spreads of its batch, always by the same noise."""
        model.decoder.eval()
        sums, count = {}, 0
        noise = torch.Generator(device=device).manual_seed(11)
        for part in probe.split(48):
            raw = part.to(device)
            x = featurise(raw)
            with torch.autocast('cuda', dtype=torch.bfloat16, enabled=amp):
                z, _ = model.encoder(ready(x))
                if disturb:
                    moved = torch.randn(z.shape, device=device, generator=noise) * z.float().std() * disturb
                    z = z + moved.to(z.dtype)
                out = model.decoder(z)
            loss, _ = reconstruction_loss(out, x, raw[:, 0].long())
            row = scores(out, x, raw[:, 0].long())
            row.update(colour_scores(out, x))
            row['loss'] = loss.item()
            for key, value in row.items():
                sums[key] = sums.get(key, 0.) + value * len(part)
            count += len(part)
        model.decoder.train()
        return {key: value / count for key, value in sums.items()}

    def merit(row):
        """What the polish is for: colour error, tint and the error of dark colours, lower is better."""
        return row['colour'] + row['tint'] + .1 * row['dark']

    before, shaken = evaluate(), evaluate(DISTURBED)
    print('Before', ' '.join('%s %.4f' % (k, before[k]) for k in ('kind', 'edge', 'iou', 'cover', 'colour', 'tint', 'dark')), flush=True)
    print('Before, disturbed', ' '.join('%s %.4f' % (k, shaken[k]) for k in ('kind', 'edge', 'colour', 'tint')), flush=True)
    best, best_row, best_state = merit(before), before, None
    clock = Clock()
    budget_seconds = args.minutes * 60
    step, check_every, history = 0, max(1, args.check_every), []

    def learn(raw, part):
        raw, share = raw[part].to(device, non_blocking=True), len(raw[part]) / len(raw)
        x = ready(featurise(raw))
        with torch.autocast('cuda', dtype=torch.bfloat16, enabled=amp):
            with torch.no_grad():
                mean, log_var = model.encoder(x)
                # Disturbed exactly as in training (autoencoder.py): the decoder must stay as
                # tolerant of latents that another network drew as it was.
                z = mean + torch.randn_like(mean) * (.5 * log_var).exp()
                spread = mean.float().std().to(z.dtype)
                z = z + torch.randn_like(z) * spread * .2 * torch.rand((len(z), 1, 1, 1), device=z.device, dtype=z.dtype)
            out = model.decoder(z)
        loss, _ = reconstruction_loss(out, x, raw[:, 0].long())
        hue, dark = colour_terms(out, x)
        return (loss + 4 * hue + .25 * dark) * share

    take_step = Steps('Polishing', model.decoder, optimizer, 2.)
    model.decoder.train()
    for raw in loader:
        elapsed = clock.read()
        if elapsed > budget_seconds:
            break
        for group in optimizer.param_groups:
            group['lr'] = args.lr * cosine(elapsed, budget_seconds, warmup=20, floor=.1)
        if take_step(len(raw), lambda part: learn(raw, part)) is None:
            continue
        step += 1
        if step % check_every == 0:
            row = evaluate()
            row.update(step=step, seconds=round(elapsed))
            history.append(row)
            print('Polish step', step, ' '.join('%s %.4f' % (k, row[k]) for k in ('kind', 'edge', 'iou', 'cover', 'colour', 'tint', 'dark')),
                  round(elapsed), 's', flush=True)
            progress(min(elapsed, budget_seconds), budget_seconds, 'polishing colours')
            # Truer colours must not be paid for with worse outlines, on exact latents or on
            # disturbed ones, and the colours of disturbed latents must not get worse either.
            sound = row['edge'] >= before['edge'] - .002 and row['kind'] >= before['kind'] - .0005
            if sound and merit(row) < best:
                rough = evaluate(DISTURBED)
                sound = (rough['edge'] >= shaken['edge'] - .003 and rough['kind'] >= shaken['kind'] - .001
                         and merit(rough) <= merit(shaken))
                row.update(disturbedEdge=rough['edge'], disturbedColour=rough['colour'])
            if sound and merit(row) < best:
                best, best_row = merit(row), row
                best_state = {k: v.detach().clone().cpu() for k, v in model.decoder.state_dict().items()}

    if best_state is None or best > merit(before) * (1 - args.gain):
        print('The polished decoder is not clearly better than the one it started from. Nothing is written.', flush=True)
        progress(1, 1, 'polishing colours')
        sys.stdout.flush()
        os._exit(3)
    state = dict(saved['model'])
    for key, value in best_state.items():
        state['decoder.' + key] = value
    scores_after = {k: v for k, v in best_row.items() if k not in ('step', 'seconds', 'disturbedEdge', 'disturbedColour')}
    report = dict(saved.get('report', {}))
    report.update(heldOutScores={**report.get('heldOutScores', {}), **scores_after},
                  polish=dict(source=source, steps=step, bestStep=best_row.get('step'), seconds=round(clock.seconds),
                              hardware=budget.get('name', 'cpu'), peakMiB=peak_mib(device), before=before, after=scores_after,
                              disturbedBefore=shaken, disturbedAfter=dict(edge=best_row.get('disturbedEdge'),
                                                                         colour=best_row.get('disturbedColour')),
                              history=history[-20:]))
    torch.save(dict(config=saved['config'], model=state, latent=saved['latent'], report=report), args.out + '.tmp')
    os.replace(args.out + '.tmp', args.out)
    with open(os.path.splitext(args.out)[0] + '.json', 'w', encoding='utf-8') as f:
        json.dump(report, f, indent=1)
    print('After', ' '.join('%s %.4f' % (k, scores_after[k]) for k in ('kind', 'edge', 'iou', 'cover', 'colour', 'tint', 'dark')), flush=True)
    print('Polish result', json.dumps(dict(colour=[round(before['colour'], 4), round(scores_after['colour'], 4)],
                                           tint=[round(before['tint'], 4), round(scores_after['tint'], 4)],
                                           dark=[round(before['dark'], 4), round(scores_after['dark'], 4)],
                                           edge=[round(before['edge'], 4), round(scores_after['edge'], 4)])), flush=True)
    progress(1, 1, 'polishing colours')
    # Worker processes of the loader would keep the interpreter alive on Windows.
    sys.stdout.flush()
    os._exit(0)


if __name__ == '__main__':
    lock = training_lock()
    run(main)
