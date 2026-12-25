"""Training data of the Map AI: the records of maps.jsonl and their planes.

The exporter (export-dataset.ts) writes one JSON line per map and deflated planes at four world
units per pixel. This module reads them, cuts crops and turns bytes into the channels the
networks see. The byte layout is defined in src/shared/mapgen/raster.ts.
"""
import json
import math
import os
import zlib

import numpy as np
import torch
import torch.nn.functional as F

UNITS = 4          # world units per pixel
CELL = 8           # pixels per latent cell
# The planes of src/shared/mapgen/raster.ts, then scenery coverage per layer, then the texture field.
PLANES = ('kind', 'decor', 'cover', 'red', 'green', 'blue', 'alpha', 'du', 'dv', 'back', 'middle', 'front',
          'ja', 'jb', 'jc', 'jd', 'ua', 'va')
SLOPE_AT, PHASE_AT = 12, 16
# Bytes of the four slope planes, as in src/shared/mapgen/texturePlanes.ts.
TEXTURE_ZERO, TEXTURE_LEVELS = 128, 48
PLAIN_SLOPES = (1., 0., 0., 1.)
# The networks see the slopes at half their value, so that they stay between about -1 and 1.
SLOPE_SCALE = .5
# A slope further than this from plain (or from plain and mirrored) counts as bent ground.
BENT = .12
# A collision polygon this faint is one the mapper made invisible.
HIDDEN_ALPHA = 16
KINDS = 25
# Marker planes: where players start and what they fight for.
MARKERS = ('neutral', 'alpha', 'bravo', 'flag_alpha', 'flag_bravo', 'flag_yellow', 'grenades', 'medikit', 'bonus', 'gun')
# Team numbers of the PMS file -> marker plane.
MARKER_OF_TEAM = {0: 0, 3: 0, 4: 0, 1: 1, 2: 2, 5: 3, 6: 4, 14: 5, 7: 6, 8: 7, 9: 8, 10: 8, 11: 8, 12: 8, 13: 8,
                  15: 8, 16: 9}
# Marker plane -> team written into a generated map. Charlie and Delta starts and the rarer
# bonuses share a plane with a common neighbour, so they come back as that neighbour.
TEAM_OF_MARKER = (0, 1, 2, 5, 6, 14, 7, 8, 9, 16)
MARKER_SIGMA = 2.5  # pixels
# Channels of a featurised raster, in order: collision kind, visual polygons, surface coverage,
# colour, scenery coverage, the texture field, invisible collision polygons and markers.
#
# The texture field says how the map lays its texture over the ground, in three forms. `slope` is
# which way the texture runs and how far it is stretched (plain is 1, 0, 0, 1). `picture` is which
# part of the picture is shown, as a unit vector per axis, and `shift` the same for the displacement
# against the plain mapping. A phase wraps every repeat, so each of the two can only be learned
# where it changes slowly: the displacement on plain ground, the picture phase where a mapper bent
# the texture around the ground on purpose. Where a phase cannot be known the networks answer with
# a short vector, and the server falls back on the slopes (src/shared/mapgen/textureLayout.ts).
FEATURES = KINDS + 3 + 1 + 4 + 3 + 4 + 4 + 4 + 1 + len(MARKERS)
SLICES = dict(kind=slice(0, KINDS), decor=slice(KINDS, KINDS + 3), cover=slice(KINDS + 3, KINDS + 4),
              rgba=slice(KINDS + 4, KINDS + 8), scenery=slice(KINDS + 8, KINDS + 11),
              slope=slice(KINDS + 11, KINDS + 15), picture=slice(KINDS + 15, KINDS + 19),
              shift=slice(KINDS + 19, KINDS + 23), hidden=slice(KINDS + 23, KINDS + 24),
              markers=slice(KINDS + 24, FEATURES))
MODES = ('ctf', 'symmetric', 'climb', 'trenchwars', 'other', 'rscs', 'db', 'inf', 'htf', 'sniper', 'hns', 'zombie',
         'rpg', 'weapon_arena', 'sports_fun', 'realistic', 'volleyball', 'kb')
NO_MODE = len(MODES)
TASTES = 4


def taste_bucket(stars):
    """0 unrated, 1 disliked (0.5-2.5 stars), 2 neutral (3), 3 liked (3.5-5)."""
    return 0 if not stars else 1 if stars <= 2.5 else 2 if stars <= 3 else 3


