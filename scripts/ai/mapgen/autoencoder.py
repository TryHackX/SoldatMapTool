"""The autoencoder of the Map AI: 8 x 8 pixels (32 x 32 world units) become one latent cell.

It compresses the planes of a map (collision kinds, visual polygons, surface coverage, colours,
scenery coverage, the texture field, markers) so that a second network can draw whole maps as small
latent grids. Kinds and visual polygons are classified, everything else is regressed.
"""
import math

import torch
from torch import nn
import torch.nn.functional as F

from data import FEATURES, SLICES, SLOPE_SCALE

LATENT = 16


class Res(nn.Module):
    def __init__(self, cin, cout):
        super().__init__()
        self.norm1 = nn.GroupNorm(16, cin)
        self.conv1 = nn.Conv2d(cin, cout, 3, 1, 1)
        self.norm2 = nn.GroupNorm(16, cout)
        self.conv2 = nn.Conv2d(cout, cout, 3, 1, 1)
        self.skip = nn.Conv2d(cin, cout, 1) if cin != cout else nn.Identity()
        nn.init.zeros_(self.conv2.weight)
        nn.init.zeros_(self.conv2.bias)

    def forward(self, x):
        h = self.conv1(F.silu(self.norm1(x)))
        return self.skip(x) + self.conv2(F.silu(self.norm2(h)))


class Encoder(nn.Module):
    """Half resolution first (2 x 2 pixels per position), then two more halvings. Most of the
    capacity sits at the coarse levels: group normalisation runs in float32, so wide layers at
    128 x 128 positions would not fit a useful batch into 12 GB."""

    def __init__(self, widths=(64, 128, 256), depths=(1, 2, 3), latent=LATENT):
        super().__init__()
        w1, w2, w3 = widths
        self.stem = nn.Conv2d(FEATURES * 4, w1, 3, 1, 1)
        self.stage1 = nn.Sequential(*[Res(w1, w1) for _ in range(depths[0])])
        self.down1 = nn.Conv2d(w1, w2, 3, 2, 1)
        self.stage2 = nn.Sequential(*[Res(w2, w2) for _ in range(depths[1])])
        self.down2 = nn.Conv2d(w2, w3, 3, 2, 1)
        self.stage3 = nn.Sequential(*[Res(w3, w3) for _ in range(depths[2])])
        self.out = nn.Sequential(nn.GroupNorm(16, w3), nn.SiLU(), nn.Conv2d(w3, 2 * latent, 3, 1, 1))

    def forward(self, x):
        h = self.stage1(self.stem(F.pixel_unshuffle(x, 2)))
        h = self.stage2(self.down1(h))
        h = self.stage3(self.down2(h))
        mean, log_var = self.out(h).chunk(2, 1)
        return mean, log_var.clamp(-12, 4)


class Decoder(nn.Module):
    def __init__(self, widths=(96, 192, 320), depths=(2, 2, 3), latent=LATENT):
        super().__init__()
        w1, w2, w3 = widths
        self.stem = nn.Conv2d(latent, w3, 3, 1, 1)
        self.stage3 = nn.Sequential(*[Res(w3, w3) for _ in range(depths[2])])
        self.up2 = nn.Conv2d(w3, w2, 3, 1, 1)
        self.stage2 = nn.Sequential(*[Res(w2, w2) for _ in range(depths[1])])
        self.up1 = nn.Conv2d(w2, w1, 3, 1, 1)
        self.stage1 = nn.Sequential(*[Res(w1, w1) for _ in range(depths[0])])
        self.out = nn.Sequential(nn.GroupNorm(16, w1), nn.SiLU(), nn.Conv2d(w1, FEATURES * 4, 3, 1, 1))

    def forward(self, z):
        h = self.stage3(self.stem(z))
        h = self.stage2(self.up2(F.interpolate(h, scale_factor=2, mode='nearest')))
        h = self.stage1(self.up1(F.interpolate(h, scale_factor=2, mode='nearest')))
        return F.pixel_shuffle(self.out(h), 2)


class AutoEncoder(nn.Module):
    def __init__(self, encoder=(64, 128, 256), decoder=(96, 192, 320), latent=LATENT):
        super().__init__()
        self.config = dict(encoder=list(encoder), decoder=list(decoder), latent=latent)
        self.encoder = Encoder(tuple(encoder), latent=latent)
        self.decoder = Decoder(tuple(decoder), latent=latent)

    def forward(self, x, sample=True):
        mean, log_var = self.encoder(x)
        z = mean
        if sample:
            z = mean + torch.randn_like(mean) * (.5 * log_var).exp()
            # The decoder will later read latents drawn by another network, which are never exact.
            # Train it on slightly disturbed latents: up to a fifth of the spread of this batch.
            spread = mean.detach().float().std().to(z.dtype)
            z = z + torch.randn_like(z) * spread * .2 * torch.rand((len(z), 1, 1, 1), device=z.device, dtype=z.dtype)
        return self.decoder(z), mean, log_var


