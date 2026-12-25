"""The network that draws maps: conditional flow matching in the autoencoder's latent space.

A map is a grid of latent cells (32 x 32 world units each, 16 numbers per cell). The network learns
the distribution of whole grids and draws new ones from noise, told the game mode, the owner's
taste (stars), the size of the map and whether it should be symmetric. Maps of every size train
together: each grid sits in the middle of a canvas from a small ladder of sizes, and a mask tells
the network where the map is.

It is also told the style of the map: the mean and the spread of every latent channel over the
whole grid. A map has one palette, one density and one way of laying its texture, and these few
numbers carry them, so the network does not have to agree on them cell by cell. For a new map the
style is that of a library map of the wanted mode, drawn at random. It says nothing about where
anything is.
"""
import json
import math
import os

import numpy as np
import torch
from torch import nn
import torch.nn.functional as F

from data import MODES, NO_MODE, TASTES, taste_bucket

LATENT = 16
PATCH = 2
# Canvas sides in cells. Multiples of eight: two cells per patch and two halvings inside the network.
SIDES = (16, 24, 32, 40, 48, 64, 80, 96, 128, 160, 192, 256, 320, 384, 512)
SYMMETRIC_FROM = .72
STYLE = 2 * LATENT      # mean and spread of every channel
RARE_BELOW = 1000.      # training maps of a mode from which it counts as common
EXTRA = 4  # mask of the map, and x, y, |x| inside it


def canvas_side(cells):
    for side in SIDES:
        if side >= cells:
            return side
    raise ValueError('Map too large for the canvas ladder')


def timestep_embedding(t, dim, scale=1000.):
    half = dim // 2
    freq = torch.exp(-math.log(10000.) * torch.arange(half, device=t.device) / half)
    angle = t[:, None].float() * scale * freq[None]
    return torch.cat((angle.sin(), angle.cos()), 1)


class Block(nn.Module):
    def __init__(self, cin, cout, emb):
        super().__init__()
        self.norm1 = nn.GroupNorm(32, cin)
        self.conv1 = nn.Conv2d(cin, cout, 3, 1, 1)
        self.emb = nn.Linear(emb, cout * 2)
        self.norm2 = nn.GroupNorm(32, cout)
        self.conv2 = nn.Conv2d(cout, cout, 3, 1, 1)
        self.skip = nn.Conv2d(cin, cout, 1) if cin != cout else nn.Identity()
        nn.init.zeros_(self.conv2.weight)
        nn.init.zeros_(self.conv2.bias)

    def forward(self, x, e):
        h = self.conv1(F.silu(self.norm1(x)))
        scale, shift = self.emb(e)[:, :, None, None].chunk(2, 1)
        h = self.norm2(h) * (1 + scale) + shift
        return self.skip(x) + self.conv2(F.silu(h))