class Library:
    """Light index of the exported maps. Planes are read and inflated on demand."""

    def __init__(self, folder):
        self.folder = folder
        with open(os.path.join(folder, 'meta.json'), encoding='utf-8') as f:
            self.meta = json.load(f)
        if self.meta.get('version') != 4 or tuple(self.meta['planes']) != PLANES or self.meta['kinds'] != KINDS:
            raise ValueError('Unknown dataset format')
        if tuple(self.meta['modes']) != MODES:
            raise ValueError('The dataset uses another list of modes')
        self.records = []
        self.lines = []
        with open(os.path.join(folder, 'maps.jsonl'), 'rb') as f:
            position = 0
            for line in f:
                row = json.loads(line)
                self.lines.append(position)
                position += len(line)
                spawns = np.asarray(row['spawns'], np.float32).reshape(-1, 3)
                self.records.append(dict(
                    key=row['key'], name=row['name'], mode=MODES.index(row['mode']) if row['mode'] in MODES else 4,
                    stars=float(row['stars']), weight=float(row['weight']), family=int(row['family']),
                    holdout=bool(row['holdout']), left=int(row['left']), top=int(row['top']), width=int(row['width']),
                    height=int(row['height']), shard=int(row['shard']), offset=int(row['offset']),
                    length=int(row['length']), spawns=spawns,
                    # World units per repeat of the texture in the map's usual mapping, along x and y.
                    uv=(float(row['globals']['uvScaleX']), float(row['globals']['uvScaleY']))))
        self._files = {}

    def __len__(self):
        return len(self.records)

    def __getstate__(self):
        state = dict(self.__dict__)
        state['_files'] = {}
        return state

    def row(self, index):
        """The full JSON record of a map, objects included."""
        with open(os.path.join(self.folder, 'maps.jsonl'), 'rb') as f:
            f.seek(self.lines[index])
            return json.loads(f.readline())

    def planes(self, index):
        """uint8 [18, height, width]"""
        r = self.records[index]
        f = self._files.get(r['shard'])
        if f is None:
            f = self._files[r['shard']] = open(os.path.join(self.folder, 'rasters-%d.bin' % r['shard']), 'rb')
        f.seek(r['offset'])
        data = zlib.decompress(f.read(r['length']))
        return np.frombuffer(data, np.uint8).reshape(len(PLANES), r['height'], r['width'])

    def markers(self, index, x0=0, y0=0, width=None, height=None):
        """uint8 [10, height, width] of blobs at the spawn points inside a window given in pixels."""
        r = self.records[index]
        width = r['width'] if width is None else width
        height = r['height'] if height is None else height
        return splat_markers(r['spawns'], r['left'], r['top'], x0, y0, width, height)


def splat_markers(spawns, left, top, x0, y0, width, height):
    out = np.zeros((len(MARKERS), height, width), np.float32)
    reach = int(math.ceil(3 * MARKER_SIGMA))
    for team, x, y in spawns:
        plane = MARKER_OF_TEAM.get(int(team))
        if plane is None:
            continue
        px = (x - left) / UNITS - x0 - .5
        py = (y - top) / UNITS - y0 - .5
        cx, cy = int(round(px)), int(round(py))
        ax, bx = max(0, cx - reach), min(width - 1, cx + reach)
        ay, by = max(0, cy - reach), min(height - 1, cy + reach)
        if ax > bx or ay > by:
            continue
        ys = np.arange(ay, by + 1, dtype=np.float32)[:, None]
        xs = np.arange(ax, bx + 1, dtype=np.float32)[None]
        blob = np.exp(-((xs - px) ** 2 + (ys - py) ** 2) / (2 * MARKER_SIGMA ** 2))
        np.maximum(out[plane, ay:by + 1, ax:bx + 1], blob, out=out[plane, ay:by + 1, ax:bx + 1])
    return np.round(out * 255).astype(np.uint8)


def bent_ground(slope):
    """1 where the texture is bent: slopes [B, 4, H, W] (at full value) away from plain, mirrored or not."""
    a, b, c, d = slope.unbind(1)
    away = torch.stack(((a.abs() - 1).abs(), b.abs(), c.abs(), (d.abs() - 1).abs()), 1).amax(1, keepdim=True)
    return (away > BENT).float()


def _vectors(planes, keep):
    """Two planes of phase bytes -> cosine and sine of each, zero where `keep` is zero."""
    angle = planes.float() * (math.pi / 128)
    return torch.stack((angle[:, 0].cos(), angle[:, 0].sin(), angle[:, 1].cos(), angle[:, 1].sin()), 1) * keep