def edges(kind):
    """1 where a pixel's 3 x 3 neighbourhood holds more than one kind. kind: long [B, H, W]."""
    k = kind.float()[:, None]
    return ((F.max_pool2d(k, 3, 1, 1) != -F.max_pool2d(-k, 3, 1, 1))[:, 0]).float()


def reconstruction_loss(out, target, kind):
    """Returns the total loss and its parts. out, target: [B, FEATURES, H, W]; kind: long [B, H, W]."""
    out = out.float()
    edge = edges(kind)
    # The outline of the terrain is what a player walks on: three more pixels of weight around it.
    near = F.max_pool2d(edge[:, None], 5, 1, 2)[:, 0]
    weight = 1 + 3 * near
    parts = {}
    parts['kind'] = (F.cross_entropy(out[:, SLICES['kind']], kind, reduction='none') * weight).mean()
    parts['decor'] = F.binary_cross_entropy_with_logits(out[:, SLICES['decor']], target[:, SLICES['decor']])
    parts['cover'] = (F.binary_cross_entropy_with_logits(out[:, SLICES['cover']], target[:, SLICES['cover']],
                                                         reduction='none')[:, 0] * weight).mean()
    rgba = target[:, SLICES['rgba']]
    painted = (rgba[:, 3:4] > 0).float()
    parts['colour'] = ((out[:, SLICES['rgba']].sigmoid() - rgba).abs() * (.25 + painted)).mean() * 4
    # Where scenery covers the picture, per layer: soft values, so both terms of the entropy matter.
    parts['scenery'] = F.binary_cross_entropy_with_logits(out[:, SLICES['scenery']], target[:, SLICES['scenery']])
    marks = target[:, SLICES['markers']]
    parts['markers'] = (F.binary_cross_entropy_with_logits(out[:, SLICES['markers']], marks, reduction='none')
                        * (1 + 30 * marks)).mean() * 4
    # The texture field. Slopes are a smooth trend, judged where something is painted.
    seen = .02 + painted
    parts['slope'] = (F.smooth_l1_loss(out[:, SLICES['slope']], target[:, SLICES['slope']], reduction='none', beta=.05)
                      * seen).mean() * 2
    # Phases are unit vectors. Where a phase cannot be known the best answer is a short vector, so
    # the length of the answer says how sure the network is. They count half: what cannot be known
    # must not drown what can.
    parts['picture'] = ((out[:, SLICES['picture']] - target[:, SLICES['picture']]).square() * seen).mean() * .5
    parts['shift'] = ((out[:, SLICES['shift']] - target[:, SLICES['shift']]).square() * seen).mean() * .5
    hidden = target[:, SLICES['hidden']]
    parts['hidden'] = (F.binary_cross_entropy_with_logits(out[:, SLICES['hidden']], hidden, reduction='none')
                       * (1 + 4 * hidden)).mean()
    return sum(parts.values()), parts


def kl_loss(mean, log_var):
    return .5 * (mean.float().square() + log_var.float().exp() - 1 - log_var.float()).mean()


@torch.no_grad()
def scores(out, target, kind):
    """Held-out quality of a reconstruction, as plain numbers."""
    out = out.float()
    predicted = out[:, SLICES['kind']].argmax(1)
    solid, wanted = predicted > 0, kind > 0
    edge = F.max_pool2d(edges(kind)[:, None], 5, 1, 2)[:, 0] > 0
    rgba = target[:, SLICES['rgba']]
    painted = rgba[:, 3] > 0
    cover = out[:, SLICES['cover']].sigmoid()[:, 0]
    hidden = target[:, SLICES['hidden']][:, 0] > .5
    # A phase counts as known where the longer of its two vectors is at least 0.6 long.
    vectors = torch.cat((out[:, SLICES['picture']], out[:, SLICES['shift']]), 1)
    length = torch.stack((vectors[:, 0:2].norm(dim=1), vectors[:, 2:4].norm(dim=1), vectors[:, 4:6].norm(dim=1),
                          vectors[:, 6:8].norm(dim=1)), 1)
    placed = torch.maximum(length[:, :2], length[:, 2:]) >= .6
    return dict(
        slope=((out[:, SLICES['slope']] - target[:, SLICES['slope']]).abs().mean(1)[painted].mean().item() / SLOPE_SCALE
               if painted.any() else 0.),
        placed=placed.float().mean(1)[painted].mean().item() if painted.any() else 0.,
        hidden=((out[:, SLICES['hidden']][:, 0] > 0)[hidden].float().mean().item() if hidden.any() else 1.),
        kind=(predicted == kind).float().mean().item(),
        edge=(predicted == kind)[edge].float().mean().item() if edge.any() else 1.,
        hazard=((predicted == kind) & (kind > 1)).float().sum().item() / max(1, (kind > 1).sum().item()),
        iou=((solid & wanted).sum() / (solid | wanted).sum().clamp(min=1)).item(),
        cover=(cover - target[:, SLICES['cover']][:, 0]).abs()[edge].mean().item() if edge.any() else 0.,
        colour=((out[:, SLICES['rgba']].sigmoid() - rgba).abs().mean(1)[painted].mean().item() if painted.any() else 0.),
        decor=((out[:, SLICES['decor']] > 0) == (target[:, SLICES['decor']] > .5)).float().mean().item(),
        scenery=(out[:, SLICES['scenery']].sigmoid() - target[:, SLICES['scenery']]).abs().mean().item(),
    )


