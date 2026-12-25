"""Train the network that draws maps in latent space.

  python -B -u scripts/ai/mapgen/train_flow.py DATASET LATENTS_DIR OUT.pt [auto|cpu|cuda]
      [--minutes 120] [--width 128] [--cells 320000] [--checkpoint FILE] [--fingerprint TEXT]
      [--init TRAINED.pt | --compare TRAINED.pt]

With --init the network trains on from a trained one (for example the installed flow.pt) at half the
learning rate. What it starts from stays the result unless the run finds something better. A network
that cannot be trained on ends the run at once.

Whole map families are held out. The loss on them is measured with fixed noise at every check, the
best averaged weights are kept, and training stops early when that loss stops improving. The report
gives it for every mode as well, and the same for the network of --init or, for a network from
scratch, the network of --compare: both are scored on the same maps before the training.
"""
import argparse
import json
import math
import os
import sys

import numpy as np
import torch

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from gpu_budget import configure, mixed_precision, peak_mib, progress, resolve_device  # noqa: E402
from exits import run  # noqa: E402
from clock import Clock  # noqa: E402
from data import MARKER_OF_TEAM, MARKERS, MODES, NO_MODE, Library  # noqa: E402
from flow import LatentBank, MapNet, flow_loss, frame_planes, style_of, update_average  # noqa: E402
from latents import SIGNATURE  # noqa: E402
from palette import palette_of  # noqa: E402
from steps import (Best, Checkpoint, Steps, ahead, in_pieces, looks_every, number, on_device, parameters, per_mode,  # noqa: E402
                   pinned, rate, shown, trained_enough, twins)

CHECK_EVERY = looks_every(500)  # steps between two looks at the held-out maps
WIDTH, DEPTH = 128, 2


def marker_shares(library, indices):
    """Per mode, the share of the given maps that have at least one marker of each kind (the order
    of data.MARKERS): starts of each team, flags, kits. The worker reads from it what a map of a
    mode has to have: every CTF map of a library has both flags, hardly any deathmatch map has one."""
    seen, maps = {}, {}
    for index in indices:
        record = library.records[index]
        mode = MODES[record['mode']]
        has = np.zeros(len(MARKERS), bool)
        for team in record['spawns'][:, 0].tolist():
            plane = MARKER_OF_TEAM.get(int(team))
            if plane is not None:
                has[plane] = True
        seen[mode] = seen.get(mode, 0) + has
        maps[mode] = maps.get(mode, 0) + 1
    return {mode: [round(float(v), 4) for v in seen[mode] / maps[mode]] for mode in seen}


def marker_most(library, indices):
    """Per mode, how many markers of each kind a map has at most: the 95th percentile among the given
    maps that have the kind at all, at least one. The worker writes no more spawn points of a kind:
    an objects network that is denied what it expected (team flags in a deathmatch map) has been
    seen to repeat one kind forty times."""
    counts = {}
    for index in indices:
        record = library.records[index]
        row = np.zeros(len(MARKERS), int)
        for team in record['spawns'][:, 0].tolist():
            plane = MARKER_OF_TEAM.get(int(team))
            if plane is not None:
                row[plane] += 1
        counts.setdefault(MODES[record['mode']], []).append(row)
    most = {}
    for mode, rows in counts.items():
        rows = np.stack(rows)
        most[mode] = [max(1, int(np.ceil(np.quantile(rows[rows[:, k] > 0, k], .95)))) if (rows[:, k] > 0).any() else 1
                      for k in range(len(MARKERS))]
    return most