class Attention(nn.Module):
    """Self-attention over all positions of a level, with a small feed-forward layer after it."""

    def __init__(self, c, heads=8):
        super().__init__()
        self.norm = nn.GroupNorm(32, c)
        self.qkv = nn.Conv2d(c, c * 3, 1)
        self.out = nn.Conv2d(c, c, 1)
        self.heads = heads
        self.norm2 = nn.GroupNorm(32, c)
        self.mlp = nn.Sequential(nn.Conv2d(c, c * 2, 1), nn.SiLU(), nn.Conv2d(c * 2, c, 1))
        for layer in (self.out, self.mlp[-1]):
            nn.init.zeros_(layer.weight)
            nn.init.zeros_(layer.bias)

    def forward(self, x):
        b, c, h, w = x.shape
        q, k, v = self.qkv(self.norm(x)).view(b, 3, self.heads, c // self.heads, h * w).unbind(1)
        y = F.scaled_dot_product_attention(q.transpose(2, 3), k.transpose(2, 3), v.transpose(2, 3))
        x = x + self.out(y.transpose(2, 3).reshape(b, c, h, w))
        return x + self.mlp(self.norm2(x))


class MapNet(nn.Module):
    """U-Net over 2 x 2 patches of latent cells, three levels, attention at the two coarse ones."""

    def __init__(self, width=192, depth=2, latent=LATENT):
        super().__init__()
        self.config = dict(width=width, depth=depth, latent=latent)
        emb = width * 4
        self.width = width
        self.time = nn.Sequential(nn.Linear(width, emb), nn.SiLU(), nn.Linear(emb, emb))
        self.mode = nn.Embedding(len(MODES) + 1, emb)
        self.taste = nn.Embedding(TASTES, emb)
        self.symmetry = nn.Embedding(3, emb)
        self.size = nn.Sequential(nn.Linear(2 * width, emb), nn.SiLU(), nn.Linear(emb, emb))
        self.style = nn.Sequential(nn.Linear(STYLE, emb), nn.SiLU(), nn.Linear(emb, emb))
        self.no_style = nn.Parameter(torch.zeros(emb))
        widths = [width, width * 2, width * 3]
        self.stem = nn.Conv2d((latent + EXTRA) * PATCH * PATCH, width, 3, 1, 1)
        self.down = nn.ModuleList()
        self.down_attention = nn.ModuleList()
        self.pool = nn.ModuleList()
        skips = [width]
        prev = width
        for level, c in enumerate(widths):
            for _ in range(depth):
                self.down.append(Block(prev, c, emb))
                self.down_attention.append(Attention(c) if level >= 1 else nn.Identity())
                prev = c
                skips.append(c)
            if level < len(widths) - 1:
                self.pool.append(nn.Conv2d(c, c, 3, 2, 1))
                skips.append(c)
        self.mid1 = Block(prev, prev, emb)
        self.mid_attention = Attention(prev)
        self.mid2 = Block(prev, prev, emb)
        self.up = nn.ModuleList()
        self.up_attention = nn.ModuleList()
        self.grow = nn.ModuleList()
        for level, c in reversed(list(enumerate(widths))):
            for _ in range(depth + 1):
                self.up.append(Block(prev + skips.pop(), c, emb))
                self.up_attention.append(Attention(c) if level >= 1 else nn.Identity())
                prev = c
            if level:
                self.grow.append(nn.Conv2d(c, c, 3, 1, 1))
        self.depth = depth
        self.levels = len(widths)
        self.head = nn.Sequential(nn.GroupNorm(32, prev), nn.SiLU(), nn.Conv2d(prev, latent * PATCH * PATCH, 3, 1, 1))
        nn.init.zeros_(self.head[-1].weight)
        nn.init.zeros_(self.head[-1].bias)

    def forward(self, x, t, mode, taste, symmetry, size, frame, style=None):
        """x: [B, 16, H, W] noisy latents. size: [B, 2] cells (height, width). frame: [B, 4, H, W].
        style: [B, 32] (see style_of), a row of NaN where the style is not given."""
        log_size = size.float().clamp(min=1).log() / math.log(512.)
        e = (self.time(timestep_embedding(t, self.width)) + self.mode(mode) + self.taste(taste) + self.symmetry(symmetry)
             + self.size(torch.cat((timestep_embedding(log_size[:, 0], self.width),
                                    timestep_embedding(log_size[:, 1], self.width)), 1)))
        if style is None:
            e = e + self.no_style
        else:
            given = torch.isfinite(style).all(1, keepdim=True)
            e = e + torch.where(given, self.style(torch.nan_to_num(style).to(e.dtype)), self.no_style.to(e.dtype))
        h = self.stem(F.pixel_unshuffle(torch.cat((x, frame.to(x.dtype)), 1), PATCH))
        stack = [h]
        index = 0
        for level in range(self.levels):
            for _ in range(self.depth):
                h = self.down_attention[index](self.down[index](h, e))
                index += 1
                stack.append(h)
            if level < self.levels - 1:
                h = self.pool[level](h)
                stack.append(h)
        h = self.mid2(self.mid_attention(self.mid1(h, e)), e)
        index = 0
        for step, level in enumerate(reversed(range(self.levels))):
            for _ in range(self.depth + 1):
                h = self.up_attention[index](self.up[index](torch.cat((h, stack.pop()), 1), e))
                index += 1
            if level:
                h = self.grow[step](F.interpolate(h, scale_factor=2, mode='nearest'))
        return F.pixel_shuffle(self.head(h), PATCH)


def frame_planes(canvas, sizes, device):
    """Where the map sits on its canvas: [B, 4, H, W] of mask, x, y and |x| inside the map (-1..1).

    canvas: (H, W) in cells. sizes: [B, 2] cells (height, width), centred."""
    H, W = canvas
    sizes = torch.as_tensor(sizes, device=device).float()
    ys = torch.arange(H, device=device).float()[None, :, None] + .5
    xs = torch.arange(W, device=device).float()[None, None, :] + .5
    top = ((H - sizes[:, 0]) / 2).floor()[:, None, None]
    left = ((W - sizes[:, 1]) / 2).floor()[:, None, None]
    v = ((ys - top) / sizes[:, 0, None, None] * 2 - 1).expand(-1, H, W)
    u = ((xs - left) / sizes[:, 1, None, None] * 2 - 1).expand(-1, H, W)
    inside = ((u.abs() <= 1) & (v.abs() <= 1)).float()
    return torch.stack((inside, u.clamp(-1.5, 1.5) * inside, v.clamp(-1.5, 1.5) * inside, u.abs().clamp(max=1.5) * inside), 1)


def style_of(grid):
    """The style of a normalised latent grid [16, h, w]: mean and spread of every channel, [32]."""
    flat = grid.float().flatten(1)
    return torch.cat((flat.mean(1), flat.std(1, unbiased=False)))


def place(grids, canvas, empty):
    """Centre latent grids [16, h, w] on a canvas filled with the latent of empty sky. Returns [B, 16, H, W]."""
    H, W = canvas
    out = empty.view(1, -1, 1, 1).repeat(len(grids), 1, H, W)
    for i, grid in enumerate(grids):
        h, w = grid.shape[1:]
        top, left = (H - h) // 2, (W - w) // 2
        out[i, :, top:top + h, left:left + w] = grid
    return out


class LatentBank:
    """The encoded library in memory, grouped by canvas size."""

    def __init__(self, folder, library):
        with open(os.path.join(folder, 'latents.json'), encoding='utf-8') as f:
            meta = json.load(f)
        # The rows must be the rows of this very export: the same number of maps is not enough.
        if (meta.get('version') != 1 or meta['channels'] != LATENT or meta['count'] != len(library)
                or meta.get('dataset') != library.meta['identity']):
            raise ValueError('The latents do not belong to this dataset')
        self.mean = torch.tensor(meta['mean'], dtype=torch.float32)
        self.std = torch.tensor(meta['std'], dtype=torch.float32)
        self.empty = torch.tensor(meta['empty'], dtype=torch.float32)
        self.rows = meta['maps']
        self.data = np.memmap(os.path.join(folder, 'latents.bin'), dtype=np.float16, mode='r')
        self.library = library
        records = library.records
        self.mode = np.array([r['mode'] for r in records])
        self.taste = np.array([taste_bucket(r['stars']) for r in records])
        self.holdout = np.array([r['holdout'] for r in records])
        # A mode with few maps would hardly ever be drawn, and the network would know it badly. Its
        # maps come up more often: by the square root of how far the mode is below a thousand
        # training maps, four times at most.
        counts = np.bincount(self.mode[~self.holdout], minlength=len(MODES) + 1)
        self.weight = (np.array([r['weight'] for r in records], np.float64)
                       * np.clip(np.sqrt(RARE_BELOW / np.maximum(1, counts[self.mode])), 1., 4.))
        self.symmetric = np.array([1 + int(row['symmetry'] >= SYMMETRIC_FROM) for row in self.rows])
        self.sizes = np.array([(row['h'], row['w']) for row in self.rows])
        self.canvas = [(canvas_side(row['h']), canvas_side(row['w'])) if max(row['h'], row['w']) <= SIDES[-1] else None
                       for row in self.rows]

    def grid(self, index, mirrored=False):
        """float32 tensor [16, h, w], not normalised."""
        row = self.rows[index]
        n = LATENT * row['h'] * row['w']
        start = row['offset'] // 2 + (n if mirrored else 0)
        return torch.from_numpy(np.asarray(self.data[start:start + n], np.float32).reshape(LATENT, row['h'], row['w']))

    def normalise(self, z):
        return (z - self.mean.to(z.device).view(1, -1, 1, 1)) / self.std.to(z.device).view(1, -1, 1, 1)

    def buckets(self, held_out, cells_per_batch, max_batch=64):
        """Canvas -> (indices, weights, batch size) for training or held-out maps."""
        out = {}
        for index, canvas in enumerate(self.canvas):
            if canvas is None or bool(self.holdout[index]) != held_out:
                continue
            out.setdefault(canvas, []).append(index)
        result = {}
        for canvas, ids in out.items():
            batch = int(max(1, min(max_batch, cells_per_batch // (canvas[0] * canvas[1]))))
            result[canvas] = (np.array(ids), self.weight[ids], batch)
        return result

    def batch(self, canvas, ids, mirrored):
        """Normalised latents on a canvas, then mode, taste, symmetry, size and style of each map."""
        grids = [self.grid(int(i), bool(m)) for i, m in zip(ids, mirrored)]
        x = self.normalise(place(grids, canvas, self.empty))
        styles = torch.stack([style_of(self.normalise(grid[None])[0]) for grid in grids])
        return (x, *(torch.from_numpy(row[ids]) for row in (self.mode, self.taste, self.symmetric, self.sizes)), styles)


def noise_shift(canvas):
    """Larger grids keep their layout visible at the same noise level, so they train and sample
    with more of the path spent in heavy noise (the resolution shift of rectified-flow models)."""
    return float(min(3., max(1., math.sqrt(canvas[0] * canvas[1] / 2048.))))


def shifted(t, shift):
    """t = 0 is noise, t = 1 is data. Move times towards noise by `shift`."""
    u = 1 - t
    return 1 - shift * u / (1 + (shift - 1) * u)


def flow_loss(net, x, mode, taste, symmetry, sizes, frame, generator=None, t=None, noise=None, amp=False, style=None):
    """Rectified flow: predict the constant velocity from noise to data. One loss per example."""
    if noise is None:
        noise = torch.randn(x.shape, device=x.device, generator=generator)
    if t is None:
        t = torch.sigmoid(torch.randn(len(x), device=x.device, generator=generator))
        t = shifted(t, noise_shift(x.shape[-2:]))
    blend = t[:, None, None, None]
    xt = (1 - blend) * noise + blend * x
    with torch.autocast('cuda', dtype=torch.bfloat16, enabled=amp):
        velocity = net(xt, t, mode, taste, symmetry, sizes, frame, style).float()
    # The sky around the map is trivial. It counts a tenth, so the map itself drives the training.
    weight = .1 + .9 * frame[:, :1]
    return ((velocity - (x - noise)).square() * weight).sum((1, 2, 3)) / (weight.sum((1, 2, 3)) * x.shape[1])


@torch.no_grad()
def update_average(average, model, decay):
    for a, p in zip(average.parameters(), model.parameters()):
        a.lerp_(p.detach(), 1 - decay)


@torch.no_grad()
def sample(net, canvas, sizes, mode, taste, symmetry, *, steps=48, guidance=3., generator=None, amp=False,
           start=None, start_time=0., style=None, layout=None, coarse=4, layout_until=.8, noise_scale=1., known=None, free=None):
    """Integrate from noise to data with Heun's method. Returns normalised latents [B, 16, H, W].

    style: optional [B, 32]. Guidance sharpens the mode, the taste and the symmetry; the style and
    the size are given to both of its branches.

    start: optional normalised latents of example maps on the same canvas. start_time in (0, 1) is how
    far along the path the drawing begins: 0 ignores the examples, 0.5 keeps their broad layout.

    layout: optional normalised latents of maps on the same canvas whose broad layout the drawing
    keeps and nothing else. After every step the drawing's average over blocks of `coarse` cells is
    brought to that of the straight path from its own noise to the layout map, until `layout_until`
    of the way; the rest of the way it is free, so the last details are the network's own. The
    averages are held approximately, not exactly: the correction is pooled over blocks and enlarged
    bilinearly, which blends neighbouring blocks near their borders. Where the
    ground lies at the scale of `coarse` cells (128 world units for 4) then comes from the layout
    map, and every shape below that scale is drawn anew.

    known, free: optional normalised latents of a map on the same canvas, and [1, 1, H, W] between 0 and 1: how much of a
    cell is drawn. After every step the rest of it is the straight path from the drawing's own noise to that map, so the
    drawing goes on from what stands around it.

    noise_scale: the spread of the noise the drawing starts from. Below 1 the drawing keeps closer
    to what is usual for its mode: calmer outlines and fewer loose pieces, and less variety.
    """
    device = mode.device
    n = len(mode)
    frame = frame_planes(canvas, sizes, device)
    none = torch.full_like(mode, NO_MODE)
    shift = noise_shift(canvas)
    times = [shifted(torch.tensor(start_time + (1 - start_time) * i / steps), shift).item() for i in range(steps + 1)]
    noise = torch.randn((n, LATENT, *canvas), device=device, generator=generator) * noise_scale
    x = noise
    if start is not None and start_time > 0:
        x = (1 - times[0]) * noise + times[0] * start

    def broad(v):
        small = F.avg_pool2d(v, coarse, ceil_mode=True, count_include_pad=False)
        return F.interpolate(small, size=v.shape[-2:], mode='bilinear', align_corners=False)

    def keep_layout(x, t):
        if layout is None or t > layout_until:
            return x
        return x + broad((1 - t) * noise + t * layout) - broad(x)

    def keep_known(x, t):
        return x if known is None else free * x + (1 - free) * ((1 - t) * noise + t * known)

    x = keep_known(keep_layout(x, times[0]), times[0])

    def velocity(x, t):
        time_ = torch.full((n,), t, device=device)
        with torch.autocast('cuda', dtype=torch.bfloat16, enabled=amp):
            if guidance == 1:
                return net(x, time_, mode, taste, symmetry, sizes, frame, style).float()
            both = net(torch.cat((x, x)), torch.cat((time_, time_)), torch.cat((mode, none)),
                       torch.cat((taste, torch.zeros_like(taste))), torch.cat((symmetry, torch.zeros_like(symmetry))),
                       torch.cat((sizes, sizes)), torch.cat((frame, frame)),
                       None if style is None else torch.cat((style, style))).float()
        conditional, free = both.chunk(2)
        return free + guidance * (conditional - free)

    for i in range(steps):
        t0, t1 = times[i], times[i + 1]
        v0 = velocity(x, t0)
        if i == steps - 1:
            x = x + (t1 - t0) * v0
        else:
            v1 = velocity(x + (t1 - t0) * v0, t1)
            x = x + (t1 - t0) * .5 * (v0 + v1)
        x = keep_known(keep_layout(x, t1), t1)
    return x
