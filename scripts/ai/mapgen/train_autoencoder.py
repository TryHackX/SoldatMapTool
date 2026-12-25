"""Train the Map AI autoencoder on random crops of the exported library.

  python -B -u scripts/ai/mapgen/train_autoencoder.py DATASET OUT.pt [auto|cpu|cuda]
      [--minutes 45] [--batch 24] [--workers 6] [--checkpoint FILE] [--fingerprint TEXT] [--sheet PNG]
      [--compare INSTALLED.pt --lineage LINEAGE.json]

Whole map families are held out. The report (OUT.json) gives, on held-out crops: kind accuracy
overall and within two pixels of an outline, surface overlap, coverage error at outlines, colour
error, the error of the texture slopes, the share of painted ground where the texture's phase is
known, and how many invisible collision pixels are found.

With --compare the installed autoencoder is scored beside the new one, on the same crops of held-out
maps that it did not learn from either (its lineage.json says which it did).
"""
import argparse
import json
import os
import sys

import torch

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from gpu_budget import configure, mixed_precision, peak_mib, progress, resolve_device  # noqa: E402
from exits import run  # noqa: E402
from clock import Clock  # noqa: E402
from data import Crops, Library, featurise, split  # noqa: E402
from autoencoder import AutoEncoder, cosine, kl_loss, reconstruction_loss, scores  # noqa: E402
from steps import Checkpoint, Steps, helpers, looks_every, number, parameters, trained_enough  # noqa: E402

