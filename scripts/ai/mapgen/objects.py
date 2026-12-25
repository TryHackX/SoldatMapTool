"""Everything of a map that is a list, written by a transformer that reads the map's latent grid.

One sequence per map: the globals (texture, its scale and where its plain mapping starts, sky
colours, weather, footsteps, jet fuel, kits, how the texture is laid out, how much scenery), then
spawn points and the map's palettes of pictures and tints. Each prop names a visible end on the
ground or a free centre, its pose, tint and the bullet collider that travels with it.

The palette comes first on purpose: real maps reuse a handful of pictures, so a prop only has to
choose among the map's own pictures, never among thousands.
"""
import collections
import math
import re

import numpy as np
import torch
from torch import nn
import torch.nn.functional as F

from data import MARKER_OF_TEAM, MARKERS, MIRRORED_MARKER, MODES, TASTES, TEAM_OF_MARKER

PAD, BOS = 0, 1
SPECIALS = 2
TEXTURES = 767          # most used textures; one more token stands for any other
MAX_PALETTE = 96
MAX_TOKENS = 5200
COARSE = 64             # world units per position cell: two latent cells
ORIGIN = 12             # position cells kept left of and above the frame, for props that hang over it
CELLS = 288
SCALES = 49             # magnitudes 1/16 .. 16, six per doubling, so 1/2, 1 and 2 are exact
# Jet fuel a map starts with. The editor's default of 190 and the round values mappers type are exact.
JETS = (0, 5, 10, 15, 20, 30, 45, 60, 80, 100, 125, 150, 190, 250, 350, 500)
ROTATIONS = 128
COLOURS = 512
COLLIDER = '\0collider'
COUNT_STEPS = (0, 1, 6, 16, 31, 51, 81, 121, 171, 231, 301, 401)
OFFSETS = 32            # steps of a repeat for where the plain mapping of the texture starts
UV_SCALES = 64          # steps of the texture scale
VOCABULARY_VERSION = 5  # counts up whenever the sequence changes what it says
TINTS = 16              # the first sixteen colours cover 98.7 % of a library map's props on average
FREE = (2, 6, 7)         # open air, over ground, near ground
# A free prop is given the places where the drawing shows scenery of its layer: this much of full
# strength within two pixels. The planes of a drawing are the autoencoder's, paler than a map's
# own. Of 3 551 free props of 87 library maps passed through it, 90 % have a twentieth of their
# own strength there and only 60 % have half of it, which was the limit before: it gathered the
# free scenery of a drawing on its few strongest spots. The assembler checks the same number.
PAINTED = .04
HEAD = (1, 5)            # hangs under a ceiling or by its head on a wall
DEFAULT_BOX = [0, 1, 0, 1, .6]
# Version 4 names, for a prop that stands on a floor or hangs under a ceiling, the place where it
# touches: the middle of the lower or of the upper edge of its picture. Earlier versions named the
# corner that the map file stores, which is a picture's height away from the floor: to stand a tree
# on the ground the network had to know how tall its picture is and guess the scale it had not
# written yet. After an hour of training four standing props in five were more than 28 units off
# their floor. A place on the surface is easy to learn and can be asked for when a map is written.
# Networks of versions 2 and 3 still load and keep their meaning.
# Version 3 writes the spawn points of a map: where players of each team start, the flags, kits and
# guns. A drawing only hints at them as faint blobs, and a map needs its two flags and both teams
# on their sides. Networks of version 2 still load: they write no spawn points.
SPAWN_FIELDS = ('spawn', 'xc', 'xf', 'yc', 'yf')
# Most spawn points of each kind (the order of data.MARKERS) that a map is written with.
SPAWN_LIMITS = (40, 40, 40, 2, 2, 4, 24, 24, 12, 12)
# The order they are written in: flags, then the starts of Alpha, Bravo and of everyone, then kits.
SPAWN_ORDER = (3, 4, 5, 1, 2, 0, 6, 7, 8, 9)
SPAWNS_END = len(MARKERS)
GLOBAL_FIELDS = ('texture', 'uvx', 'uvy', 'offx', 'offy', 'sky0', 'sky1', 'sky2', 'sky3', 'sky4', 'sky5', 'weather', 'steps',
                 'jet', 'grenades', 'medikits', 'stretch', 'count')
OLD_PROP_FIELDS = ('slot', 'support', 'xc', 'xf', 'yc', 'yf', 'sx', 'sy', 'rot', 'la', 'colour')
PROP_FIELDS = ('slot', 'support', 'la', 'xc', 'xf', 'yc', 'yf', 'sx', 'sy', 'rot', 'tint', 'collider')


def field_sizes(assets, version=VOCABULARY_VERSION):
    fields = collections.OrderedDict(
        texture=TEXTURES + 1, uvx=UV_SCALES, uvy=UV_SCALES, offx=OFFSETS, offy=OFFSETS,
        sky0=32, sky1=32, sky2=32, sky3=32, sky4=32, sky5=32, weather=4, steps=3,
        jet=len(JETS), grenades=16, medikits=16, stretch=3, count=len(COUNT_STEPS))
    if version >= 3:
        fields['spawn'] = len(MARKERS) + 1   # the kinds of spawn points, end of spawn points
    fields.update(
        asset=assets + 2,            # pictures, the collider, end of palette
        slot=MAX_PALETTE + 1,        # palette slots, end of props
        support=3, xc=CELLS, xf=16, yc=CELLS, yf=16, sx=2 * SCALES, sy=2 * SCALES, rot=ROTATIONS, la=24, colour=COLOURS)
    if version >= 5:
        fields.update(support=8, sy=SCALES, rot=2 * ROTATIONS, colour=COLOURS + 1, tint=TINTS, collider=201)
    return fields


def uv_bin(scale):
    """World units per repeat of the texture -> one of UV_SCALES steps, sixteen per doubling, from
    45 to 690 units. 64, 128, 256 and 512 are exact. The texture field is measured against this
    scale, so a coarse step would bend what was plain."""
    return int(min(UV_SCALES - 1, max(0, round(16 * math.log2(max(1e-3, scale) / 128)) + 24)))


def uv_value(index):
    return 128 * 2 ** ((index - 24) / 16)


def offset_bin(repeats):
    """A phase in repeats (any real number) -> one of OFFSETS steps of a repeat."""
    return int(round((repeats - math.floor(repeats)) * OFFSETS)) % OFFSETS


def scale_bin(value):
    magnitude = min(16., max(1 / 16, abs(value)))
    k = int(round(24 + 6 * math.log2(magnitude)))
    return k + (SCALES if value < 0 else 0)


def scale_value(index):
    sign = -1 if index >= SCALES else 1
    return sign * 2 ** ((index % SCALES - 24) / 6)