def start_from(net, file):
    """Put the weights of the trained network in `file` into `net`."""
    try:
        earlier = torch.load(file, map_location='cpu', weights_only=True)
        if earlier.get('config') != net.config:
            raise ValueError('it has another size')
        net.load_state_dict(earlier['model'])
    except Exception as error:
        raise SystemExit('The installed map network cannot be trained on (%s). Start a training from scratch.' % error)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('dataset')
    parser.add_argument('latents')
    parser.add_argument('out')
    parser.add_argument('device', nargs='?', default='auto')
    parser.add_argument('--minutes', type=float, default=120.)
    parser.add_argument('--width', type=int, default=WIDTH)
    parser.add_argument('--depth', type=int, default=DEPTH)
    parser.add_argument('--cells', type=int, default=320000, help='latent cells per batch')
    parser.add_argument('--lr', type=float, default=2e-4)
    parser.add_argument('--patience', type=int, default=12)
    parser.add_argument('--checkpoint')
    parser.add_argument('--fingerprint', default='')
    parser.add_argument('--init', help='a trained map network to train on from')
    parser.add_argument('--compare', help='a trained map network to be scored on the same held-out maps')
    args = parser.parse_args()

    device = resolve_device(args.device)
    budget = configure(device)
    print('GPU budget', budget, flush=True)
    # Maps come in many sizes. The cuDNN autotuner would time every convolution again for each
    # new size, which costs more than it saves: the first hundreds of steps took seconds each.
    torch.backends.cudnn.benchmark = False
    amp = mixed_precision(device)
    library = Library(args.dataset)
    bank = LatentBank(args.latents, library)
    train = bank.buckets(False, args.cells)
    held = bank.buckets(True, args.cells)
    maps = sum(len(ids) for ids, _, _ in train.values())
    if maps < 256 or not held:
        raise SystemExit('Not enough independent map families for the map network')
    seed = 20261220
    torch.manual_seed(seed)
    generator = torch.Generator(device=device).manual_seed(seed)
    net = MapNet(args.width, args.depth).to(device)
    average = MapNet(args.width, args.depth).to(device)
    average.load_state_dict(net.state_dict())
    average.requires_grad_(False)
    if device == 'cuda':
        net, average = net.to(memory_format=torch.channels_last), average.to(memory_format=torch.channels_last)
    optimizer = torch.optim.AdamW(net.parameters(), lr=args.lr, weight_decay=.01, betas=(.9, .99), fused=device == 'cuda')
    print('Map network', parameters(net), 'parameters', maps, 'training maps on', len(train), 'canvas sizes',
          sum(len(ids) for ids, _, _ in held.values()), 'held out', device, flush=True)
    # Training on: start from a trained network instead of from random weights.
    continued = bool(args.init)
    if continued:
        start_from(net, args.init)
        average.load_state_dict(net.state_dict())
        print('Map network trains on from', args.init, flush=True)

    # Small pictures of the training maps, so the worker can tell a near copy from a new map. Read
    # now: a missing file must not show after hours of training. A map with weight 0 was excluded since
    # the export and gives neither its size nor its style nor its colours to a drawing.
    known = [i for i in range(len(library)) if not bank.holdout[i] and bank.canvas[i] is not None and bank.weight[i] > 0]
    signatures = np.load(os.path.join(args.latents, 'signatures.npy'))
    if signatures.shape != (len(library), *SIGNATURE) or signatures.dtype != np.uint8:
        raise SystemExit('The terrain signatures do not belong to this dataset. Encode the library again.')
    signatures = torch.from_numpy(signatures[known])
    # What sizes and styles maps of each mode have, for "size: automatic" and for the style of a
    # new map. Training families only. The last number of a row is its place in `styles`.
    size_rows = {}
    for place_, index in enumerate(known):
        size_rows.setdefault(MODES[bank.mode[index]], []).append(
            [int(bank.sizes[index][0]), int(bank.sizes[index][1]), int(bank.taste[index]), int(bank.symmetric[index]), place_])
    styles = torch.stack([style_of(bank.normalise(bank.grid(index)[None])[0]) for index in known]).to(torch.float16)
    aspects = torch.tensor([bank.sizes[i][1] / bank.sizes[i][0] for i in known], dtype=torch.float32)
    # The colours of each of those maps, in the order of `styles`: a drawing is brought to the
    # palette of the map whose style it was given (palette.py).
    palettes = torch.stack([palette_of(library.planes(index)) for index in known]).float()
    markers, most = marker_shares(library, known), marker_most(library, known)

    # Every map is drawn in proportion to its weight: a canvas is picked by the weight it holds per
    # batch. A batch is one step whatever its size, and a batch of large maps is small, so a large
    # map moves the weights more than a small one: about in proportion to its area, as if every
    # latent cell of the library counted the same.
    canvases = list(train)
    share = np.array([train[c][1].sum() / train[c][2] for c in canvases])
    share /= share.sum()
    draws = {c: train[c][1] / train[c][1].sum() for c in canvases}

    # A fixed probe of held-out maps: the same maps, noise and times at every check.
    probe = []
    probe_rng = np.random.default_rng(seed + 1)
    for canvas, (ids, _, batch) in sorted(held.items()):
        chosen = probe_rng.permutation(ids)[:min(len(ids), 3 * batch)]
        parts = [chosen[start:start + batch] for start in range(0, len(chosen), batch)]
        probe += [(canvas, part, (torch.arange(len(part)) + .5) / len(part)) for part in parts]
    probe_maps = sum(len(ids) for _, ids, _ in probe)
    # Beside some of them a map of the same mode and size that is learned from, at the same time.
    time_of = {int(i): float(t) for _, ids, times in probe for i, t in zip(ids, times)}
    pairs = twins(list(time_of), known, lambda i: (bank.mode[i], bank.canvas[i]), probe_rng)
    seen = []
    for canvas in sorted({bank.canvas[i] for i, _ in pairs}):
        here, batch = [pair for pair in pairs if bank.canvas[pair[0]] == canvas], held[canvas][2]
        for start in range(0, len(here), batch):
            part = here[start:start + batch]
            seen.append((canvas, np.array([twin for _, twin in part]), torch.tensor([time_of[i] for i, _ in part])))

    @torch.no_grad()
    def losses_of(model, maps, noise_seed):
        """[(map, its loss), ...], always with the same noise."""
        model.eval()
        draw = torch.Generator(device=device).manual_seed(noise_seed)
        rows = []
        for canvas, ids, times in maps:
            batch, t = bank.batch(canvas, ids, np.zeros(len(ids), bool)), times.to(device)
            noise = torch.randn((len(ids), 16, *canvas), device=device, generator=draw)

            def losses(part):
                x, mode, taste, symmetry, sizes, style = on_device(batch, part, device)
                return flow_loss(model, x, mode, taste, symmetry, sizes, frame_planes(canvas, sizes, device), t=t[part],
                                 noise=noise[part], amp=amp, style=style).tolist()

            pieces = in_pieces(len(ids), losses)
            if pieces is None:
                raise RuntimeError('The held-out maps of the map network do not fit the memory of this graphics card')
            rows += zip(ids.tolist(), sum(pieces, []))
        return rows

    def held_out(model):
        """Mean loss over the probe, one vote per map, the same for every mode, and the loss of every map."""
        rows = losses_of(model, probe, seed + 2)
        return (number(sum(loss for _, loss in rows) / len(rows), 'Map network'),
                per_mode((bank.mode[i], loss, 1, 1) for i, loss in rows), dict(rows))

    clock = Clock()
    budget_seconds = args.minutes * 60
    step, best, history, installed = 0, Best(args.patience, 1e-5), [], None
    if args.compare and not continued:
        try:
            earlier = torch.load(args.compare, map_location='cpu', weights_only=True)
            if earlier.get('config') != net.config:
                raise ValueError('it has another size')
            average.load_state_dict(earlier['model'])
        except Exception as error:  # Without its number the new network is not refused.
            print('The earlier map network cannot be compared (%s).' % error, flush=True)
        else:
            installed = held_out(average)
            print('The earlier map network has held out', round(installed[0], 5), flush=True)
            print(shown(installed[1]), flush=True)
        average.load_state_dict(net.state_dict())
    if continued:
        # What the run starts from is its result unless something better turns up.
        installed = held_out(average)
        best.take(average, 0, *installed[:2])
        print('Map network starts at held out', round(best.score, 5), flush=True)
    clock.restart()  # these looks are not training time
    identity = '|'.join(map(str, (args.fingerprint, args.width, args.depth, args.cells, args.lr, maps, probe_maps)
                            + (('on',) if continued else ())))
    checkpoint = Checkpoint(args.checkpoint)
    saved = checkpoint.read(identity)
    if saved:
        net.load_state_dict(saved['net'])
        average.load_state_dict(saved['average'])
        optimizer.load_state_dict(saved['optimizer'])
        best.restore(saved['best'])
        step, history = saved['step'], saved['history']
        clock.restart(saved['elapsed'])
        # A continued run must not draw the maps, noise and times of its first steps again.
        generator.manual_seed(seed + step)
        torch.manual_seed(seed + step)
        print('Map network resumed at step', step, 'after', round(saved['elapsed']), 's', flush=True)

    def batches(rng):
        while True:
            canvas = canvases[rng.choice(len(canvases), p=share)]
            ids, _, batch = train[canvas]
            chosen = ids[rng.choice(len(ids), size=batch, p=draws[canvas])]
            yield canvas, pinned(bank.batch(canvas, chosen, rng.random(batch) < .5), device)

    def learn(canvas, batch, part):
        x, mode, taste, symmetry, sizes, style = on_device(batch, part, device)
        n = len(x)
        # Classifier-free guidance needs a path without each label.
        mode = torch.where(torch.rand(n, device=device, generator=generator) < .12, torch.full_like(mode, NO_MODE), mode)
        taste = torch.where(torch.rand(n, device=device, generator=generator) < .2, torch.zeros_like(taste), taste)
        symmetry = torch.where(torch.rand(n, device=device, generator=generator) < .2, torch.zeros_like(symmetry), symmetry)
        # One map in ten is drawn without its style, so the network can also work without one.
        style = torch.where(torch.rand((n, 1), device=device, generator=generator) < .1,
                            torch.full_like(style, math.nan), style)
        return flow_loss(net, x, mode, taste, symmetry, sizes, frame_planes(canvas, sizes, device), generator, amp=amp,
                         style=style).sum() / len(batch[0])

    running = 0.
    take_step = Steps('Map network', net, optimizer, 1.)
    for canvas, batch in ahead(batches(np.random.default_rng(seed + step))):
        elapsed = clock.read()
        if elapsed > budget_seconds:
            break
        net.train()
        for group in optimizer.param_groups:
            group['lr'] = rate(args.lr, step, elapsed, budget_seconds, gentle=continued)
        loss = take_step(len(batch[0]), lambda part: learn(canvas, batch, part))
        if loss is None:
            continue
        step += 1
        update_average(average, net, min(.9998, (1 + step) / (10 + step)))
        running += loss
        if step % CHECK_EVERY == 0:
            error, modes, loss_of = held_out(average)
            history.append((step, round(running / CHECK_EVERY, 5), round(error, 5), round(elapsed)))
            print('Map network step', step, 'train', history[-1][1], 'held out', history[-1][2], round(elapsed), 's', flush=True)
            print(shown(modes), flush=True)
            if pairs:
                print('  %d pairs of like maps: held out %.4f, learned from %.4f' % (
                    len(pairs), sum(loss_of[i] for i, _ in pairs) / len(pairs),
                    sum(loss for _, loss in losses_of(average, seen, seed + 3)) / len(pairs)), flush=True)
            running = 0.
            progress(min(elapsed, budget_seconds), budget_seconds, 'map network')
            stop = best.look(average, step, error, modes)
            checkpoint.write(dict(identity=identity, net=net.state_dict(), average=average.state_dict(),
                                  optimizer=optimizer.state_dict(), step=step, best=best.state(), history=history,
                                  elapsed=elapsed), now=stop)
            if stop:
                print('Map network stopped early at step', step, flush=True)
                break

    trained_enough('map network', step)
    if best.weights is None:
        best.take(average, step, *held_out(average)[:2])
    report = dict(version=1, config=net.config, params=parameters(net), steps=step, bestStep=best.step, heldOutLoss=best.score,
                  perMode=best.modes, compared=installed and dict(
                      maps=probe_maps, installed=dict(loss=installed[0], perMode=installed[1]),
                      now=dict(loss=best.score, perMode=best.modes)),
                  seconds=round(clock.seconds), hardware=budget.get('name', 'cpu'), peakMiB=peak_mib(device),
                  train=maps, heldOut=probe_maps, history=history[-40:], continued=continued,
                  modes={mode: len(rows) for mode, rows in size_rows.items()})
    torch.save(dict(config=net.config, model=best.weights, mean=bank.mean, std=bank.std, empty=bank.empty,
                    sizes=size_rows, styles=styles, palettes=palettes, markers=markers, markerMost=most,
                    signatures=signatures, aspects=aspects, report=report), args.out + '.tmp')
    os.replace(args.out + '.tmp', args.out)
    with open(os.path.splitext(args.out)[0] + '.json', 'w', encoding='utf-8') as f:
        json.dump(report, f, indent=1)
    print('Map network result', json.dumps({k: report[k] for k in ('params', 'steps', 'bestStep', 'heldOutLoss', 'seconds')}),
          flush=True)
    progress(1, 1, 'map network')


if __name__ == '__main__':
    run(main)