CHECK_EVERY = looks_every(250)  # steps between two looks at the held-out maps
LOOK = 12  # crops judged at once: a look has to fit wherever a batch learned from in pieces does
PROBE = 192  # crops of held-out maps in such a look
COMPARED = 384  # maps on which the installed autoencoder is compared, one crop of each


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('dataset')
    parser.add_argument('out')
    parser.add_argument('device', nargs='?', default='auto')
    parser.add_argument('--minutes', type=float, default=45.)
    parser.add_argument('--batch', type=int, default=24)
    parser.add_argument('--workers', type=int, default=6)
    parser.add_argument('--crop', type=int, default=256)
    parser.add_argument('--lr', type=float, default=3e-4)
    parser.add_argument('--kl', type=float, default=5e-4)
    parser.add_argument('--checkpoint')
    parser.add_argument('--fingerprint', default='')
    parser.add_argument('--sheet')
    parser.add_argument('--compare', help='the installed autoencoder, to be scored beside the new one')
    parser.add_argument('--lineage', help='the record of the maps the installed autoencoder learned from')
    args = parser.parse_args()

    device = resolve_device(args.device)
    budget = configure(device)
    print('GPU budget', budget, flush=True)
    library = Library(args.dataset)
    train, held = split(library)
    if len(train) < 64 or len(held) < 8:
        raise SystemExit('Not enough independent map families for the autoencoder')
    torch.manual_seed(20261220)
    model = AutoEncoder().to(device)
    if device == 'cuda':
        model = model.to(memory_format=torch.channels_last)
    amp = mixed_precision(device)
    optimizer = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=.01, betas=(.9, .99), fused=device == 'cuda')
    print('Autoencoder', parameters(model.encoder), '+', parameters(model.decoder), 'parameters', len(train), 'training maps',
          len(held), 'held out', device, flush=True)

    # A fixed probe of held-out maps: the same crops at every check.
    probe_set = iter(Crops(library, held, args.crop, per_map=2, seed=1, fixed=True))
    probe = torch.stack([next(probe_set) for _ in range(PROBE)])
    loader = torch.utils.data.DataLoader(Crops(library, train, args.crop, per_map=4, seed=2), batch_size=args.batch,
                                         num_workers=helpers(args.workers), persistent_workers=args.workers > 0,
                                         prefetch_factor=4 if args.workers else None, pin_memory=device == 'cuda')

    @torch.no_grad()
    def evaluate(model, parts):
        model.eval()
        sums, count = {}, 0
        for part in parts:
            raw = part.to(device)
            x = featurise(raw)
            with torch.autocast('cuda', dtype=torch.bfloat16, enabled=amp):
                out, _, _ = model(x.contiguous(memory_format=torch.channels_last) if device == 'cuda' else x, sample=False)
            loss, _ = reconstruction_loss(out, x, raw[:, 0].long())
            row = scores(out, x, raw[:, 0].long())
            row['loss'] = loss.item()
            for key, value in row.items():
                sums[key] = sums.get(key, 0.) + value * len(part)
            count += len(part)
        model.train()
        number(sums['loss'], 'Autoencoder')
        return {key: value / count for key, value in sums.items()}

    compared = None
    if args.compare:
        try:
            saved = torch.load(args.compare, map_location='cpu', weights_only=True)
            installed = AutoEncoder(**saved['config'])
            installed.load_state_dict(saved['model'])
            with open(args.lineage, encoding='utf-8') as f:
                learned = set(json.load(f)['encoder'])
        except Exception as error:  # Without its scores the new autoencoder is not refused.
            print('The installed autoencoder cannot be compared (%s).' % error, flush=True)
        else:
            known = {r['family'] for r in library.records if r['key'] in learned}
            fresh = Crops(library, [i for i in held if library.records[i]['family'] not in known], args.crop, seed=4)
            if fresh.indices:
                installed = installed.to(device)
                compared = dict(maps=min(COMPARED, len(fresh.indices)),
                                installed=evaluate(installed, fresh.one_of_each(COMPARED, LOOK)))
            del installed

    clock = Clock()
    budget_seconds = args.minutes * 60
    step, history = 0, []
    identity = '|'.join(map(str, (args.fingerprint, args.batch, args.crop, args.lr, args.kl, len(train), len(held),
                                  json.dumps(model.config, sort_keys=True))))
    checkpoint = Checkpoint(args.checkpoint)
    saved = checkpoint.read(identity)
    if saved:
        model.load_state_dict(saved['model'])
        optimizer.load_state_dict(saved['optimizer'])
        step, history = saved['step'], saved['history']
        clock.restart(saved['elapsed'])
        print('Autoencoder resumed at step', step, 'after', round(saved['elapsed']), 's', flush=True)

    def learn(raw, part, terms):
        raw, share = raw[part].to(device, non_blocking=True), len(raw[part]) / len(raw)
        x = featurise(raw)
        if device == 'cuda':
            x = x.contiguous(memory_format=torch.channels_last)
        with torch.autocast('cuda', dtype=torch.bfloat16, enabled=amp):
            out, mean, log_var = model(x)
        loss, parts = reconstruction_loss(out, x, raw[:, 0].long())
        if part.start == 0:
            terms.clear()  # a second attempt in smaller pieces
        terms.append((share, parts))
        return (loss + args.kl * kl_loss(mean, log_var)) * share

    # Steps per second are only known after a while. The schedule follows the clock instead.
    running, parts_sum = 0., {}
    take_step = Steps('Autoencoder', model, optimizer, 2.)
    model.train()
    for raw in loader:
        elapsed = clock.read()
        if elapsed > budget_seconds:
            break
        for group in optimizer.param_groups:
            group['lr'] = args.lr * cosine(elapsed, budget_seconds, warmup=20)
        terms = []
        loss = take_step(len(raw), lambda part: learn(raw, part, terms))
        if loss is None:
            continue
        step += 1
        running += loss
        for share, parts in terms:
            for key, value in parts.items():
                parts_sum[key] = parts_sum.get(key, 0.) + value.item() * share
        if step % CHECK_EVERY == 0:
            row = evaluate(model, probe.split(LOOK))
            row.update(step=step, train=running / CHECK_EVERY, seconds=round(elapsed))
            history.append(row)
            print('Autoencoder step', step, 'train', round(row['train'], 4),
                  ' '.join('%s %.4f' % (k, v / CHECK_EVERY) for k, v in parts_sum.items()), flush=True)
            print('  held out', ' '.join('%s %.4f' % (k, row[k]) for k in
                                          ('loss', 'kind', 'edge', 'hazard', 'iou', 'cover', 'colour', 'decor', 'scenery',
                                           'slope', 'placed', 'hidden')),
                  round(elapsed), 's', flush=True)
            running, parts_sum = 0., {}
            progress(min(elapsed, budget_seconds), budget_seconds, 'autoencoder')
            checkpoint.write(dict(identity=identity, model=model.state_dict(), optimizer=optimizer.state_dict(), step=step,
                                  history=history, elapsed=elapsed))

    trained_enough('autoencoder', step)
    final = evaluate(model, probe.split(LOOK))
    if compared:
        compared['now'] = evaluate(model, fresh.one_of_each(COMPARED, LOOK))
        print('Beside the installed one on', compared['maps'], 'maps neither learned from:',
              ' '.join('%s %.4f (installed %.4f)' % (k, compared['now'][k], compared['installed'][k]) for k in ('edge', 'colour')),
              flush=True)
    # Scale of the latent space, for the network that draws in it.
    model.eval()
    means = []
    with torch.no_grad():
        for part in probe.split(LOOK):
            x = featurise(part.to(device))
            with torch.autocast('cuda', dtype=torch.bfloat16, enabled=amp):
                means.append(model.encoder(x)[0].float())
        z = torch.cat(means)
        empty = model.encoder(featurise(torch.zeros_like(probe[:1]).to(device)))[0].float()
    stats = dict(mean=z.mean((0, 2, 3)).tolist(), std=z.std((0, 2, 3)).tolist(),
                 empty=empty[0, :, 8:-8, 8:-8].mean((1, 2)).tolist())
    report = dict(version=1, config=model.config, steps=step, seconds=round(clock.seconds),
                  hardware=budget.get('name', 'cpu'), peakMiB=peak_mib(device), train=len(train), heldOut=len(held),
                  encoderParams=parameters(model.encoder), decoderParams=parameters(model.decoder),
                  heldOutScores=final, compared=compared, latent=stats, history=history[-20:])
    torch.save(dict(config=model.config, model=model.state_dict(), latent=stats, report=report), args.out + '.tmp')
    os.replace(args.out + '.tmp', args.out)
    with open(os.path.splitext(args.out)[0] + '.json', 'w', encoding='utf-8') as f:
        json.dump(report, f, indent=1)
    print('Autoencoder result', json.dumps(final), flush=True)
    if args.sheet:
        try:
            from view import reconstruction_sheet
            reconstruction_sheet(model, probe[:12].to(device), args.sheet, amp)
        except Exception as error:  # Only a picture to look at: the network is saved.
            print('The picture of the reconstructions could not be drawn (%s: %s).' % (type(error).__name__, error), flush=True)
    progress(1, 1, 'autoencoder')
    # Worker processes of the loader would keep the interpreter alive on Windows.
    os._exit(0)


if __name__ == '__main__':
    run(main)