def anchor_offsets(width, height, scale_x, scale_y, rotation):
    """Where a prop touches the ground, measured from the place its file stores: the middle of the
    edge of its picture that ends up lower (it stands on that) and of the one that ends up higher
    (it hangs from that). The transform is computePropCorners in src/shared/pmsParser.ts."""
    c, s = math.cos(-rotation), math.sin(-rotation)
    first = (c * scale_x * width / 2 + s, s * scale_x * width / 2 - c + 1)
    second = (first[0] - s * scale_y * height, first[1] + c * scale_y * height)
    return (first, second) if first[1] >= second[1] else (second, first)


def jet_bin(value):
    return min(range(len(JETS)), key=lambda i: abs(JETS[i] - value))


def count_bin(n):
    return max(i for i, low in enumerate(COUNT_STEPS) if n >= low)


def picture_key(file):
    return re.sub(r'\.[^.\\/]+$', '', file.lower())


def classify(p):
    """The visible end that touches the outline. In 139 541 library props the peak runs from
    12 units inside to 4 outside; allow more for long pictures and for the steps of the raster."""
    if 'b' not in p:
        raise ValueError('Missing prop measures. Please export again for objects vocabulary 5.')
    b, h, c, u = p['b'], p['h'], p['c'], p['u']
    length = math.hypot(h[0] - b[0], h[1] - b[1])
    out, inn = 10 + min(14, .1 * length), 14 + min(18, .15 * length)

    def holds(end, grow):
        return (end[3] is not None and -inn <= end[2] <= out
                and abs(math.remainder(grow - end[3], math.tau)) <= math.pi / 3)

    head = holds(h, u + math.pi)
    if holds(b, u) and (not head or abs(b[2]) <= abs(h[2]) + 2):
        ny = math.sin(b[3])
        return 0 if ny < -.7071 else 4 if ny > .7071 else 3
    if head and math.sin(h[3]) >= -.7071:
        return 1 if math.sin(h[3]) > .7071 else 5
    return 6 if c[2] < 0 else 7 if c[2] < 48 else 2


def readings(p, support):
    """Turn from the surface, turn from upright and tilt of the surface from level."""
    world = math.remainder(p['u'] + math.pi / 2, math.tau)
    if support in FREE:
        return None, world, None
    facing = p['h' if support in HEAD else 'b'][3]
    grow = p['u'] + (math.pi if support in HEAD else 0)
    return math.remainder(grow - facing, math.tau), world, abs(math.remainder(world - (grow - facing), math.tau))


def rotation_bin(p, support, follows, mirrored):
    surface, world, tilt = readings(p, support)
    relative = support not in FREE
    if support in (0, 1):
        relative = follows if tilt <= math.radians(10) else abs(surface) < abs(world)
    # Mirroring both grow and facing (pi - angle) negates their difference.
    turn = surface if relative else world
    step = round((-turn if mirrored else turn) * ROTATIONS / math.tau) % ROTATIONS
    return step if relative else ROTATIONS + step


def collider_bin(k):
    """The collider of a prop as one value. Its place is counted along the picture's own axes, and
    a mirrored picture has a mirrored axis: the same numbers describe it in a mirrored map."""
    if k is None:
        return 0
    du, dv, ratio = k
    step = lambda v: min(4, max(0, round(v * 5) + 2))
    r = min(7, round(2 * math.log2(max(.25, ratio) * 4)))
    return 1 + r * 25 + step(dv) * 5 + step(du)


class Vocabulary:
    """Token numbers of every field, and the lists behind the picture, texture and colour tokens."""

    def __init__(self, assets, textures, colours, sizes=None, version=VOCABULARY_VERSION,
                 boxes=None, follows=None, classes=None, colliders=None):
        self.version = version
        self.assets, self.textures = list(assets), list(textures)
        # Width and height that library maps store for each picture. The game draws a prop at the
        # stored size, whatever the pixel size of the file is today.
        self.asset_sizes = [list(size) for size in sizes] if sizes else [[0, 0]] * len(self.assets)
        self.boxes = boxes if boxes is not None else [DEFAULT_BOX.copy() for _ in self.assets]
        self.follows = follows if follows is not None else [False] * len(self.assets)
        self.classes = classes if classes is not None else [[True] * 8 for _ in self.assets]
        self.colliders = colliders if colliders is not None else [True] * len(self.assets)
        self.colours = np.asarray(colours, np.int32).reshape(-1, 3)
        self._nearest_colour = {}
        self.asset_index = {name: i for i, name in enumerate(self.assets)}
        self.texture_index = {name: i for i, name in enumerate(self.textures)}
        self.sizes = field_sizes(len(self.assets), version)
        self.fields = list(self.sizes)
        self.offset, at = {}, SPECIALS
        for name, size in self.sizes.items():
            self.offset[name] = at
            at += size
        self.size = at
        self.collider = len(self.assets)
        self.palette_end = len(self.assets) + 1
        self.props_end = MAX_PALETTE

    def token(self, field, value):
        return self.offset[field] + int(value)

    def colour_bin(self, rgb):
        # Maps repeat a few colours thousands of times: look each one up once.
        key = (int(rgb[0]), int(rgb[1]), int(rgb[2]))
        found = self._nearest_colour.get(key)
        if found is None:
            d = self.colours - np.asarray(key, np.int32)[None]
            found = self._nearest_colour[key] = int((d * d).sum(1).argmin())
        return found

    def to_json(self):
        data = dict(version=self.version, assets=self.assets, textures=self.textures, colours=self.colours.tolist(),
                    sizes=self.asset_sizes)
        if self.version >= 5:
            data.update(boxes=self.boxes, follows=self.follows, classes=self.classes, colliders=self.colliders)
        return data

    @staticmethod
    def from_json(data):
        # The token numbers follow from the list of fields: a vocabulary of another list reads as noise.
        if data.get('version') not in (2, 3, 4, VOCABULARY_VERSION):
            raise ValueError('The objects network was trained with another list of fields. Train the Map AI again.')
        return Vocabulary(data['assets'], data['textures'], data['colours'], data.get('sizes'), data['version'],
                          data.get('boxes'), data.get('follows'), data.get('classes'), data.get('colliders'))