def featurise(raw):
    """uint8 [B, 18 + 10, H, W] (planes then markers) -> float [B, FEATURES, H, W]."""
    kinds = torch.arange(KINDS, device=raw.device, dtype=raw.dtype).view(1, KINDS, 1, 1)
    kind = (raw[:, :1].clamp(max=KINDS - 1) == kinds).float()
    decor = torch.stack([(raw[:, 1] & bit) > 0 for bit in (1, 2, 4)], 1).float()
    cover = raw[:, 2:3].float() / 255
    rgba = raw[:, 3:7].float() / 255
    scenery = raw[:, 9:12].float() / 255
    painted = (raw[:, 6:7] > 0).float()
    plain = torch.tensor(PLAIN_SLOPES, device=raw.device).view(1, 4, 1, 1)
    # Every polygon has its own slopes. What shows is their trend: the mean over the painted pixels
    # around, which costs the latent far less than the outline of every polygon.
    slope = (raw[:, SLOPE_AT:SLOPE_AT + 4].float() - TEXTURE_ZERO) / TEXTURE_LEVELS
    near = F.avg_pool2d(painted, 9, 1, 4)
    slope = torch.where(painted > 0, F.avg_pool2d(slope * painted, 9, 1, 4) / near.clamp(min=1e-6), plain)
    # The phase of the picture is only asked for on bent ground. On plain ground it runs through
    # every value, and the steady one is the displacement.
    picture = _vectors(raw[:, PHASE_AT:PHASE_AT + 2], bent_ground(slope) * painted)
    shift = _vectors(raw[:, 7:9], painted)
    hidden = ((raw[:, :1] > 0) & (raw[:, 6:7] <= HIDDEN_ALPHA)).float()
    markers = raw[:, len(PLANES):].float() / 255
    return torch.cat((kind, decor, cover, rgba, scenery, slope * SLOPE_SCALE, picture, shift, hidden, markers), 1)


def defeaturise(x):
    """Decoder output [B, FEATURES, H, W] -> uint8 planes [B, 9, H, W] in the layout of
    src/shared/mapgen/raster.ts (texture displacement zero: the server works it out), scenery
    coverage [B, 3, H, W] and marker maps [B, 10, H, W], both in 0..1, and the texture field as the
    twelve uint8 planes of src/shared/mapgen/textureLayout.ts."""
    kind = x[:, SLICES['kind']].argmax(1).to(torch.uint8)
    decor = (x[:, SLICES['decor']] > 0).to(torch.uint8)
    bits = decor[:, 0] + 2 * decor[:, 1] + 4 * decor[:, 2]
    cover = (x[:, SLICES['cover']].sigmoid()[:, 0] * 255).round().to(torch.uint8)
    rgba = (x[:, SLICES['rgba']].sigmoid() * 255).round().to(torch.uint8)
    # Collision polygons a mapper made invisible: nothing is painted there.
    shown = ~((x[:, SLICES['hidden']][:, 0] > 0) & (kind > 0))
    rgba = rgba * shown[:, None]
    zero = torch.zeros_like(kind)
    planes = torch.stack((kind, bits, cover, rgba[:, 0], rgba[:, 1], rgba[:, 2], rgba[:, 3], zero, zero), 1)
    slope = (x[:, SLICES['slope']].float() / SLOPE_SCALE * TEXTURE_LEVELS + TEXTURE_ZERO).round().clamp(0, 255)
    phase = (torch.cat((x[:, SLICES['picture']], x[:, SLICES['shift']]), 1).float().clamp(-1, 1) * 127 + 128).round()
    texture = torch.cat((slope, phase), 1).to(torch.uint8)
    return planes, x[:, SLICES['scenery']].sigmoid(), x[:, SLICES['markers']].sigmoid(), texture


