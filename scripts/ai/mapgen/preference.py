"""What the map network learns from drawings somebody corrected a little: this map rather than that one.

Both maps of a pair (export-pairs.ts) differ only where something was corrected. The network gets the same noise, the same
time and the same conditions for both and is told that the corrected one is the better: its error there shall fall
further below that of the shared network than its error on what was drawn. This is Diffusion-DPO (Wallace et al.
2023) for a rectified flow, with two changes that few pairs ask for. Only the corrected cells count, because the rest of the two
maps is the same. And the step is measured in shares of the error itself (`STEP`), so nothing is gained by driving the
drawing ever further away: once the difference is some steps large, a pair teaches nothing more.
"""
import numpy as np
import torch
import torch.nn.functional as F

from data import NO_MODE, Library
from flow import LatentBank, frame_planes, noise_shift, place, shifted, style_of

# A difference of a twentieth of the error is one step of the preference.
STEP = .05
LIKED = 3


class Pairs:
    """Corrected drawings, grouped by canvas. Row 2k of the dataset is what was drawn, row 2k + 1 the finished map."""

    def __init__(self, dataset, latents, cells):
        library = Library(dataset)
        self.bank = bank = LatentBank(latents, library)
        self.masks = []
        for index in range(0, len(library), 2):
            row = bank.rows[index]
            mask = torch.zeros(row['h'] * row['w'])
            mask[library.row(index)['changed']] = 1
            self.masks.append(mask.view(1, row['h'], row['w']))
        # A pair with weight 0 was excluded since the export (forget.ts, leaveOut).
        self.groups = {held: {canvas: (ids[weights > 0] // 2, batch // 2 or 1) for canvas, (ids, weights, batch) in bank.buckets(held, cells, 32).items()}
                       for held in (False, True)}
        # Every map stands twice in a bucket.
        for groups in self.groups.values():
            for canvas, (pairs, batch) in groups.items():
                groups[canvas] = (np.unique(pairs), batch)

    def count(self, held):
        return sum(len(pairs) for pairs, _ in self.groups[held].values())

    def batch(self, canvas, pairs, mirrored):
        """The drawn and the corrected latents, the cells that count, then mode, symmetry, size and style of what was drawn."""
        bank, grids, masks = self.bank, [], []
        for side in (0, 1):
            grids.append([bank.grid(2 * int(k) + side, bool(m)) for k, m in zip(pairs, mirrored)])
        for k, m in zip(pairs, mirrored):
            masks.append(self.masks[int(k)].flip(2) if m else self.masks[int(k)])
        drawn, corrected = (bank.normalise(place(side, canvas, bank.empty)) for side in grids)
        styles = torch.stack([style_of(bank.normalise(grid[None])[0]) for grid in grids[0]])
        first = 2 * np.asarray(pairs)
        return (drawn, corrected, place(masks, canvas, torch.zeros(1)),
                *(torch.from_numpy(row[first]) for row in (bank.mode, bank.symmetric, bank.sizes)), styles)

    def draws(self, rng):
        """Endless batches of the pairs to learn from: (canvas, batch)."""
        groups = self.groups[False]
        canvases = list(groups)
        share = np.array([len(groups[canvas][0]) for canvas in canvases], float)
        while True:
            canvas = canvases[rng.choice(len(canvases), p=share / share.sum())]
            pairs, batch = groups[canvas]
            chosen = rng.choice(pairs, size=min(batch, len(pairs)), replace=False)
            yield canvas, self.batch(canvas, chosen, rng.random(len(chosen)) < .5)


def error_there(net, x, mask, t, noise, conditions, frame, style, amp=False):
    """The error of the predicted velocity in the cells of `mask`, one per example."""
    blend = t[:, None, None, None]
    with torch.autocast('cuda', dtype=torch.bfloat16, enabled=amp):
        velocity = net((1 - blend) * noise + blend * x, t, *conditions, frame, style).float()
    return ((velocity - (x - noise)).square() * mask).sum((1, 2, 3)) / (mask.sum((1, 2, 3)) * x.shape[1])


def both_errors(net, drawn, corrected, mask, t, noise, conditions, frame, style, amp=False):
    """(errors on what was drawn, errors on what it was corrected to)"""
    def twice(x):
        return torch.cat((x, x))
    return error_there(net, torch.cat((drawn, corrected)), twice(mask), twice(t), twice(noise), [twice(c) for c in conditions],
                       twice(frame), twice(style), amp).chunk(2)


def preference_loss(now, shared):
    """now, shared: `both_errors` of the network that learns and of the one it started from. One loss per pair, in the unit of the
    error, so that it can be added to that of ordinary maps."""
    (drawn, corrected), (drawn_before, corrected_before) = now, shared
    step = STEP * (drawn_before + corrected_before) / 2
    ahead = (corrected_before - corrected) - (drawn_before - drawn)
    return step * F.softplus(-ahead / step)


def at_random(x, generator):
    """Noise and times as in `flow_loss`."""
    noise = torch.randn(x.shape, device=x.device, generator=generator)
    t = torch.sigmoid(torch.randn(len(x), device=x.device, generator=generator))
    return shifted(t, noise_shift(x.shape[-2:])), noise


def lesson(net, shared, canvas, batch, generator, amp=False):
    """The preference loss of every pair of a batch that lies on the device."""
    drawn, corrected, mask, mode, symmetry, sizes, style = batch
    n, device = len(drawn), drawn.device
    # The labels go now and then, as in the ordinary training: guidance needs both paths to know what is better.
    mode = torch.where(torch.rand(n, device=device, generator=generator) < .12, torch.full_like(mode, NO_MODE), mode)
    taste = torch.where(torch.rand(n, device=device, generator=generator) < .2, 0, LIKED)
    symmetry = torch.where(torch.rand(n, device=device, generator=generator) < .2, torch.zeros_like(symmetry), symmetry)
    t, noise = at_random(drawn, generator)
    rest = (drawn, corrected, mask, t, noise, (mode, taste, symmetry, sizes), frame_planes(canvas, sizes, device), style, amp)
    with torch.no_grad():
        before = both_errors(shared, *rest)
    return preference_loss(both_errors(net, *rest), before)


@torch.no_grad()
def judge(net, pairs, device, seed, amp=False, rounds=8):
    """The errors on the held-out pairs, [2, pairs]: on what was drawn and on what it was corrected to. The noise is
    always the same, and every pair is seen in both directions."""
    net.eval()
    generator = torch.Generator(device=device).manual_seed(seed)
    rows = []
    for canvas, (ids, batch) in sorted(pairs.groups[True].items()):
        for start in range(0, len(ids), batch):
            part = ids[start:start + batch]
            total = 0
            for k in range(rounds):
                drawn, corrected, mask, mode, symmetry, sizes, style = (x.to(device) for x in pairs.batch(canvas, part, np.full(len(part), k % 2 == 1)))
                t, noise = at_random(drawn, generator)
                total = total + torch.stack(both_errors(net, drawn, corrected, mask, t, noise, (mode, torch.full_like(mode, LIKED), symmetry, sizes),
                                                        frame_planes(canvas, sizes, device), style, amp))
            rows.append(total / rounds)
    return torch.cat(rows, 1).cpu()


def compared(now, shared):
    """How a network does beside the shared one on the held-out pairs: both errors on the corrected maps, and on how many pairs it
    came to like the corrected map more than what was drawn."""
    ahead = now[1] / shared[1] < now[0] / shared[0]
    return dict(maps=now.shape[1], now=now[1].mean().item(), shared=shared[1].mean().item(), better=int(ahead.sum()))