def build_vocabulary(rows, boxes=None):
    """rows: iterable of full map records of the training families."""
    asset_maps, asset_uses, textures, colours = (collections.Counter() for _ in range(4))
    stored = collections.defaultdict(collections.Counter)
    poses = collections.defaultdict(collections.Counter)
    follows, upright, colliders = (collections.Counter() for _ in range(3))
    for row in rows:
        names = set()
        for p in row['props']:
            name = p['file'].lower()
            asset_uses[name] += 1
            support = classify(p)
            poses[name][support] += 1
            if 'k' in p:
                colliders[name] += 1
            if support in (0, 1):
                surface, world, tilt = readings(p, support)
                if tilt >= math.radians(15):
                    if abs(surface) <= math.radians(8):
                        follows[name] += 1
                    elif abs(world) <= math.radians(8):
                        upright[name] += 1
            names.add(name)
            colours[tuple(v >> 4 for v in p['colour'])] += 1
            if p.get('width', 0) > 0 and p.get('height', 0) > 0:
                stored[name][(p['width'], p['height'])] += 1
        asset_maps.update(names)
        textures[row['globals']['texture'].lower()] += 1
    # A picture that only one map uses cannot be learned and would only be copied.
    assets = sorted((name for name, n in asset_maps.items() if n >= 2), key=lambda name: (-asset_uses[name], name))
    top_textures = [name for name, _ in textures.most_common(TEXTURES)]
    white = (15, 15, 15)
    palette = [white] + [c for c, _ in colours.most_common(COLOURS) if c != white][:COLOURS - 1]
    while len(palette) < COLOURS:
        palette.append(white)
    sizes = [list(stored[name].most_common(1)[0][0]) if stored[name] else [0, 0] for name in assets]
    # On a slope upright is twice as common as following the ground. Require five clear
    # examples before a picture's own habit decides how it is written on level ground.
    examples = follows + upright
    return Vocabulary(assets, top_textures, [[v * 17 for v in c] for c in palette], sizes,
                      boxes=[(boxes or {}).get(picture_key(a), DEFAULT_BOX) for a in assets],
                      follows=[examples[a] >= 5 and follows[a] >= .6 * examples[a] for a in assets],
                      classes=[[asset_uses[a] < 30 or poses[a][s] >= .03 * asset_uses[a] for s in range(8)] for a in assets],
                      colliders=[asset_uses[a] < 20 or colliders[a] > 0 for a in assets])