class Crops(torch.utils.data.IterableDataset):
    """Endless random crops for the autoencoder: several per inflated map, mirrored at random.
    With `fixed` the same seed gives the same crops in every process: the probe of held-out crops
    must not change between a run and its continuation."""

    def __init__(self, library, indices, size=256, per_map=4, seed=0, fixed=False):
        self.library, self.indices, self.size, self.per_map, self.seed = library, list(indices), size, per_map, seed
        self.fixed = fixed
        # Larger maps hold more distinct places. The square root keeps small maps in play. Maps
        # the owner rated higher, and families without many copies, are seen a little more often.
        area = np.array([library.records[i]['width'] * library.records[i]['height'] for i in self.indices], np.float64)
        taste = np.array([library.records[i]['weight'] for i in self.indices], np.float64)
        # Weight 0 is a map the owner excluded while the training was interrupted (forget.ts, leaveOut).
        weight = np.sqrt(np.minimum(area, 1024 * 1024)) * np.sqrt(np.clip(taste, .05, 4)) * (taste > 0)
        self.draw = weight / weight.sum()

    def __iter__(self):
        info = torch.utils.data.get_worker_info()
        rng = np.random.default_rng(self.seed + 7919 * (info.id if info else 0)
                                    + (0 if self.fixed else int.from_bytes(os.urandom(4), 'little')))
        failures = 0
        while True:
            index = self.indices[rng.choice(len(self.indices), p=self.draw)]
            try:
                planes = self.library.planes(index)
                failures = 0
            except Exception:
                # One damaged record is skipped. A training set that cannot be read at all must
                # end the run instead of spinning for ever.
                failures += 1
                if failures >= 200:
                    raise
                continue
            for _ in range(self.per_map):
                yield self.crop(index, planes, rng)

    def crop(self, index, planes, rng):
        record, size = self.library.records[index], self.size
        height, width = planes.shape[1:]
        # Crops may hang over the border by a quarter, so the model sees map edges anywhere.
        x0 = int(rng.integers(-size // 4, max(1, width - size + size // 4 + 1)))
        y0 = int(rng.integers(-size // 4, max(1, height - size + size // 4 + 1)))
        out = np.zeros((len(PLANES) + len(MARKERS), size, size), np.uint8)
        ax, ay = max(0, x0), max(0, y0)
        bx, by = min(width, x0 + size), min(height, y0 + size)
        if bx > ax and by > ay:
            out[:len(PLANES), ay - y0:by - y0, ax - x0:bx - x0] = planes[:, ay:by, ax:bx]
        out[len(PLANES):] = splat_markers(record['spawns'], record['left'], record['top'], x0, y0, size, size)
        if rng.random() < .5:
            out = mirror(out, mirror_shift(record['width'], record['uv'][0]))
        return torch.from_numpy(np.ascontiguousarray(out))

    def one_of_each(self, most, stack):
        """A crop of each of up to `most` different maps, in stacks of `stack`: always the same ones."""
        rng = np.random.default_rng(self.seed)
        chosen = rng.permutation(self.indices)[:most]
        for start in range(0, len(chosen), stack):
            yield torch.stack([self.crop(i, self.library.planes(i), rng) for i in chosen[start:start + stack]])


# A mirrored map swaps the teams: Alpha and Bravo starts, flags and team-only polygons.
_MIRROR_KIND = np.arange(256, dtype=np.uint8)
for _a, _b in ((11, 13), (12, 14)):  # polyType + 1 of Alpha and Bravo bullets and players
    _MIRROR_KIND[_a], _MIRROR_KIND[_b] = _b, _a
MIRRORED_MARKER = [0, 2, 1, 4, 3, 5, 6, 7, 8, 9]


def mirror_shift(width, scale):
    """The byte `mirror` needs for a map whose raster is `width` pixels wide and whose texture
    repeats every `scale` world units along x. It is the same for the whole map and for any crop
    of it, so a mirrored crop is a crop of the mirrored map."""
    total = width * UNITS / scale
    return int(round((total - math.floor(total)) * 256)) & 255


def mirror(raw, shift=0):
    """Mirror uint8 planes [18 (+ 10), H, W] left to right. The ground is mirrored and the teams
    swap sides. The picture of the texture is not flipped: plain ground stays plain, and a texture
    that is bent bends the other way. Displacement is measured from the left edge of the frame
    before and after, and `shift` (see mirror_shift) keeps the picture phase of u in step with it."""
    out = raw[:, :, ::-1].copy()
    out[0] = _MIRROR_KIND[out[0]]
    # The displacement of the texture is measured against x, which now runs the other way.
    out[7] = (256 - out[7].astype(np.int16)) % 256
    # So do the two slopes that mix the axes, and the picture phase of u.
    for plane in (SLOPE_AT + 1, SLOPE_AT + 2):
        out[plane] = np.clip(256 - out[plane].astype(np.int16), 0, 255)
    out[PHASE_AT] = (shift - out[PHASE_AT].astype(np.int16)) % 256
    if len(out) > len(PLANES):
        out[len(PLANES):] = out[len(PLANES):][MIRRORED_MARKER]
    return out


def split(library):
    """Indices of training and held-out maps. Whole families are held out together."""
    train = [i for i, r in enumerate(library.records) if not r['holdout']]
    held = [i for i, r in enumerate(library.records) if r['holdout']]
    return train, held