@torch.no_grad()
def encode_map(model, features, tile=512, overlap=64):
    """Latent mean of a whole featurised map, tile by tile. features: [FEATURES, H, W], or a batch
    [B, FEATURES, H, W] of maps of one size (a map and its mirror image). H and W are multiples of 8."""
    single = features.dim() == 3
    if single:
        features = features[None]
    count, _, height, width = features.shape
    if height <= tile and width <= tile:
        out = model.encoder(features)[0].float()
        return out[0] if single else out
    out = torch.zeros((count, LATENT, height // 8, width // 8), device=features.device)
    total = torch.zeros((1, 1, height // 8, width // 8), device=features.device)
    step = tile - overlap
    for y in sorted(set(min(y, max(0, height - tile)) for y in range(0, height, step))):
        for x in sorted(set(min(x, max(0, width - tile)) for x in range(0, width, step))):
            z = model.encoder(features[:, :, y:y + tile, x:x + tile])[0].float()
            w = tile_weights_2d(z.shape[2], z.shape[3], overlap // 8, features.device,
                                y == 0, y + tile >= height, x == 0, x + tile >= width)
            out[:, :, y // 8:y // 8 + z.shape[2], x // 8:x // 8 + z.shape[3]] += z * w
            total[:, :, y // 8:y // 8 + z.shape[2], x // 8:x // 8 + z.shape[3]] += w
    out = out / total.clamp(min=1e-6)
    return out[0] if single else out


def tile_weights_2d(h, w, overlap, device, top, bottom, left, right):
    """Blend weights of one tile. Sides on the border of the map keep full weight."""
    def ramp(n, first, last):
        r = torch.ones(n, device=device)
        if overlap and n > 2 * overlap:
            fade = (torch.arange(overlap, device=device) + .5) / overlap
            if not first:
                r[:overlap] = fade
            if not last:
                r[-overlap:] = fade.flip(0)
        return r
    return (ramp(h, top, bottom)[:, None] * ramp(w, left, right)[None])[None]


@torch.no_grad()
def decode_map(model, latent, tile=64, overlap=8):
    """Decoder output [FEATURES, 8h, 8w] for a latent grid [LATENT, h, w], tile by tile."""
    _, height, width = latent.shape
    if height <= tile and width <= tile:
        return model.decoder(latent[None])[0].float()
    out = torch.zeros((FEATURES, height * 8, width * 8), device=latent.device)
    total = torch.zeros((1, height * 8, width * 8), device=latent.device)
    step = tile - overlap
    for y in sorted(set(min(y, max(0, height - tile)) for y in range(0, height, step))):
        for x in sorted(set(min(x, max(0, width - tile)) for x in range(0, width, step))):
            part = model.decoder(latent[None, :, y:y + tile, x:x + tile])[0].float()
            w = tile_weights_2d(part.shape[1], part.shape[2], overlap * 8, latent.device,
                                y == 0, y + tile >= height, x == 0, x + tile >= width)
            out[:, y * 8:y * 8 + part.shape[1], x * 8:x * 8 + part.shape[2]] += part * w
            total[:, y * 8:y * 8 + part.shape[1], x * 8:x * 8 + part.shape[2]] += w
    return out / total.clamp(min=1e-6)


def cosine(step, total, warmup=500, floor=.05):
    if step < warmup:
        return (step + 1) / warmup
    return floor + (1 - floor) * .5 * (1 + math.cos(math.pi * min(1., (step - warmup) / max(1, total - warmup))))
