"""Train the transformer that writes a map's globals, palette and props.

  python -B -u scripts/ai/mapgen/train_objects.py DATASET LATENTS_DIR OUT.pt [auto|cpu|cuda]
      [--minutes 60] [--tokens 14000] [--checkpoint FILE] [--fingerprint TEXT]
      [--init TRAINED.pt | --compare TRAINED.pt]

With --init the network trains on from a trained one (for example the installed objects.pt) at half
the learning rate. Pictures, textures and colours are matched by name, so it also works after the
library changed: what is new starts from fresh weights. A network that cannot be trained on ends the
run at once.

The first run tokenises the library (LATENTS_DIR/objects.bin, objects.json; made again when the
dataset or the fingerprint changes). Whole map families are held out, and the weights with the best
held-out likelihood are kept. The report gives it for every mode as well.

The network of --init, or for one from scratch the network of --compare, is scored beside the new
one: on the same held-out maps, and on the pictures, textures and colours that both know. A name it
never learned would count against it however well it does everything else.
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
from data import Library  # noqa: E402
from flow import LatentBank  # noqa: E402
from texts import in_english  # noqa: E402
from objects import VOCABULARY_VERSION, ObjectsNet, Vocabulary, build_vocabulary, known_tokens, tokenise, train_on  # noqa: E402
from steps import (Best, Checkpoint, Steps, ahead, curve_of, in_pieces, looks_every, number, on_device, parameters, per_mode,  # noqa: E402
                   pinned, rate, shown, trained_enough, twins)

CHECK_EVERY = looks_every(400)  # steps between two looks at the held-out maps
WIDTH, LAYERS = 384, 8


def build_tokens(library, bank, folder, fingerprint=''):
    """Tokenise every map, as it is and mirrored. Returns the vocabulary, the token store and its index.
    A store is used again only for the same rows and the same fingerprint (the driver's digest of
    the code and of what the tokens depend on)."""
    path = os.path.join(folder, 'objects.json')
    store = os.path.join(folder, 'objects.bin')
    if os.path.exists(path) and os.path.exists(store):
        try:
            with open(path, encoding='utf-8') as f:
                saved = json.load(f)
            index = saved['index']
            whole = (len(index) == len(library) and os.path.getsize(store) == 2 * (index[-1][2] + index[-1][3]))
            if (whole and saved.get('maps') == len(library) and saved.get('dataset') == library.meta['identity']
                    and saved.get('version') == VOCABULARY_VERSION and saved.get('fingerprint') == fingerprint):
                return Vocabulary.from_json(saved), np.memmap(store, dtype=np.int16, mode='r'), index
        except (ValueError, KeyError, IndexError, TypeError, OSError):
            pass  # A store that was cut off while it was written is simply made again.
    print('Tokenising', len(library), 'maps', flush=True)
    rows = [library.row(i) for i in range(len(library))]
    vocab = build_vocabulary((row for row in rows if not row['holdout'] and row['weight'] > 0), library.meta.get('boxes'))
    index = []
    with open(store + '.tmp', 'wb') as f:
        at = 0
        for i, row in enumerate(rows):
            entry = []
            for mirrored in (False, True):
                tokens = tokenise(vocab, row, bank.rows[i].get('stretch', 0.), mirrored)
                f.write(tokens.tobytes())
                entry += [at, len(tokens)]
                at += len(tokens)
            index.append(entry)
    os.replace(store + '.tmp', store)
    with open(path + '.tmp', 'w', encoding='utf-8') as f:
        json.dump(dict(vocab.to_json(), maps=len(library), dataset=library.meta['identity'], fingerprint=fingerprint,
                       index=index), f)
    os.replace(path + '.tmp', path)
    print('Vocabulary', len(vocab.assets), 'pictures', len(vocab.textures), 'textures', vocab.size, 'tokens', flush=True)
    return vocab, np.memmap(store, dtype=np.int16, mode='r'), index


def adds_fields(earlier, vocab):
    """Whether `train_on` from the network file `earlier` leaves fields of `vocab` untrained: a
    network of vocabulary version 4 has no tint, no collider, no turn against the surface and five
    of the eight support classes of version 5."""
    return vocab.version >= 5 and Vocabulary.from_json(earlier.get('vocabulary') or {}).version < 5


def start_may_win(continued, migrated):
    """Whether the weights a run starts from compete for its result. A network that trains on from
    one of the same vocabulary cannot come out worse than it started. One carried into a larger
    vocabulary starts with untrained fields: its result must be weights scored after an update."""
    return continued and not migrated


def network(sizes, width, layers):
    return ObjectsNet(sizes, d=width, layers=layers, heads=max(1, width // 64))


def start_from(net, vocab, file):
    """Put the weights of the trained network in `file` into `net`. Returns what is in the file and the share
    of the pictures, textures and colours that it knew."""
    try:
        earlier = torch.load(file, map_location='cpu', weights_only=True)
        return earlier, train_on(net, vocab, earlier)
    except Exception as error:
        raise SystemExit(in_english('the_installed_objects_network_cannot', reason=error))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('dataset')
    parser.add_argument('latents')
    parser.add_argument('out')
    parser.add_argument('device', nargs='?', default='auto')
    parser.add_argument('--minutes', type=float, default=60.)
    parser.add_argument('--tokens', type=int, default=14000, help='tokens per batch, padding included')
    parser.add_argument('--cells', type=int, default=60000, help='latent cells per batch, padding included')
    parser.add_argument('--width', type=int, default=WIDTH)
    parser.add_argument('--layers', type=int, default=LAYERS)
    parser.add_argument('--lr', type=float, default=3e-4)
    parser.add_argument('--patience', type=int, default=10)
    parser.add_argument('--checkpoint')
    parser.add_argument('--fingerprint', default='')
    parser.add_argument('--init', help='a trained objects network to train on from')
    parser.add_argument('--compare', help='a trained objects network to be scored on the same held-out maps')
    args = parser.parse_args()

    device = resolve_device(args.device)
    budget = configure(device)
    print('GPU budget', budget, flush=True)
    # Maps and their token sequences come in many sizes. The cuDNN autotuner would time every convolution again for each
    # new size, which costs more than it saves: the first hundreds of steps took seconds each.
    torch.backends.cudnn.benchmark = False
    amp = mixed_precision(device)
    library = Library(args.dataset)
    bank = LatentBank(args.latents, library)
    vocab, store, index = build_tokens(library, bank, args.latents, args.fingerprint)
    usable = np.array([c is not None for c in bank.canvas])
    train = np.where(~bank.holdout & usable)[0]
    held = np.where(bank.holdout & usable)[0]
    if len(train) < 256 or len(held) < 16:
        raise SystemExit('Not enough independent map families for the objects network')
    seed = 20261220
    torch.manual_seed(seed)
    rng = np.random.default_rng(seed)
    net = network(vocab.sizes, args.width, args.layers).to(device)
    optimizer = torch.optim.AdamW(net.parameters(), lr=args.lr, weight_decay=.05, betas=(.9, .98), fused=device == 'cuda')
    print('Objects network', parameters(net), 'parameters', len(train), 'training maps', len(held), 'held out', device, flush=True)
    # Training on: start from a trained network. Its tokens are matched by what they mean.
    continued, migrated = bool(args.init), False
    if continued:
        earlier, known = start_from(net, vocab, args.init)
        migrated = adds_fields(earlier, vocab)
        if migrated:
            print('Objects network: the vocabulary grew since the installed network, and its new fields start '
                  'untrained, so the weights it starts from cannot be the result', flush=True)
        print('Objects network trains on from %s (%d %% of the pictures, textures and colours were known to it)'
              % (args.init, round(100 * known)), flush=True)

    lengths = np.array([row[1] for row in index])
    heights = np.array([row['h'] + row['h'] % 2 for row in bank.rows])
    widths = np.array([row['w'] + row['w'] % 2 for row in bank.rows])

    def batches(ids):
        """Pack maps of similar shape and length into batches under the token and cell budgets.

        A batch is padded to its longest sequence and to its tallest and its widest grid, so that
        product is what counts: a tall map and a wide map of the same area pad to a far larger one.
        Maps of one canvas size come together first, then by length."""
        order = sorted(ids, key=lambda i: (bank.canvas[i], lengths[i]))
        batch, longest, tall, wide = [], 0, 0, 0
        for i in order:
            n, h, w = max(longest, lengths[i]), max(tall, heights[i]), max(wide, widths[i])
            if batch and ((len(batch) + 1) * n > args.tokens or (len(batch) + 1) * h * w > args.cells):
                yield batch
                batch, n, h, w = [], lengths[i], heights[i], widths[i]
            batch.append(i)
            longest, tall, wide = n, h, w
        if batch:
            yield batch

    def load(ids, mirrored):
        """Tokens, latents, mask, mode and taste of a batch."""
        ids = np.asarray(ids)
        grids = [bank.grid(int(i), bool(m)) for i, m in zip(ids, mirrored)]
        h = max(g.shape[1] for g in grids)
        w = max(g.shape[2] for g in grids)
        h, w = h + h % 2, w + w % 2
        latents = torch.zeros((len(ids), 16, h, w))
        mask = torch.zeros((len(ids), h, w), dtype=torch.bool)
        for k, g in enumerate(grids):
            latents[k, :, :g.shape[1], :g.shape[2]] = bank.normalise(g[None])[0]
            mask[k, :g.shape[1], :g.shape[2]] = True
        longest = max(index[i][1 + 2 * int(m)] for i, m in zip(ids, mirrored))
        tokens = torch.zeros((len(ids), longest), dtype=torch.long)
        for k, (i, m) in enumerate(zip(ids, mirrored)):
            at, n = index[i][2 * int(m)], index[i][1 + 2 * int(m)]
            tokens[k, :n] = torch.from_numpy(np.asarray(store[at:at + n], np.int64))
        return tokens, latents, mask, torch.from_numpy(bank.mode[ids]), torch.from_numpy(bank.taste[ids])

    def by_mode(ids):
        """Batches of one mode each, so that every mode has a score of its own."""
        ids = np.asarray(ids)
        return [[int(i) for i in batch] for mode in np.unique(bank.mode[ids]) for batch in batches(ids[bank.mode[ids] == mode])]

    # Up to 600 held-out maps. Those that have a map of the same mode and size among the maps learned
    # from come first, in batches of their own, and are scored beside those maps.
    chosen = rng.permutation(held)[:600]
    pairs = twins(chosen, train, lambda i: (bank.mode[i], bank.canvas[i]), rng)
    probe = by_mode([i for i, _ in pairs]) if pairs else []
    paired = len(probe)
    probe += by_mode(np.setdiff1d(chosen, [i for i, _ in pairs]))
    seen = by_mode([twin for _, twin in pairs]) if pairs else []

    @torch.no_grad()
    def score(ids, model, known=None):
        """Sum of the loss and number of tokens per field of one held-out batch, or None when it does
        not fit the memory."""
        batch = load(ids, np.zeros(len(ids), bool))

        def losses(part):
            tokens, latents, mask, mode, taste = on_device(batch, part, device)
            with torch.autocast('cuda', dtype=torch.bfloat16, enabled=amp):
                memory, memory_mask = model.encode_map(latents, mask, mode, taste)
                _, parts = model.loss(tokens, memory, memory_mask, known)
            return {name: (nll.item(), n) for name, (nll, n) in parts.items()}

        pieces = in_pieces(len(ids), losses)
        if pieces is None:
            return None
        return {name: tuple(map(sum, zip(*(piece[name] for piece in pieces if name in piece))))
                for name in {name for piece in pieces for name in piece}}

    def held_out(model, maps, known=None):
        """Loss over batches of maps, per field, per mode and [mode, loss, tokens, maps] of every batch,
        or None when a batch did not fit this time: a score over fewer maps must never be compared
        with one over all of them."""
        model.eval()
        fields, rows = {}, []
        for ids in maps:
            parts = score(ids, model, known)
            if parts is None:
                break
            for name, (nll, n) in parts.items():
                old = fields.get(name, (0., 0))
                fields[name] = (old[0] + nll, old[1] + n)
            rows.append((bank.mode[ids[0]], sum(nll for nll, _ in parts.values()), sum(n for _, n in parts.values()), len(ids)))
        model.train()
        if len(rows) < len(maps):
            return None
        return number(mean(rows), 'Objects network'), {name: nll / n for name, (nll, n) in fields.items()}, per_mode(rows), rows

    def mean(rows):
        return sum(row[1] for row in rows) / sum(row[2] for row in rows)

    # A map is drawn by its weight, a little more often when it has much scenery to learn from.
    draw = bank.weight[train] * (1 + lengths[train] / 400) ** .5
    draw = draw / draw.sum()
    clock = Clock()
    budget_seconds = args.minutes * 60
    step, best, history, installed = 0, Best(args.patience, 1e-4), [], None
    identity = '|'.join(map(str, (args.fingerprint, args.width, args.layers, args.tokens, args.lr, len(train), len(held), vocab.size)
                            + (('on',) if continued else ()) + (('migrated',) if migrated else ())))
    checkpoint = Checkpoint(args.checkpoint)
    saved = checkpoint.read(identity)
    # Which held-out maps are scored is settled once, before anything is compared: a batch that
    # does not fit the memory now is left out for good, and an interrupted run keeps its probe.
    if saved:
        probe, paired = saved['probe'], saved['paired']
    else:
        net.eval()
        fitting = [ids for ids in probe if score(ids, net) is not None]
        net.train()
        if len(fitting) < len(probe):
            print('Objects network:', len(probe) - len(fitting), 'held-out batch(es) do not fit the memory and are not in the score',
                  flush=True)
            paired = sum(ids in fitting for ids in probe[:paired])
        probe = fitting
    if not probe:
        raise RuntimeError('No held-out batch of the objects network fits the memory of this graphics card')
    probe_maps = sum(len(ids) for ids in probe)
    judged = net if continued and not migrated else None
    if args.compare and not continued:
        judged = ObjectsNet(**net.config).to(device)
        try:
            earlier = torch.load(args.compare, map_location='cpu', weights_only=True)
            train_on(judged, vocab, earlier)
            if adds_fields(earlier, vocab):
                raise ValueError('its vocabulary has fewer fields')
        except Exception as error:  # Without its number the new network is not refused.
            print('The earlier objects network cannot be compared (%s).' % error, flush=True)
            judged = None
    if judged is not None:
        both = known_tokens(vocab, earlier).to(device)
        installed = held_out(judged, probe, both)
        if installed is None:
            raise RuntimeError('The held-out maps of the objects network do not fit the memory of this graphics card')
        print('The earlier objects network has held out', round(installed[0], 4), 'on what both know', flush=True)
        print(shown(installed[2]), flush=True)
        del judged
    if start_may_win(continued, migrated):
        # What the run starts from is its result unless something better turns up.
        first = held_out(net, probe)
        if first is None:
            raise RuntimeError('The held-out maps of the objects network do not fit the memory of this graphics card')
        best.take(net, 0, first[0])
        print('Objects network starts at held out', round(best.score, 4), flush=True)
    clock.restart()  # settling the probe is not training time
    if saved:
        net.load_state_dict(saved['net'])
        optimizer.load_state_dict(saved['optimizer'])
        best.restore(saved['best'])
        step, history = saved['step'], saved['history']
        clock.restart(saved['elapsed'])
        # A continued run must not draw the maps of its first steps again.
        rng = np.random.default_rng(seed + step)
        torch.manual_seed(seed + step)
        print('Objects network resumed at step', step, 'after', round(saved['elapsed']), 's', flush=True)

    def groups():
        while True:
            pool = train[rng.choice(len(train), size=min(len(train), 2048), p=draw)]
            packed = list(batches(pool))
            rng.shuffle(packed)
            for ids in packed:
                yield pinned(load(ids, rng.random(len(ids)) < .5), device)

    field_of = net.field_of.cpu()

    def learn(batch, part):
        tokens, latents, mask, mode, taste = on_device(batch, part, device)
        # Generated latents are never exact. A little noise keeps the reader from relying on details.
        latents = latents + .15 * torch.randn_like(latents) * torch.rand((len(latents), 1, 1, 1), device=device)
        with torch.autocast('cuda', dtype=torch.bfloat16, enabled=amp):
            memory, memory_mask = net.encode_map(latents, mask, mode, taste)
            loss, parts = net.loss(tokens, memory, memory_mask)
        # A mean over tokens: a piece counts by its share of the tokens of the batch.
        return loss * sum(n for _, n in parts.values()) / max(1, int((field_of[batch[0][:, 1:]] > 0).sum()))

    running = 0.
    take_step = Steps('Objects network', net, optimizer, 1.)
    net.train()
    for batch in ahead(groups()):
        elapsed = clock.read()
        if elapsed > budget_seconds:
            break
        for group in optimizer.param_groups:
            group['lr'] = rate(args.lr, step, elapsed, budget_seconds, gentle=continued)
        loss = take_step(len(batch[0]), lambda part: learn(batch, part))
        if loss is None:
            continue
        step += 1
        running += loss
        if step % CHECK_EVERY == 0:
            checked = held_out(net, probe)
            if checked is None:
                # Not all of the probe fitted this time: no score, and nothing is decided on it.
                print('Objects step', step, 'train', round(running / CHECK_EVERY, 4), 'held out not scored (memory)',
                      round(elapsed), 's', flush=True)
                running = 0.
                continue
            error, per_field, modes, rows = checked
            beside = held_out(net, seen) if paired else None
            curves = (mean(rows[:paired]), beside[0]) if beside else ()
            history.append((step, round(running / CHECK_EVERY, 4), round(error, 4), round(elapsed), *(round(loss, 5) for loss in curves)))
            print('Objects step', step, 'train', history[-1][1], 'held out', history[-1][2], round(elapsed), 's', flush=True)
            print('  ', ' '.join('%s %.2f' % (name, value) for name, value in per_field.items()), flush=True)
            print(shown(modes), flush=True)
            if curves:
                print('  %d pairs of like maps: held out %.4f, learned from %.4f' % (len(pairs), *curves), flush=True)
            running = 0.
            progress(min(elapsed, budget_seconds), budget_seconds, 'objects network')
            stop = best.look(net, step, error)
            checkpoint.write(dict(identity=identity, net=net.state_dict(), optimizer=optimizer.state_dict(), step=step,
                                  best=best.state(), history=history, elapsed=elapsed, probe=probe, paired=paired), now=stop)
            if stop:
                print('Objects network stopped early at step', step, flush=True)
                break

    trained_enough('objects network', step)
    if best.weights is None:
        # No check chose weights (time ran out before the first, or none could be scored): the
        # weights as they are now, scored below. They have had at least one update.
        best.take(net, step, math.inf)
    net.load_state_dict(best.weights)
    checked = held_out(net, probe)
    if checked is None:
        # The very last look did not fit: the score of the chosen weights is the one they were chosen by.
        if not math.isfinite(best.score):
            raise RuntimeError('The held-out maps of the objects network do not fit the memory of this graphics card')
        final, per_field, modes = best.score, {}, {}
    else:
        final, per_field, modes, _ = checked
    compared = None
    now = held_out(net, probe, both) if installed else None
    if now:
        compared = dict(maps=probe_maps, installed=dict(loss=installed[0], perMode=installed[2]),
                        now=dict(loss=now[0], perMode=now[2]))
    report = dict(version=1, params=parameters(net), steps=step, bestStep=best.step, heldOutLoss=final, perField=per_field,
                  perMode=modes, compared=compared,
                  seconds=round(clock.seconds), hardware=budget.get('name', 'cpu'), peakMiB=peak_mib(device),
                  train=len(train), heldOut=probe_maps, heldOutAll=len(held), pictures=len(vocab.assets),
                  textures=len(vocab.textures), history=history[-40:], curve=curve_of(history), continued=continued, migrated=migrated)
    torch.save(dict(config=net.config, model=best.weights, vocabulary=vocab.to_json(), report=report), args.out + '.tmp')
    os.replace(args.out + '.tmp', args.out)
    with open(os.path.splitext(args.out)[0] + '.json', 'w', encoding='utf-8') as f:
        json.dump(report, f, indent=1)
    print('Objects network result', json.dumps({k: report[k] for k in ('params', 'steps', 'bestStep', 'heldOutLoss', 'seconds')}),
          flush=True)
    progress(1, 1, 'objects network')


if __name__ == '__main__':
    run(main)