def tokenise(vocab, row, stretch, mirrored=False, sources=None):
    """One map as int16 tokens. Returns None for a map without usable globals."""
    g = row['globals']
    t = vocab.token
    width_units = row['width'] * 4
    # A mirrored map keeps the picture of its texture and starts its plain mapping from the other
    # side: the offset along x changes sign (see `mirror` in data.py).
    offset_x = g.get('uvOffsetX', 0.)
    out = [BOS, t('texture', vocab.texture_index.get(g['texture'].lower(), TEXTURES)),
           t('uvx', uv_bin(g['uvScaleX'])), t('uvy', uv_bin(g['uvScaleY'])),
           t('offx', offset_bin(-offset_x if mirrored else offset_x)), t('offy', offset_bin(g.get('uvOffsetY', 0.)))]
    out += [t('sky%d' % i, v >> 3) for i, v in enumerate(list(g['skyTop']) + list(g['skyBottom']))]
    out += [t('weather', min(3, max(0, g['weather']))), t('steps', min(2, max(0, g['steps']))),
            t('jet', jet_bin(g['jet'])),
            t('grenades', min(15, max(0, g['grenades']))), t('medikits', min(15, max(0, g['medikits']))),
            t('stretch', 0 if stretch < .15 else 1 if stretch < .6 else 2)]
    modern = vocab.version >= 5
    props = []
    for i, p in enumerate(row['props']):
        if modern:
            support = classify(p)
        asset = vocab.asset_index.get(p['file'].lower())
        if asset is None:
            continue
        if modern:
            x, y = p['c' if support in FREE else 'h' if support in HEAD else 'b'][:2]
            x -= row['left']
            sx = scale_bin(abs(p['scaleX']))
            if (p['scaleX'] * p['scaleY'] < 0) != mirrored:
                sx += SCALES
            props.append((asset, width_units - x if mirrored else x, y - row['top'], sx, scale_bin(abs(p['scaleY'])),
                          rotation_bin(p, support, vocab.follows[asset], mirrored), p['level'], p['alpha'], p['colour'],
                          support, collider_bin(p.get('k')), i))
            continue
        x, sx, rot = p['x'] - row['left'], p['scaleX'], p['rotation']
        if mirrored:
            x, sx, rot = width_units - x, -sx, -rot
        y = p['y'] - row['top']
        if vocab.version >= 4 and p['support'] in (0, 1):
            dx, dy = anchor_offsets(p.get('width') or 64, p.get('height') or 64, sx, p['scaleY'], rot)[p['support']]
            x, y = x + dx, y + dy
        props.append((asset, x, y, sx, p['scaleY'], rot, p['level'], p['alpha'], p['colour'], p['support']))
    for x, y, diameter in (() if modern else row['colliders']):
        x -= row['left']
        props.append((vocab.collider, width_units - x if mirrored else x, y - row['top'], diameter / 32, 1., 0., 0, 255,
                      (255, 255, 255), 2))

    def cell(v):
        c = int(math.floor(v / COARSE)) + ORIGIN
        return min(CELLS - 1, max(0, c)), int(math.floor((v % COARSE) / 4)) if 0 <= c < CELLS else 0

    # Spawn points, by kind and then from left to right. More of one kind than a map is written
    # with are thinned evenly.
    spawns = []
    if 'spawn' in vocab.sizes:
        kinds = [[] for _ in MARKERS]
        for team, x, y in row.get('spawns', ()):
            kind = MARKER_OF_TEAM.get(int(team))
            if kind is None:
                continue
            x -= row['left']
            if mirrored:
                kind, x = MIRRORED_MARKER[kind], width_units - x
            xc, xf = cell(x)
            yc, yf = cell(y - row['top'])
            kinds[kind].append((xc, yc, yf, xf))
        for kind in SPAWN_ORDER:
            places = sorted(kinds[kind])
            if len(places) > SPAWN_LIMITS[kind]:
                places = [places[i] for i in np.linspace(0, len(places) - 1, SPAWN_LIMITS[kind]).round().astype(int)]
            for xc, yc, yf, xf in places:
                spawns += [t('spawn', kind), t('xc', xc), t('xf', xf), t('yc', yc), t('yf', yf)]
        spawns.append(t('spawn', SPAWNS_END))
    uses = collections.Counter(p[0] for p in props)
    palette = [asset for asset, _ in uses.most_common(MAX_PALETTE)]
    slot = {asset: i for i, asset in enumerate(palette)}
    props = [p for p in props if p[0] in slot]
    tints = []
    if modern:
        colours = collections.Counter(vocab.colour_bin(p[8]) for p in props)
        tints = [c for c, _ in colours.most_common(TINTS)]
    fields = PROP_FIELDS if modern else OLD_PROP_FIELDS
    budget = (MAX_TOKENS - len(out) - 1 - len(spawns) - len(palette) - 2 - len(tints) - int(modern)) // len(fields)
    if len(props) > budget:
        # Thin evenly instead of cutting off one side of the map.
        keep = np.linspace(0, len(props) - 1, budget).round().astype(int)
        props = [props[i] for i in keep]
    out.append(t('count', count_bin(len(props))))
    out += spawns
    out += [t('asset', asset) for asset in palette] + [t('asset', vocab.palette_end)]

    rows = []
    if modern:
        out += [t('colour', c) for c in tints] + [t('colour', COLOURS)]
        tint_slot = {c: i for i, c in enumerate(tints)}
    for prop in props:
        asset, x, y, sx, sy, rot, level, alpha, colour, support = prop[:10]
        xc, xf = cell(x)
        yc, yf = cell(y)
        if modern:
            tint = tint_slot.get(vocab.colour_bin(colour))
            if tint is None:
                d = vocab.colours[tints] - np.asarray(colour, np.int32)
                tint = int((d * d).sum(1).argmin())
            la = min(2, max(0, level)) * 8 + min(7, (255 - min(255, max(0, alpha))) // 32)
            values = (slot[asset], support, la, xc, xf, yc, yf, sx, sy, rot, tint, prop[10])
            rows.append((xc, yc, yf, xf, [t(f, v) for f, v in zip(fields, values)], prop[11]))
            continue
        rows.append((xc, yc, yf, xf, [
            t('slot', slot[asset]), t('support', min(2, max(0, support))), t('xc', xc), t('xf', xf), t('yc', yc), t('yf', yf),
            t('sx', scale_bin(sx)), t('sy', scale_bin(sy)),
            t('rot', int(round(rot / (2 * math.pi) * ROTATIONS)) % ROTATIONS),
            t('la', min(2, max(0, level)) * 8 + min(7, (255 - min(255, max(0, alpha))) // 32)),
            t('colour', vocab.colour_bin(colour))]))
    rows.sort(key=lambda r: r[:4])
    for row_ in rows:
        out += row_[4]
        if modern and sources is not None:
            sources.append(row_[5])  # original row numbers for the library round trip
    out.append(t('slot', vocab.props_end))
    return np.asarray(out, np.int16)


def detokenise(vocab, tokens, left, top):
    """Tokens of one map -> globals, spawn points (team, x, y), props and colliders in world
    coordinates. Stops at the first token that does not fit the grammar, so a cut-off sequence still
    gives a valid map."""
    tokens = [int(v) for v in tokens]
    value = {}

    def read(field, at):
        v = tokens[at] - vocab.offset[field] if at < len(tokens) else -1
        return v if 0 <= v < vocab.sizes[field] else None

    at = 1
    for field in GLOBAL_FIELDS:
        v = read(field, at)
        if v is None:
            return None
        value[field] = v
        at += 1
    texture = vocab.textures[value['texture']] if value['texture'] < len(vocab.textures) else None
    sky = [value['sky%d' % i] * 8 + 4 for i in range(6)]
    result = dict(texture=texture, uvScaleX=uv_value(value['uvx']), uvScaleY=uv_value(value['uvy']),
                  uvOffsetX=value['offx'] / OFFSETS, uvOffsetY=value['offy'] / OFFSETS, skyTop=sky[:3],
                  skyBottom=sky[3:], weather=value['weather'], steps=value['steps'], jet=JETS[value['jet']],
                  grenades=value['grenades'], medikits=value['medikits'], stretch=value['stretch'], spawns=[], props=[],
                  colliders=[])
    if 'spawn' in vocab.sizes:
        while True:
            kind = read('spawn', at)
            at += 1
            if kind is None:
                return result
            if kind == SPAWNS_END:
                break
            place = [read(field, at + i) for i, field in enumerate(SPAWN_FIELDS[1:])]
            at += len(place)
            if any(v is None for v in place):
                return result
            xc, xf, yc, yf = place
            result['spawns'].append([TEAM_OF_MARKER[kind], left + (xc - ORIGIN) * COARSE + xf * 4 + 2,
                                     top + (yc - ORIGIN) * COARSE + yf * 4 + 2])
    palette = []
    while True:
        v = read('asset', at)
        at += 1
        if v is None or v == vocab.palette_end:
            break
        if vocab.version >= 5 and v == vocab.collider:
            return result
        palette.append(v)
    modern = vocab.version >= 5
    fields = PROP_FIELDS if modern else OLD_PROP_FIELDS
    tints = []
    if modern:
        while True:
            v = read('colour', at)
            at += 1
            if v is None or v == COLOURS:
                break
            tints.append(v)
    while at + len(fields) <= len(tokens):
        row = [read(field, at + i) for i, field in enumerate(fields)]
        at += len(fields)
        if row[0] is None or row[0] == vocab.props_end or row[0] >= len(palette) or any(v is None for v in row):
            break
        if modern:
            slot, support, la, xc, xf, yc, yf, sx, sy, rot, tint, collider = row
            if tint >= len(tints):
                break
            colour = tints[tint]
        else:
            slot, support, xc, xf, yc, yf, sx, sy, rot, la, colour = row
        x = left + (xc - ORIGIN) * COARSE + xf * 4 + 2
        y = top + (yc - ORIGIN) * COARSE + yf * 4 + 2
        asset = palette[slot]
        if asset == vocab.collider:
            result['colliders'].append([x, y, round(abs(scale_value(sx)) * 32, 2)])
            continue
        width, height = vocab.asset_sizes[asset]
        if modern:
            box = vocab.boxes[asset]
            prop = dict(file=vocab.assets[asset], support=support, at=[x, y], width=width, height=height,
                        frame='surface' if rot < ROTATIONS else 'world', turn=(rot % ROTATIONS) * math.tau / ROTATIONS,
                        scaleX=scale_value(sx), scaleY=scale_value(sy), level=la // 8, alpha=255 - 32 * (la % 8),
                        colour=vocab.colours[colour].tolist(), box=box[:4], opacity=box[4])
            if collider:
                r, uv = divmod(collider - 1, 25)
                v, u = divmod(uv, 5)
                prop['collider'] = [(u - 2) / 5, (v - 2) / 5, .25 * 2 ** (r / 2)]
            result['props'].append(prop)
            continue
        prop = dict(file=vocab.assets[asset], x=x, y=y, support=support, width=width, height=height,
                    scaleX=round(scale_value(sx), 4),
                    scaleY=round(scale_value(sy), 4), rotation=round(rot * 2 * math.pi / ROTATIONS, 5),
                    level=la // 8, alpha=255 - 32 * (la % 8), colour=vocab.colours[colour].tolist())
        if vocab.version >= 4 and support in (0, 1):
            # The place named is where the prop touches. `anchor` keeps it for a reader that knows
            # the size of the picture better than the vocabulary does.
            dx, dy = anchor_offsets(width or 64, height or 64, prop['scaleX'], prop['scaleY'], prop['rotation'])[support]
            prop.update(x=round(x - dx, 2), y=round(y - dy, 2), anchor=[x, y])
        result['props'].append(prop)
    return result


def coordinate_code(position, dim):
    """Sinusoidal code of a position cell. The same code marks where a latent cell is and which cell
    a prop token names, so the two can find each other."""
    half = dim // 2
    freq = torch.exp(-math.log(2000.) * torch.arange(half, device=position.device) / half)
    angle = position[..., None].float() * freq
    return torch.cat((angle.sin(), angle.cos()), -1)


class Layer(nn.Module):
    """Pre-norm transformer layer: self-attention, optional cross-attention to the map, feed-forward."""

    def __init__(self, d, heads, cross, dropout=0.):
        super().__init__()
        self.heads = heads
        self.drop = nn.Dropout(dropout)
        self.norm1 = nn.LayerNorm(d)
        self.qkv = nn.Linear(d, 3 * d)
        self.out1 = nn.Linear(d, d)
        self.cross = cross
        if cross:
            self.norm2 = nn.LayerNorm(d)
            self.q = nn.Linear(d, d)
            self.kv = nn.Linear(d, 2 * d)
            self.out2 = nn.Linear(d, d)
        self.norm3 = nn.LayerNorm(d)
        self.mlp = nn.Sequential(nn.Linear(d, 4 * d), nn.GELU(), nn.Linear(4 * d, d))

    def split(self, x):
        b, n, d = x.shape
        return x.view(b, n, self.heads, d // self.heads).transpose(1, 2)

    def memory_keys(self, memory):
        k, v = self.kv(memory).chunk(2, -1)
        return self.split(k), self.split(v)

    def forward(self, x, memory=None, memory_mask=None, causal=False, cache=None):
        """cache: dict with this layer's earlier keys and values, for writing one token at a time."""
        b, n, d = x.shape
        q, k, v = self.qkv(self.norm1(x)).chunk(3, -1)
        q, k, v = self.split(q), self.split(k), self.split(v)
        if cache is not None:
            if 'k' in cache:
                k, v = torch.cat((cache['k'], k), 2), torch.cat((cache['v'], v), 2)
            cache['k'], cache['v'] = k, v
            y = F.scaled_dot_product_attention(q, k, v)
        else:
            y = F.scaled_dot_product_attention(q, k, v, is_causal=causal)
        x = x + self.drop(self.out1(y.transpose(1, 2).reshape(b, n, d)))
        if self.cross:
            if cache is not None and 'mk' in cache:
                mk, mv = cache['mk'], cache['mv']
            else:
                mk, mv = self.memory_keys(memory)
                if cache is not None:
                    cache['mk'], cache['mv'] = mk, mv
            y = F.scaled_dot_product_attention(self.split(self.q(self.norm2(x))), mk, mv, attn_mask=memory_mask)
            x = x + self.drop(self.out2(y.transpose(1, 2).reshape(b, n, d)))
        return x + self.drop(self.mlp(self.norm3(x)))


class ObjectsNet(nn.Module):
    def __init__(self, sizes, latent=16, d=384, layers=8, heads=6, memory_layers=2, dropout=.1):
        """sizes: ordered mapping of field name -> number of values (Vocabulary.sizes)."""
        super().__init__()
        self.config = dict(sizes=dict(sizes), latent=latent, d=d, layers=layers, heads=heads, memory_layers=memory_layers,
                           dropout=dropout)
        self.fields = list(sizes)
        self.sizes = dict(sizes)
        self.offset, at = {}, SPECIALS
        for name, size in sizes.items():
            self.offset[name] = at
            at += size
        self.vocab = at
        self.d = d
        self.token = nn.Embedding(self.vocab, d)
        self.position = nn.Embedding(MAX_TOKENS + 8, d)
        self.next_field = nn.Embedding(len(self.fields) + 1, d)
        self.mode = nn.Embedding(len(MODES) + 1, d)
        self.taste = nn.Embedding(TASTES, d)
        self.cell = nn.Linear(latent * 4, d)
        self.memory = nn.ModuleList(Layer(d, heads, False, dropout) for _ in range(memory_layers))
        self.memory_norm = nn.LayerNorm(d)
        self.layers = nn.ModuleList(Layer(d, heads, True, dropout) for _ in range(layers))
        self.norm = nn.LayerNorm(d)
        self.heads_out = nn.ModuleDict({name: nn.Linear(d, size) for name, size in sizes.items()})
        field_of = torch.zeros(self.vocab, dtype=torch.long)
        for i, name in enumerate(self.fields):
            field_of[self.offset[name]:self.offset[name] + sizes[name]] = i + 1
        self.register_buffer('field_of', field_of, persistent=False)

    def encode_map(self, latents, mask, mode, taste):
        """latents: [B, 16, h, w] normalised, h and w even, padded with zeros; mask: [B, h, w] bool, True inside the map.

        Returns the memory [B, 2 + h/2 * w/2, d] and its attention mask [B, 1, 1, M]."""
        b, _, h, w = latents.shape
        cells = F.pixel_unshuffle(latents, 2).flatten(2).transpose(1, 2)
        ys = torch.arange(h // 2, device=latents.device) + ORIGIN
        xs = torch.arange(w // 2, device=latents.device) + ORIGIN
        where = torch.cat((coordinate_code(xs, self.d // 2)[None].expand(h // 2, -1, -1),
                           coordinate_code(ys, self.d // 2)[:, None].expand(-1, w // 2, -1)), -1).flatten(0, 1)
        x = self.cell(cells) + where[None].to(cells.dtype)
        x = torch.cat((self.mode(mode)[:, None], self.taste(taste)[:, None], x), 1)
        inside = F.max_pool2d(mask.float()[:, None], 2).flatten(1) > 0
        keep = torch.cat((torch.ones((b, 2), dtype=torch.bool, device=latents.device), inside), 1)[:, None, None]
        for layer in self.memory:
            x = layer(x, memory_mask=None) if keep.all() else self._masked(layer, x, keep)
        return self.memory_norm(x), keep

    @staticmethod
    def _masked(layer, x, keep):
        # Self-attention among the cells of the map only: padding must not be attended to.
        b, n, d = x.shape
        q, k, v = layer.qkv(layer.norm1(x)).chunk(3, -1)
        y = F.scaled_dot_product_attention(layer.split(q), layer.split(k), layer.split(v), attn_mask=keep)
        x = x + layer.drop(layer.out1(y.transpose(1, 2).reshape(b, n, d)))
        return x + layer.drop(layer.mlp(layer.norm3(x)))

    def embed(self, tokens, positions, following):
        """tokens: [B, L]; positions: [L] or [B, L]; following: field index + 1 of the token that comes next."""
        x = self.token(tokens) + self.position(positions) + self.next_field(following)
        # A token that names a position cell also carries that cell's code.
        for field, half in (('xc', 0), ('yc', 1)):
            start = self.offset[field]
            named = (tokens >= start) & (tokens < start + self.sizes[field])
            if named.any():
                code = coordinate_code((tokens - start).clamp(min=0), self.d // 2).to(x.dtype)
                zero = torch.zeros_like(code)
                x = x + torch.where(named[..., None], torch.cat((code, zero) if half == 0 else (zero, code), -1), torch.zeros_like(x))
        return x

    def forward(self, tokens, memory, memory_mask):
        """Teacher forcing. Returns the hidden states [B, L - 1, d] that predict tokens[:, 1:]."""
        inputs, targets = tokens[:, :-1], tokens[:, 1:]
        positions = torch.arange(inputs.shape[1], device=tokens.device)
        x = self.embed(inputs, positions[None], self.field_of[targets])
        for layer in self.layers:
            x = layer(x, memory, memory_mask, causal=True)
        return self.norm(x)

    def loss(self, tokens, memory, memory_mask, known=None):
        """Mean negative log-likelihood per token, and the sum and count per field. known: optional
        bool per token of the vocabulary; only these are scored, and only against each other."""
        hidden = self.forward(tokens, memory, memory_mask)
        targets = tokens[:, 1:]
        kinds = self.field_of[targets]
        total, count, parts = hidden.new_zeros((), dtype=torch.float32), 0, {}
        for i, name in enumerate(self.fields):
            chosen = kinds == i + 1
            if known is not None:
                chosen &= known[targets]
            n = int(chosen.sum())
            if not n:
                continue
            logits = self.heads_out[name](hidden[chosen]).float()
            if known is not None:
                logits = logits.masked_fill(~known[self.offset[name]:self.offset[name] + self.sizes[name]], -math.inf)
            nll = F.cross_entropy(logits, targets[chosen] - self.offset[name], reduction='sum')
            total = total + nll
            count += n
            parts[name] = (nll.detach(), n)
        return total / max(1, count), parts

    @torch.no_grad()
    def generate(self, memory, memory_mask, *, temperature=1., top_p=.95, limits=None, generator=None, max_tokens=MAX_TOKENS,
                 palette_end=None, props_end=MAX_PALETTE, forced=None, temperatures=None, progress=None, frame=None,
                 props=True, standing=None, surfaces=None, always=(), never=(), most=None, vocab=None,
                 places=None, scenery=None, regions=None, layout=None, given=(), pictures=0, pace=None):
        """Write one map's tokens (batch of one), following the grammar of the sequence.

        progress: optional function of (props written, props the map said it would have), called
        every sixteen props. A map with much scenery takes minutes to write.
        temperatures: optional dict field -> temperature for that field alone.
        limits: optional dict field -> (low, high) of allowed values, e.g. to fix the amount of scenery.
        forced: optional dict field -> value, written instead of sampling (for example the texture).
        props: False stops after the spawn points: a map without scenery. What was written until
        then is what the same seed writes with scenery.
        always, never: kinds of spawn point that every map of the mode has, and that none has. When
        the list moves on past a kind it must have, or ends, without one, that kind is written first;
        a kind of `never` is not written.
        most: optional number of spawn points of each kind that a map of the mode has at most.
        standing: optional bool [kinds of spawn point, rows, columns], one entry per four world units
        of the map: where a spawn point of a kind may be. The network still chooses the place, among
        those. A kind with no place at all is written as the network likes.
        surfaces: optional bool [2, rows, columns] of the same grid: where a prop that stands may
        touch a floor, and where one that hangs may touch a ceiling (version 4).
        places, scenery: version 5 places per class and drawn coverage per layer. vocab supplies
        the habits and opacity of the pictures. regions labels air with room for a soldier.
        layout: optional list with, for every kind of spawn point, bool [n, rows, columns] on the grid
        of `standing`: the reach of the layout around each of the n spawn points of that kind of the
        drawing's layout map (worker.plan_of). The map is written with at least as many of a kind as
        the layout map has, as far as the mode's habits allow: the i-th within the reach of the
        layout map's i-th, and any further one within the reach of any of them, wherever the drawing
        has room for it there.
        frame: optional (width, height) of the map in world units. A spawn point is then written
        inside the map, and a prop no further outside than the margin kept for props that hang over
        its edge. A trained network keeps to that by itself nearly always; one start point far out
        in the void is still one too many.
        given: the first tokens after BOS of a map that exists (tokenise), written as they are. The network
        chooses where one of them is None, and everything after them.
        pictures: the palette has at least so many, as far as there are enough that have a place.
        pace: optional number of props for every value of `xc`. The props are written from left to right, and a cell takes
        no more once its number is written: so a long list reaches the other side of the map. It ends at the last number.
        palette_end: the value of `asset` that closes the palette (Vocabulary.palette_end).
        """
        device = memory.device
        caches = [dict() for _ in self.layers]
        tokens = [BOS]
        plan = list(GLOBAL_FIELDS)
        stage, slots, used = 'globals', 0, set()
        written, promised = 0, 0
        placed = [0] * len(MARKERS)
        fine = COARSE // 4
        room, place = None, {}
        modern = 'tint' in self.sizes
        fields = PROP_FIELDS if modern else OLD_PROP_FIELDS
        palette, tints = [], []
        asset = support = None
        if palette_end is None:
            palette_end = self.sizes['asset'] - 1
        available = places.flatten(1).any(1).tolist() if places is not None else [True] * 8
        # Pictures for which the map has no place of a class they are used in.
        homeless = (~(torch.tensor(vocab.classes, device=device) & torch.tensor(available, device=device)).any(1)
                    if places is not None and vocab is not None and not all(available) else None)
        # Scenery of each layer within two pixels, as a share of full strength.
        drawn = F.max_pool2d(scenery.float()[None], 5, 1, 2)[0] if scenery is not None else None
        region, large = None, None
        if regions is not None and standing is not None:
            counts = torch.bincount(regions[standing.any(0)].long(), minlength=int(regions.max()) + 1)
            counts[0] = 0
            large = (regions > 0) & (counts[regions.long()] * 4 >= counts.max())
        while len(tokens) < max_tokens:
            field = plan.pop(0) if plan else {'palette': 'asset', 'spawns': 'spawn', 'tints': 'colour'}.get(stage)
            if field is None:
                break
            own = given[len(tokens) - 1] if len(tokens) <= len(given) else None
            index = self.fields.index(field) + 1
            x = self.embed(torch.tensor([[tokens[-1]]], device=device), torch.tensor([[len(tokens) - 1]], device=device),
                           torch.tensor([[index]], device=device))
            for layer, cache in zip(self.layers, caches):
                x = layer(x, memory, memory_mask, cache=cache)
            logits = self.heads_out[field](self.norm(x)[0, -1]).float() / max(1e-3, (temperatures or {}).get(field, temperature))
            if field == 'slot':
                # Only pictures of this map's palette, or the end of the list.
                allowed = torch.zeros_like(logits, dtype=torch.bool)
                if not modern or (tints and len(tokens) + len(fields) < max_tokens):
                    allowed[:slots] = True
                allowed[props_end] = True
                if pace is not None and written >= pace[-1]:
                    allowed[:props_end] = False
                logits = logits.masked_fill(~allowed, -math.inf)
            if field == 'spawn':
                # No more of a kind than a map is written with.
                for kind, n in enumerate(placed):
                    if n >= (SPAWN_LIMITS[kind] if most is None else min(SPAWN_LIMITS[kind], most[kind])) or kind in never:
                        logits[kind] = -math.inf
            if modern:
                if field == 'asset':
                    logits[palette_end - 1] = -math.inf   # reserved for colliders in older files
                    if homeless is not None:
                        logits[:len(homeless)].masked_fill_(homeless, -math.inf)
                elif field == 'colour':
                    if not slots or len(tints) >= TINTS:
                        logits[:COLOURS] = -math.inf
                    elif tints:
                        logits[tints] = -math.inf
                    else:
                        # A map that listed pictures lists a tint: without one it could place none.
                        logits[COLOURS] = -math.inf
                elif field == 'support':
                    usual = vocab.classes[asset] if vocab is not None else [True] * 8
                    allowed = [a and b for a, b in zip(usual, available)]
                    logits.masked_fill_(~torch.tensor(allowed if any(allowed) else usual, device=device), -math.inf)
                elif field == 'la' and support in FREE and drawn is not None and places is not None and available[support]:
                    # Only a layer in which the drawing shows scenery where this class may lie. When it
                    # shows none in any layer, the choice is left alone and the assembler drops the prop.
                    shown = torch.stack([(places[support] & (plane >= PAINTED)).any() for plane in drawn])
                    if bool(shown.any()):
                        layer = torch.arange(len(logits), device=device) // 8
                        logits.masked_fill_(~shown[layer.clamp(max=len(shown) - 1)], -math.inf)
                elif field == 'rot':
                    if support in FREE:
                        logits[:ROTATIONS] = -math.inf
                    elif support in (3, 4, 5):
                        logits[ROTATIONS:] = -math.inf
                elif field == 'tint':
                    logits[len(tints):] = -math.inf
                elif field == 'collider' and vocab is not None and not vocab.colliders[asset]:
                    logits[1:] = -math.inf
            if field == 'asset':
                if slots >= MAX_PALETTE:
                    logits[:palette_end] = -math.inf
                for seen in used:
                    logits[seen] = -math.inf
                if slots < pictures and bool(torch.isfinite(logits[:palette_end]).any()):
                    logits[palette_end] = -math.inf
            if limits and field in limits:
                low, high = limits[field]
                logits[:low] = -math.inf
                logits[high + 1:] = -math.inf
            if frame and field in ('xc', 'yc'):
                last = ORIGIN + max(0, math.ceil(frame[0 if field == 'xc' else 1] / COARSE) - 1)
                low, high = (ORIGIN, last) if stage == 'spawns' else (0, min(CELLS - 1, last + ORIGIN))
                logits[:low] = -math.inf
                logits[high + 1:] = -math.inf
            if room is not None and own is None and field in SPAWN_FIELDS[1:]:
                # Column by column and row by row: a cell is allowed when a place lies in it.
                column = (place['xc'] - ORIGIN) * fine + place['xf'] if field in ('yc', 'yf') else None
                if field == 'xc':
                    line, first = room.any(0), None
                elif field == 'xf':
                    line, first = room.any(0), (place['xc'] - ORIGIN) * fine
                elif field == 'yc':
                    line, first = room[:, column], None
                else:
                    line, first = room[:, column], (place['yc'] - ORIGIN) * fine
                allowed = torch.zeros_like(logits, dtype=torch.bool)
                if first is None:
                    cells = F.pad(line, (0, -len(line) % fine)).view(-1, fine).any(1)[:CELLS - ORIGIN]
                    allowed[ORIGIN:ORIGIN + len(cells)] = cells
                    if pace is not None and stage == 'props':
                        ahead = allowed & torch.tensor([written < n for n in pace], device=device)
                        allowed = ahead if bool(ahead.any()) else allowed
                else:
                    part = line[first:first + fine]
                    allowed[:len(part)] = part
                logits = logits.masked_fill(~allowed, -math.inf)
            if own is not None:
                value = own - self.offset[field]
            elif forced and field in forced and (not modern or torch.isfinite(logits[int(forced[field])])):
                value = int(forced[field])
            else:
                probabilities = logits.softmax(0)
                order = probabilities.argsort(descending=True)
                keep = probabilities[order].cumsum(0) - probabilities[order] < top_p
                probabilities = torch.zeros_like(probabilities).scatter(0, order[keep], probabilities[order][keep])
                value = int(torch.multinomial(probabilities / probabilities.sum(), 1, generator=generator))
            if field == 'spawn' and own is None:
                # The kinds come in a fixed order. When the network passes over one the map must
                # have, that one is written now. (Forbidding the others instead made it repeat the
                # kind it was at, up to forty starts of one team.)
                # The same holds for the spawn points of the layout map that are not written yet.
                owed = [i for i, kind in enumerate(SPAWN_ORDER) if (kind in always and not placed[kind])
                        or (layout is not None and kind not in never and placed[kind] < min(
                            len(layout[kind]), SPAWN_LIMITS[kind] if most is None else min(SPAWN_LIMITS[kind], most[kind])))]
                if owed and (value == SPAWNS_END or SPAWN_ORDER.index(value) > owed[0]):
                    value = SPAWN_ORDER[owed[0]]
            tokens.append(self.offset[field] + value)
            # The place of the row that is being written, and where it may be.
            if field in ('xc', 'xf', 'yc'):
                place[field] = value
            elif field == 'yf':
                if stage == 'spawns' and large is not None and sum(placed) == 1 and room is not None:
                    r, c = (place['yc'] - ORIGIN) * fine + value, (place['xc'] - ORIGIN) * fine + place['xf']
                    # A spawn point of an existing map can lie outside its frame.
                    if 0 <= r < len(regions) and 0 <= c < regions.shape[1] and int(regions[r, c]):
                        region = regions == regions[r, c]
                room = None
            elif modern and field == 'slot' and value != props_end:
                asset = palette[value]
            elif modern and field == 'support':
                support = value
            elif modern and field == 'la' and places is not None:
                room = places[support] if available[support] else None
                if room is not None and support in FREE and drawn is not None:
                    painted = room & (drawn[value // 8] >= PAINTED)
                    if bool(painted.any()):
                        room = painted
            elif field == 'support' and surfaces is not None:
                room = surfaces[value] if value < 2 and bool(surfaces[value].any()) else None
            if field == 'count':
                # The map names the step of its amount of scenery: the next step is the most it may mean.
                promised = COUNT_STEPS[min(value + 1, len(COUNT_STEPS) - 1)]
            if stage == 'globals' and not plan:
                stage = 'spawns' if 'spawn' in self.sizes else 'palette'
                if stage == 'palette' and not props:
                    break
            elif stage == 'spawns' and field == 'spawn':
                if value == SPAWNS_END:
                    stage = 'palette'
                    if not props:
                        break
                else:
                    placed[value] += 1
                    plan = list(SPAWN_FIELDS[1:])
                    room = standing[value] if standing is not None and bool(standing[value].any()) else None
                    # One air space first: a spot of the layout map across a wall must not take a
                    # flag out of the region of the first one. The layout's spots then choose
                    # within what is left: this spawn point's own, else any of its kind.
                    within = large if sum(placed) == 1 else region
                    if room is not None and within is not None and bool((room & within).any()):
                        room = room & within
                    if room is not None and layout is not None and len(layout[value]):
                        spots, index = layout[value], placed[value] - 1
                        for spot in ((spots[index],) if index < len(spots) else ()) + (spots.any(0),):
                            if bool((room & spot).any()):
                                room = room & spot
                                break
            elif stage == 'palette':
                if value == palette_end:
                    stage = 'tints' if modern else 'props'
                    plan = [] if modern else list(fields)
                else:
                    slots += 1
                    palette.append(value)
                    used.add(value)
            elif stage == 'tints':
                if value == COLOURS:
                    stage = 'props'
                    plan = list(fields)
                else:
                    tints.append(value)
            elif stage == 'props' and not plan:
                plan = list(fields)
                written += 1
                if progress and written % 16 == 0:
                    progress(written, max(promised, written))
            if stage == 'props' and field == 'slot' and value == props_end:
                break
        return tokens


def same_values(vocab, old):
    """Which token of the vocabulary `old` means the same as each one of `vocab`: by name, a colour by
    its value. Returns field -> for every value the old value or -1, for the fields whose values are
    not simply the same ones, and the share of the named tokens of `vocab` that were found."""
    def palette(colours):
        """The first row of every colour, and the rows that only fill a short palette up."""
        first, filler = {}, set()
        for i, c in enumerate(colours.tolist()):
            if tuple(c) in first:
                filler.add(i)
            else:
                first[tuple(c)] = i
        return first, filler

    old_first, old_filler = palette(old.colours)
    _, new_filler = palette(vocab.colours)
    # Per field: for every value of the new vocabulary the value that meant the same, or -1.
    same = dict(
        texture=[old.texture_index.get(name, -1) for name in vocab.textures]
        + [-1] * (TEXTURES - len(vocab.textures)) + [TEXTURES],
        # After the pictures come the collider and the end of the palette.
        asset=[old.asset_index.get(name, -1) for name in vocab.assets] + [len(old.assets), len(old.assets) + 1],
        # A filler row is no colour. It keeps the earlier filler row of its own number, which the
        # network learned never to write, and not the weights of the white it repeats.
        colour=[(v if v in old_filler else -1) if v in new_filler else old_first.get(tuple(c), -1)
                for v, c in enumerate(vocab.colours.tolist())])
    # How much of the new vocabulary the earlier network knew, counting names only.
    names = (same['texture'][:len(vocab.textures)] + same['asset'][:len(vocab.assets)]
             + [u for v, u in enumerate(same['colour']) if v not in new_filler])
    named, found = len(names), sum(1 for u in names if u >= 0)
    if vocab.version >= 5:
        same['colour'].append(COLOURS if old.version >= 5 else -1)
        if old.version == 4:
            # Positive vertical scales and absolute rotations. A turn relative to the surface
            # has no counterpart in the old vocabulary. The old value is the rotation the file
            # stores, and the turn of an upright picture against the world is its negative.
            same.update(support=[0, 1, 2] + [-1] * 5, sy=list(range(SCALES)),
                        rot=[-1] * ROTATIONS + [-j % ROTATIONS for j in range(ROTATIONS)], tint=[], collider=[])
    return same, found / max(1, named)


def known_tokens(vocab, earlier):
    """bool per token of `vocab`: whether the network file `earlier` knows what it means."""
    known = torch.ones(vocab.size, dtype=torch.bool)
    for field, values in same_values(vocab, Vocabulary.from_json(earlier.get('vocabulary') or {}))[0].items():
        for value, old in enumerate(values):
            known[vocab.offset[field] + value] = old >= 0
    return known


def train_on(net, vocab, earlier):
    """Put the weights of a trained objects network into `net`, so that it trains on instead of
    starting again. `earlier` is the content of its file.

    The library may have changed since: other pictures, textures and colours, in another order.
    What a token means is therefore matched (`same_values`), and a token the earlier network did not
    know keeps its fresh weights. Returns the share of the named tokens of `vocab` that were found."""
    old = Vocabulary.from_json(earlier.get('vocabulary') or {})
    for key in ('latent', 'd', 'layers', 'heads', 'memory_layers'):
        if earlier['config'].get(key) != net.config[key]:
            raise ValueError('it has another size')
    same, found = same_values(vocab, old)
    # Everything is put together on the processor and loaded at the end. The network itself may
    # already be on the graphics card, and rows cannot be copied from one device to the other.
    state = {name: value.detach().cpu() for name, value in earlier['model'].items()}
    fresh = {name: value.detach().cpu().clone() for name, value in net.state_dict().items()}
    token = fresh['token.weight']
    token[:SPECIALS] = state['token.weight'][:SPECIALS].to(token.dtype)
    result = {}
    for field, size in vocab.sizes.items():
        weight, bias = 'heads_out.%s.weight' % field, 'heads_out.%s.bias' % field
        if field in same:
            new_rows = torch.tensor([v for v, u in enumerate(same[field]) if u >= 0], dtype=torch.long)
            old_rows = torch.tensor([u for u in same[field] if u >= 0], dtype=torch.long)
            result[weight], result[bias] = fresh[weight], fresh[bias]
        elif state[weight].shape[0] != size:
            raise ValueError('it was trained with another list of fields')
        else:
            new_rows = old_rows = torch.arange(size)
            result[weight], result[bias] = state[weight].clone(), state[bias].clone()
        if field in same and len(new_rows):
            result[weight][new_rows] = state[weight][old_rows].to(result[weight].dtype)
            result[bias][new_rows] = state[bias][old_rows].to(result[bias].dtype)
        if len(new_rows):
            token[vocab.offset[field] + new_rows] = state['token.weight'][old.offset[field] + old_rows].to(token.dtype)
    result['token.weight'] = token
    following = fresh['next_field.weight']
    following[0] = state['next_field.weight'][0]
    for i, field in enumerate(vocab.fields, 1):
        if field in old.fields:
            following[i] = state['next_field.weight'][old.fields.index(field) + 1]
    result['next_field.weight'] = following
    for name, value in state.items():
        if name not in result:
            if name not in fresh or fresh[name].shape != value.shape:
                raise ValueError('it has another shape')
            result[name] = value
    net.load_state_dict(result)
    return found
