"""The Map AI at work: draws new maps with the three trained networks.

Started by the server (src/server/mapAi.ts) and kept alive between requests. One JSON object per
line on standard input, one per line on standard output:

  {"cmd":"generate","id":"...","out":DIR,"mode":"ctf","seed":1,"count":1,"taste":3,"size":"auto",
   "symmetric":"auto","guidance":3,"steps":48,"scenery":"auto","like":{"planes":FILE,...,"strength":0.5},
   "layout":[{"planes":FILE,...,"name":"ctf_Ash","coarse":4},null]}
  -> {"id":"...","progress":[done,total],"stage":"..."} ... {"id":"...","maps":[{...}]}
  {"cmd":"decorate","id":"...","mode":"ctf","seed":1,"amount":"normal","room":500,"map":{"planes":FILE,...,"globals":{...}}}
  -> {"id":"...","progress":[done,total],"stage":"..."} ... {"id":"...","decoration":{"props":[...],"colliders":[...],"kits":[...]}}
  {"cmd":"redraw","id":"...","out":DIR,"mode":"ctf","seed":1,"count":3,"keep":0,"wanted":20,"part":[[x,y],...],"map":{"planes":FILE,...}}
  -> {"id":"...","progress":[done,total],"stage":"..."} ... {"id":"...","maps":[{...}]}
  {"cmd":"quit"}

For each map of `generate` it writes DIR/<id>-<n>.planes (uint8: the nine planes of src/shared/mapgen/raster.ts,
three of scenery coverage and the twelve of the texture field, see datasetPlanes.ts) and returns
the frame, the spawn points read from the marker maps and the objects written by the transformer.
Turning planes into polygons and texture coordinates is the server's job.

From a terminal: python -B scripts/ai/mapgen/worker.py MODELS_DIR --once '{"mode":"ctf","seed":1}' --out DIR [--sheet PNG]
(--once @FILE reads the request from a file)
"""
import json
import math
import os
import sys
import time

import numpy as np
import torch
import torch.nn.functional as F

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from gpu_budget import configure, mixed_precision, resolve_device, training_lock  # noqa: E402
from exits import broken_card, leave  # noqa: E402
from palette import palette_of, repaint  # noqa: E402
from data import MARKER_OF_TEAM, MARKERS, MODES, PLANES, SLICES, TASTES, TEAM_OF_MARKER, defeaturise, featurise, splat_markers  # noqa: E402
from autoencoder import AutoEncoder, decode_map, encode_map  # noqa: E402
from flow import SIDES, MapNet, canvas_side, place, sample, style_of  # noqa: E402
from latents import signature, stretch  # noqa: E402
from objects import (CELLS, COARSE, COLOURS, COUNT_STEPS, FREE, GLOBAL_FIELDS, MAX_PALETTE, MAX_TOKENS, ORIGIN, PAINTED,  # noqa: E402
                     PROP_FIELDS, SPAWN_FIELDS, SPAWN_LIMITS, SPAWNS_END, TEXTURES, TINTS, ObjectsNet, Vocabulary, count_bin, detokenise, tokenise)

MARGIN = 2           # empty latent cells around a map, as in the exporter
MAX_CELLS = 65536    # the largest canvas a new map is drawn on
# The largest canvas of a library map: a raster of 4.2 million pixels is 65 625 cells, and its
# sides are rounded up to the ladder of canvas sides (193 x 340 cells sit on 256 x 384).
EXAMPLE_CELLS = 98304
# Mean difference of two terrain pictures (0..1) below which a drawing counts as a copy of a library
# map. Remixes of one map in the library differ by about 0.02, unrelated maps by 0.15 and more.
NEAR_COPY = .035
# A marker blob counts as a spawn point from this strength. Real blobs decode at 0.85 and more,
# their faint twins in other planes at 0.3 to 0.5.
PEAK = .55
# A blob next to a stronger one of another kind is its twin when it is this much weaker. Two blobs
# of similar strength at one place are both real: a flag often stands on a start point.
TWIN = .75
REDRAWS = 2
# A drawing that keeps the layout of a library map (request field `layout`, one entry per variant)
# is held to it for this share of the way from noise to map; the last stretch is the network's own,
# so that shapes which do not quite meet at the scale of the layout still close (flow.sample).
LAYOUT_UNTIL = .8
# The spread of the noise that a drawing with a layout map starts from (flow.sample); request field
# `noise` tries another. From noise of full spread the map network draws ground in far more pieces
# than mappers make, and below 0.7 platforms begin to go missing. A drawing without a layout map
# keeps the full spread, because nothing but the noise gives it an inside. The numbers stand under
# "Layout maps" in scripts/ai/README.md.
LAYOUT_NOISE = .7
# A drawing with less ground than this share of its frame is no map: it is drawn again.
BARE = .01
TEMPERATURE, GLOBAL_TEMPERATURE = .95, .85
# How the polygon types of a drawing are settled (see tidy). A pixel is sure of its type from SURE
# on; a type that is sure on less than RARELY of its pixels is not in the map; a pixel below KEPT
# takes the type of the ground around it, over NEIGHBOURHOOD pixels of four units; the visual
# polygons are settled over DECOR_NEIGHBOURHOOD pixels.
SURE, RARELY, KEPT, NEIGHBOURHOOD, DECOR_NEIGHBOURHOOD = .98, .15, .9, 9, 5
SCENERY_COUNTS = dict(none=(0, 0), light=(1, 4), medium=(4, 7), rich=(7, len(COUNT_STEPS) - 1))
# Where a spawn point may be written (see standing_room), in pixels of four units. Measured on 700
# library maps: 95 % of spawn points have 20 units of free air above them and more. Starts stand 8
# to 50 units above their floor (5th to 80th percentile, median 24), flags 6 to 34 (5th to 90th,
# median 16), kits and guns 6 to 37 (5th to 80th, median 19). Under 2 % are inside ground or have
# nothing below them. The bands are those ranges in whole pixels: the first ground below a start
# lies 3 to 12 pixels down, below a flag or a kit 2 to 8.
HEADROOM = 5
START_BAND, FLAG_BAND, KIT_BAND = (3, 12), (2, 8), (2, 8)
# Ground nobody should start on: deadly, bloody deadly, hurting, lava, explosive (type + 1).
HARMFUL = (6, 7, 8, 10, 20)
FLAGS = tuple(i for i, name in enumerate(MARKERS) if name.startswith('flag'))
# How far from a floor or ceiling a prop may be written to touch it (see surfaces_of), in pixels of
# four units. Of 29 000 standing props in 500 library maps, 95 % touch within 16 units of the
# surface (hanging props: 87 % of 7 500).
TOUCH = 4
# SOLDIER_COLLIDABLE_TYPES in src/shared/soldatConstants.ts, less walls conditional on
# team (11, 13, 15, 17) or carrying a flag (21, 22). Polygon types, before adding one.
REGION_GROUND = (0, 2, 4, 5, 6, 7, 8, 9, 18, 19, 20)
# Modes whose spawn points all lie in one air space, so that no flag is walled into a pocket of
# its own: those where 95 % of the spawn points of library maps and more lie in the region of their
# map's first flag or start. The share of every mode stands in scripts/ai/README.md.
ONE_REGION = ('rscs', 'htf', 'symmetric', 'ctf', 'trenchwars')
# What every map of a mode has and what none has, read off the library when the map network is
# trained (`markers` in its file): a kind of spawn point that at least ALWAYS of the mode's maps
# have is written, one that at most NEVER of them have is not. Modes with fewer maps than ENOUGH
# say too little. In the library this means: both flags and both teams in Capture the Flag,
# Infiltration, Climb, Trenchwars and RSCS, the yellow flag in Hold the Flag, starts for everyone
# and no team flags in Deathmatch. `markerMost` in the same file is the 95th percentile of how many
# spawn points of a kind a map of the mode has: no more are written.
ALWAYS, NEVER, ENOUGH = .97, .03, 50


# How much scenery "little", "normal" and "much" are on a map that is decorated: pieces for 1 000 units of floor. The
# quartiles of the maps rated four stars and more that have scenery (2026-12-25: 150 of Capture the Flag, 102 of
# Trenchwars, 99 of RSCS, 67 of Climb, 29 of Deathmatch, 14 of Hold the Flag). The other modes have too few such maps
# and take the numbers of Capture the Flag.
DENSITY = dict(ctf=(13, 19, 29), symmetric=(14, 17, 24), climb=(2.5, 7, 13), trenchwars=(28, 33, 39), rscs=(26, 37, 45), htf=(15, 21, 24))
AMOUNTS = ('little', 'normal', 'much')
# The least number of different pictures for every step of COUNT_STEPS: three in four of 981 maps rated four stars and more
# have so many. Left alone the network was seen to fill a map with 426 columns of one kind.
PICTURES = (0, 1, 2, 4, 5, 5, 9, 12, 19, 25, 29, 39)
# How far from the scenery of a map its new scenery stays, in pixels of four units.
BESIDE = 8
# Kits of a kind the map has none of are written when at least so many of the mode's maps have that kind, and then so many
# at least, one on every quarter of the floors: three in four maps of Capture the Flag rated four stars and more have
# four of both. The network itself closes the list after the starts of a map without kits.
KITS, KITS_SHARE, KITS_LEAST = (MARKERS.index('grenades'), MARKERS.index('medikit')), .5, 4
# Where a part of a map is drawn anew: how deep inside its outline, in world units, the drawing is free. From there to the
# outline the map takes over: two latent cells.
FREE_FROM = 64
# The spread of the noise a part is drawn from. The map around it says what belongs there, so it can be calmer than for a whole
# map without a layout: fewer loose pieces, fewer polygons and smoother colours ("Drawing a part again" in scripts/ai/README.md).
PART_NOISE = .8
# The colours of a part drawn anew are brought to those of the map up to this far around it, in world units.
AROUND_PART = 160


def say(message):
    sys.stdout.write(json.dumps(message) + '\n')
    sys.stdout.flush()


class Models:
    def __init__(self, folder, device):
        self.folder, self.device = folder, device
        self.amp = mixed_precision(device)
        self.loaded = False

    def load(self):
        if self.loaded:
            return
        ae, flow, objects = (os.path.join(self.folder, name) for name in ('autoencoder.pt', 'flow.pt', 'objects.pt'))
        saved = torch.load(ae, map_location='cpu', weights_only=True)
        self.autoencoder = AutoEncoder(**saved['config'])
        self.autoencoder.load_state_dict(saved['model'])
        self.autoencoder.eval().requires_grad_(False).to(self.device)
        saved = torch.load(flow, map_location='cpu', weights_only=True)
        self.flow = MapNet(**saved['config'])
        self.flow.load_state_dict(saved['model'])
        self.flow.eval().requires_grad_(False).to(self.device)
        self.weights, self.lessons = 'flow.pt', {}
        about = os.path.join(self.folder, 'model.json')
        if os.path.exists(about):
            with open(about, encoding='utf-8') as f:
                self.lessons = json.load(f).get('lessons', {})
        self.mean = saved['mean'].to(self.device).view(1, -1, 1, 1)
        self.std = saved['std'].to(self.device).view(1, -1, 1, 1)
        self.empty = saved['empty']
        self.sizes = saved['sizes']
        self.styles = saved['styles'].to(self.device).float() if 'styles' in saved else None
        # The colours of each of those maps: mean and covariance (see repaint).
        self.palettes = saved['palettes'].to(self.device).float() if 'palettes' in saved else None
        self.fullness = None
        if self.styles is not None:
            # How far the style of each map is from that of empty sky. Small: hardly anything in it.
            sky = (saved['empty'].to(self.device).float() - self.mean.flatten()) / self.std.flatten()
            self.fullness = (self.styles[:, :len(sky)] - sky).norm(dim=1)
        self.markers = saved.get('markers')
        self.most = saved.get('markerMost')
        self.signatures = saved['signatures'].to(self.device).float() / 255 if 'signatures' in saved else None
        self.aspects = saved['aspects'].to(self.device) if 'aspects' in saved else None
        self.objects = None
        if os.path.exists(objects):
            saved = torch.load(objects, map_location='cpu', weights_only=True)
            config = dict(saved['config'])
            sizes = config.pop('sizes')
            self.vocabulary = Vocabulary.from_json(saved['vocabulary'])
            self.objects = ObjectsNet(sizes, **config)
            self.objects.load_state_dict(saved['model'])
            self.objects.eval().requires_grad_(False).to(self.device)
        self.loaded = True

    def map_network(self, mode):
        """The map network for a game mode: after its extra lessons in that mode (train_flow.py --focus) when it had some, or else
        after the lesson from corrected drawings (--pairs), which is one for all modes."""
        lesson = next((of for of in (mode, 'corrections') if of in self.lessons), None)
        weights = 'flow-%s.pt' % lesson if lesson else 'flow.pt'
        if weights != self.weights:
            self.flow.load_state_dict(torch.load(os.path.join(self.folder, weights), map_location='cpu', weights_only=True)['model'])
            self.weights = weights
        return self.flow


def choose(models, mode, size, taste, symmetric, rng):
    """Cells (height, width) of a new map, margins included, its style [32] and the place of the
    library map that gave the style (both None for a model without styles).

    Both come from library maps of the mode, each from another one: the size of one map, the
    palette and density of another. The emptiest tenth of the candidates gives no style: a map
    with hardly anything in it is a poor model, and its style draws a nearly empty map."""
    rows = models.sizes.get(mode) or [row for rows in models.sizes.values() for row in rows]
    liked = [row for row in rows if row[2] >= taste] if taste else rows
    wanted = [row for row in (liked if len(liked) >= 12 else rows)
              if symmetric == 0 or row[3] == symmetric] or rows
    style = donor = None
    if models.styles is not None and len(wanted[0]) > 4:
        donors = wanted
        if len(donors) >= 20:
            full = models.fullness[[row[4] for row in donors]]
            donors = [row for row, keep in zip(donors, (full >= full.quantile(.1)).tolist()) if keep] or donors
        donor = donors[int(rng.integers(len(donors)))][4]
        style = models.styles[donor]
    if isinstance(size, (list, tuple)) and len(size) == 2:
        # World units of the playable area.
        width, height = (max(256., min(16000., float(v))) for v in size)
        h, w = math.ceil(height / 32) + 2 * MARGIN + 1, math.ceil(width / 32) + 2 * MARGIN + 1
    else:
        wanted = sorted(wanted, key=lambda row: row[0] * row[1])
        third = max(1, len(wanted) // 3)
        part = dict(small=wanted[:third], medium=wanted[third:2 * third] or wanted, large=wanted[2 * third:] or wanted)
        h, w = part.get(size, wanted)[int(rng.integers(len(part.get(size, wanted))))][:2]
    while canvas_side(min(h, SIDES[-1])) * canvas_side(min(w, SIDES[-1])) > MAX_CELLS or max(h, w) > SIDES[-1]:
        h, w = max(8, int(h * .9)), max(8, int(w * .9))
    return int(h), int(w), style, donor


def tidy(x):
    """Settle what kind of polygon every pixel of a drawing is. x: decoder output
    [FEATURES, H, W], changed in place.

    Read pixel by pixel, a drawing is a patchwork: one floor in a dozen polygon types, a few pixels
    of lava or of a team door wherever two types were about as likely. A library map has two or
    three types in pieces that mean something, and every stray patch costs polygons and would hurt
    or stop players for no reason. The decoder tells the two apart itself: it is sure of 98 % of
    the ground of a library map and of far less of a drawing. So where ground is and where air is
    stays exactly as drawn, and so does the type of every pixel the decoder is sure of. A type it is
    hardly ever sure of is not in the map at all, and an unsure pixel takes the type that the ground
    around it speaks for. On held-out library maps that went through the autoencoder this changes
    0.1 to 1 % of the ground, on drawings 1 to 5 %, and it leaves a drawing with about as many
    types and pieces as library maps have. The three kinds of visual polygons lose their specks
    the same way."""
    kinds = x[SLICES['kind']].float()
    ground = kinds.argmax(0) > 0
    likely = kinds[1:].softmax(0)
    best = likely.max(0)
    counts = torch.bincount(best.indices[ground], minlength=likely.shape[0])
    sure = torch.bincount(best.indices[ground & (best.values >= SURE)], minlength=likely.shape[0])
    present = (counts > 0) & (sure >= RARELY * counts)
    if not present.any():
        present[counts.argmax()] = True
    likely = likely * present.view(-1, 1, 1)
    likely = likely / likely.sum(0, keepdim=True).clamp(min=1e-9)
    best = likely.max(0)
    pad = NEIGHBOURHOOD // 2
    around = F.avg_pool2d(likely * ground[None], NEIGHBOURHOOD, 1, pad) + 1e-6 * likely
    chosen = torch.where(best.values >= KEPT, best.indices, around.argmax(0)) + 1
    # Written back as likelihoods that leave no doubt: air stays air, ground gets its type.
    settled = torch.full_like(kinds, -20.)
    settled[0] = torch.where(ground, -20., 20.)
    settled.scatter_(0, chosen[None], torch.where(ground, 20., -20.)[None])
    x[SLICES['kind']] = settled.to(x.dtype)
    decor = x[SLICES['decor']].float().sigmoid()
    pad = DECOR_NEIGHBOURHOOD // 2
    x[SLICES['decor']] = torch.where(F.avg_pool2d(decor, DECOR_NEIGHBOURHOOD, 1, pad) > .5, 20., -20.).to(x.dtype)
    return x


def decide(planes):
    """Settle where the ground of a drawing ends. planes: uint8 [9, H, W] of `defeaturise`, changed
    in place.

    Parts of a drawing can be neither ground nor air: a cover near one half over many pixels, in the
    eight pixel pattern of the latents. The line between more and less than half is a comb there,
    with holes and specks beside it. So the cover of such a patch is smoothed before it is asked
    where the ground ends. A pixel belongs to a patch when it and its eight neighbours differ by less
    than half, and so do most pixels around it. Next to a real edge, and in the thinnest line that
    counts as ground, they differ by more, so those stay as drawn. It happens here and not in the
    assembler, because starts and scenery are placed on this ground."""
    kind, cover = planes[0], planes[2]
    if min(cover.shape) < 5:
        return
    c = cover.float()[None, None]
    high, low = F.max_pool2d(c, 3, 1), -F.max_pool2d(-c, 3, 1)
    calm = F.pad(((high - low < 128) & (high > 25) & (low < 230)).float(), (1, 1, 1, 1))
    patch = F.pad(F.avg_pool2d(calm, 5, 1, divisor_override=1) >= 15, (2, 2, 2, 2)) & (calm > 0)

    def blur(values):
        return F.avg_pool2d(F.avg_pool2d(values, 7, 1, 3), 7, 1, 3)
    smooth = (blur(c * patch) / blur(patch.float()).clamp(min=1e-6)).add(.5).floor()[0, 0]
    patch = patch[0, 0]
    cover[patch] = smooth[patch].to(torch.uint8)
    kind[patch & (cover < 128)] = 0
    wanted = patch & (cover >= 128) & (kind == 0)
    # New ground looks like the ground it grows from, pixel by pixel. Where there is none beside it,
    # it stays air.
    copied = [p for p in range(planes.shape[0]) if p != 2]
    while True:
        grown = False
        for axis, step in ((1, 1), (1, -1), (0, 1), (0, -1)):
            beside = torch.roll(kind, step, axis)
            beside.select(axis, 0 if step > 0 else -1).zero_()
            new = wanted & (beside > 0)
            if new.any():
                for p in copied:
                    planes[p][new] = torch.roll(planes[p], step, axis)[new]
                wanted &= ~new
                grown = True
        if not grown:
            return


def standing_room(kind):
    """Where a spawn point of each kind may be written: bool [len(MARKERS), H, W] for the polygon
    kinds [H, W] of a drawing.

    The objects network knows what a map of a mode has and roughly where, to the position cell of
    64 units; after an hour of training the last units are a guess, and a third of its starts
    landed in rock. So the place is still its choice, but only among places where library maps have
    their spawn points: free air with room above, a floor as close below as library maps have it,
    and not a floor that kills. The floor is the first polygon below that stops the soldier (as in
    the game: a polygon only bullets hit is none, and a team door only for its team), so a
    bullet-only ledge over lava is lava. A drawing with no such place for a kind leaves that kind
    unrestricted."""
    air = kind == 0
    clear = air.clone()
    for d in range(1, HEADROOM + 1):
        clear[d:] &= air[:-d]
    harmful = torch.zeros_like(air)
    for k in HARMFUL:
        harmful |= kind == k
    bands = (START_BAND, FLAG_BAND, KIT_BAND)
    deepest = max(high for _, high in bands)

    def rooms_on(stops, band):
        # The floor is the first polygon on the way down that stops this soldier: one he falls
        # through (bullets only, another team's door) is no floor, and what lies under it decides.
        floor = stops.to(kind.device)[kind.long()]
        low, high = band
        found = torch.zeros_like(air)
        safe, any_floor = torch.zeros_like(air), torch.zeros_like(air)
        for d in range(1, deepest + 1):
            ground, harm = torch.zeros_like(air), torch.zeros_like(air)
            ground[:-d], harm[:-d] = floor[d:], harmful[d:]
            first = ground & ~found
            if low <= d <= high:
                safe |= first & ~harm
                any_floor |= first
            found |= ground
        # A map of nothing but lava still gets its spawn points: on any floor then.
        return clear & safe if bool((clear & safe).any()) else clear & any_floor

    # An Alpha or Bravo start stands on what stops its team; everything else on what stops every
    # soldier who carries no flag.
    teams = dict(alpha=1, bravo=2)
    rooms, planes = {}, []
    for i, name in enumerate(MARKERS):
        band = FLAG_BAND if i in FLAGS else START_BAND if name in ('neutral', 'alpha', 'bravo') else KIT_BAND
        key = (band, teams.get(name))
        if key not in rooms:
            rooms[key] = rooms_on(soldier_floors(teams.get(name)), band)
        planes.append(rooms[key])
    return torch.stack(planes)


def scenery_bytes(scenery):
    """The three scenery planes [3, H, W] (0 to 1) as the bytes the planes file holds. Rounded once
    here: the objects network is offered these bytes over 255, so `objects.PAINTED` and `PAINTED` in
    assemble.ts judge the same number (a strength of 0.0402 is byte 10, under both thresholds)."""
    return (scenery.float() * 255).round().clamp(0, 255).to(torch.uint8)


def collides_soldier(poly_type, team, carrying_flag=False):
    """`doesPolyCollideSoldier` in src/shared/soldatConstants.ts: whether a polygon of that type
    stops a soldier of `team` (1 to 4)."""
    if poly_type in (1, 3, 23, 24, 25, 10, 12, 14, 16):
        return False
    team_walls = {11: 1, 13: 2, 15: 3, 17: 4}
    if poly_type in team_walls:
        return team == team_walls[poly_type]
    if poly_type == 21:
        return carrying_flag
    if poly_type == 22:
        return not carrying_flag
    return True


def soldier_floors(team=None):
    """Bool [256] over polygon kinds (type + 1, 0 is air): what a soldier of `team` who carries no
    flag stands on. `None`: what every team stands on. Kinds past the last polygon type (25) are none."""
    teams = (1, 2, 3, 4) if team is None else (team,)
    return torch.tensor([0 < k <= 26 and all(collides_soldier(k - 1, t) for t in teams) for k in range(256)])


def surfaces_of(kind):
    """Where a prop that stands may touch a floor and where one that hangs may touch a ceiling:
    bool [2, H, W] for the polygon kinds [H, W] of a drawing. A floor is ground with air above it,
    a ceiling air with ground above it; the place may be up to TOUCH pixels off that line."""
    solid = kind > 0
    lines = torch.zeros((2,) + tuple(kind.shape), dtype=torch.bool, device=kind.device)
    lines[0, 1:] = solid[1:] & ~solid[:-1]
    lines[1, 1:] = ~solid[1:] & solid[:-1]
    # A line at the top of row r is within reach of the rows r - TOUCH to r + TOUCH - 1.
    near = F.max_pool2d(F.pad(lines.float()[None], (0, 0, TOUCH - 1, TOUCH)), (2 * TOUCH, 1), 1)[0] > 0
    return near


def near(mask, radius):
    """The pixels within `radius` rows and columns of a set one. mask: bool [..., H, W]."""
    # Row by row, then column by column: the 48-unit band of places_of would cost 625 reads per pixel at once.
    size = 2 * radius + 1
    rows = F.max_pool2d(mask.float().view(1, -1, *mask.shape[-2:]), (1, size), 1, (0, radius))
    return (F.max_pool2d(rows, (size, 1), 1, (radius, 0)) > 0).view(mask.shape)


def places_of(kind, seen=None):
    """Where the eight kinds of visible place can lie, in pixels of four world units. With `seen`, bool [H, W], only
    floors, ceilings and walls that border on that air."""
    ground = kind > 0
    air = F.pad(~ground if seen is None else ~ground & seen, (1, 1, 1, 1))
    above, below = air[:-2, 1:-1], air[2:, 1:-1]
    outline = ground & (above | below | air[1:-1, :-2] | air[1:-1, 2:])
    # Two boxes suppress the steps on a slope. Read the direction of decreasing ground,
    # falling back to the neighbouring air on a thin platform with no gradient.
    smooth = ground.float()[None, None]
    for _ in range(2):
        smooth = F.avg_pool2d(smooth, 9, 1, 4, count_include_pad=False)
    s = F.pad(smooth, (1, 1, 1, 1), mode='replicate')[0, 0]
    dx, dy = s[1:-1, :-2] - s[1:-1, 2:], s[:-2, 1:-1] - s[2:, 1:-1]
    length = torch.hypot(dx, dy)
    ny = torch.where(length > 1e-6, dy / length.clamp_min(1e-6), torch.where(above, -1., below.float()))
    floor, ceiling = outline & (ny < -.7071), outline & (ny > .7071)
    wall = outline & ~(floor | ceiling)

    floor, ceiling, wall = near(torch.stack((floor, ceiling, wall)), TOUCH)
    beside = near(ground, 12)
    return torch.stack((floor, ceiling, ~beside, wall, ceiling, wall, ground, beside & ~ground))


def regions_of(kind):
    """Four-connected centres of clear 3 x 3 windows, extended to nearby spawns.
    Zero means no region. Only terrain that stops every soldier divides the air.
    Join horizontal runs instead of visiting up to four million pixels one by one in Python."""
    ground = np.zeros(256, dtype=bool)
    ground[np.asarray(REGION_GROUND) + 1] = True
    air = ~ground[kind.cpu().numpy()]
    clear = np.zeros_like(air)
    rows = air[:, :-2] & air[:, 1:-1] & air[:, 2:]
    clear[1:-1, 1:-1] = rows[:-2] & rows[1:-1] & rows[2:]
    start = clear.copy()
    start[:, 1:] &= ~clear[:, :-1]
    runs = start.cumsum(dtype=np.int32).reshape(clear.shape)
    parent = np.arange(int(runs.max()) + 1, dtype=np.int32)
    runs[~clear] = 0
    # At the first pixel of each overlap one of the two runs starts.
    join = (start[1:] | start[:-1]) & clear[1:] & clear[:-1]
    a, b = runs[:-1][join], runs[1:][join]
    while len(a):
        np.minimum.at(parent, np.maximum(a, b), np.minimum(a, b))
        while not np.array_equal(parent, parent[parent]):
            parent = parent[parent]
        a, b = parent[a], parent[b]
        different = a != b
        a, b = a[different], b[different]
    labels = parent[runs]
    # A spawn just above a floor may have no clear window of its own. Look only at
    # original centres so that extending the labels cannot join two rooms. Break
    # equal distances in row order, then column order.
    h, w = labels.shape
    centres = np.pad(labels, 3)
    offsets = sorted((x*x + y*y, y, x) for y in range(-3, 4) for x in range(-3, 4) if 0 < x*x + y*y <= 9)
    for _, y, x in offsets:
        np.copyto(labels, centres[3+y:3+y+h, 3+x:3+x+w], where=labels == 0)
    return torch.from_numpy(labels).to(kind.device)


def plan_of(item, rows, columns, reach, device=None):
    """Where a layout map has its spawn points, for those of the drawing that follows it: for every
    kind a bool [n, rows, columns] in pixels of four units, one plane for each of the n spawn
    points of the kind, true within `reach` pixels of it. The drawing has the pixel grid of its
    layout map, whatever the place of either in the world.

    A drawing that keeps the broad layout of a rated map keeps its plan with it: which side is
    whose, where the flags stand and where the kits lie. Left to itself the objects network mixes
    the teams. In the first drawings of the second model half the Capture the Flag maps had a
    start nearer the other team than its own and one in four had both flags with their teams; of 208
    Capture the Flag maps rated four stars and more none has such a start and 99 % have both
    flags at home (measure-spawns.ts, 2026-12-21). The marker planes of the
    map network cannot say it either: the autoencoder shows a real spawn point in its plane in
    99 % of the cases, but in more than half of them the plane of the other team shows too, and
    the spawn points read off drawings were mixed in every one. It also writes fewer starts
    than mappers place: one for a team in most of its Capture the Flag drawings, where 96 % of
    the rated maps have two and more and half have three (a third of all the Capture the Flag
    maps it learned from have one). So the layout map gives the least number of each kind and
    the place of each within the reach of the layout. The objects network writes the list, may
    add to it, and chooses where exactly each one stands, among the places where the drawing has
    room for a spawn point of the kind."""
    ys = torch.arange(rows, device=device)[:, None] + .5
    xs = torch.arange(columns, device=device)[None] + .5
    spots = [[] for _ in MARKERS]
    for team, x, y in item.get('spawns') or []:
        plane = MARKER_OF_TEAM.get(int(team))
        if plane is not None:
            spots[plane].append((xs - (x - item['left']) / 4) ** 2 + (ys - (y - item['top']) / 4) ** 2 <= reach * reach)
    return [torch.stack(s) if s else torch.zeros((0, rows, columns), dtype=torch.bool, device=device) for s in spots]


def habits(models, mode):
    """The kinds of spawn point every map of the mode has, those none has (see ALWAYS), and how
    many of each kind a map of the mode has at most (None when the model does not say)."""
    shares = (getattr(models, 'markers', None) or {}).get(mode)
    if not shares or len(models.sizes.get(mode, ())) < ENOUGH:
        return (), (), None
    most = (getattr(models, 'most', None) or {}).get(mode)
    return (tuple(i for i, share in enumerate(shares) if share >= ALWAYS),
            tuple(i for i, share in enumerate(shares) if share <= NEVER), most)


def peaks(markers, left, top):
    """Spawn points from marker maps [10, H, W] in 0..1: every clear blob, as [team, x, y].

    The decoder is less sure about the kind of a marker than about its place, so a strong blob
    often has a faint twin in another plane. The twin is left out. Two blobs of similar strength
    at one place both count."""
    m = markers[None]
    found = ((m == F.max_pool2d(m, 9, 1, 4)) & (m > PEAK))[0]
    planes, ys, xs = torch.nonzero(found, as_tuple=True)
    strength = markers[planes, ys, xs]
    order = strength.argsort(descending=True)
    kept, counts, out = [], [0] * len(MARKERS), []
    for plane, y, x, value in zip(planes[order].tolist(), ys[order].tolist(), xs[order].tolist(), strength[order].tolist()):
        if counts[plane] >= SPAWN_LIMITS[plane]:
            continue
        # A blob drawn at full strength has a flat top of several equal pixels: one point per blob.
        if any((y - ky) ** 2 + (x - kx) ** 2 < 49 for kp, ky, kx, _ in kept if kp == plane):
            continue
        if any((y - ky) ** 2 + (x - kx) ** 2 < 16 and value < TWIN * kv for kp, ky, kx, kv in kept if kp != plane):
            continue
        kept.append((plane, y, x, value))
        counts[plane] += 1
        # The blob's centre of mass is finer than the pixel grid. The window covers the whole
        # blob, so a flat top does not pull the centre towards the pixel that happened to be found.
        y0, y1, x0, x1 = max(0, y - 6), y + 7, max(0, x - 6), x + 7
        patch = markers[plane][y0:y1, x0:x1]
        weight = patch.sum().clamp(min=1e-6)
        cy = (patch.sum(1) * torch.arange(y0, y0 + patch.shape[0], device=patch.device)).sum() / weight
        cx = (patch.sum(0) * torch.arange(x0, x0 + patch.shape[1], device=patch.device)).sum() / weight
        out.append([TEAM_OF_MARKER[plane], round(left + (cx.item() + .5) * 4, 1), round(top + (cy.item() + .5) * 4, 1)])
    return out


def nearest_known(models, cover, aspect):
    """How close the drawn terrain is to the closest training map of a similar shape, mirrored or not: 0..1."""
    if models.signatures is None:
        return 1.
    similar = (models.aspects.log() - math.log(aspect)).abs() < .25
    if not similar.any():
        return 1.
    known = models.signatures[similar]
    own = signature(cover).float() / 255
    return min((known - own).abs().mean((1, 2)).min().item(), (known - own.flip(1)).abs().mean((1, 2)).min().item())


def encode(models, item):
    """The latents [16, h, w] of a map the server rasterised, and its planes."""
    raw = np.fromfile(item['planes'], np.uint8).reshape(len(PLANES), item['height'], item['width'])
    marks = splat_markers(np.asarray(item.get('spawns', []), np.float32).reshape(-1, 3), item['left'], item['top'], 0, 0,
                          item['width'], item['height'])
    x = featurise(torch.from_numpy(np.concatenate((raw, marks))).to(models.device)[None])[0]
    with torch.autocast('cuda', dtype=torch.bfloat16, enabled=models.amp):
        return encode_map(models.autoencoder, x), raw


def remember(models, z, mode, taste):
    """What the objects network reads of a map: the memory of its normalised latents [1, 16, h, w], and the mask of it."""
    h, w = z.shape[2:]
    zn = F.pad(z, (0, w % 2, 0, h % 2))
    mask = torch.zeros(zn.shape[0], zn.shape[2], zn.shape[3], dtype=torch.bool, device=z.device)
    mask[:, :h, :w] = True
    return models.objects.encode_map(zn, mask, torch.tensor([mode], device=z.device), torch.tensor([taste], device=z.device))


def decode(models, latent):
    """The drawing of normalised latents [1, 16, h, w], settled, as `defeaturise` gives it."""
    with torch.autocast('cuda', dtype=torch.bfloat16, enabled=models.amp):
        drawn = decode_map(models.autoencoder, (latent * models.std + models.mean)[0])
    out = defeaturise(tidy(drawn)[None])
    decide(out[0][0])
    return out


def played_air(kind, item):
    """The air the players of a map see, bool [H, W]: not what lies behind the walls around its spawn points or under the
    whole map. And the regions of `regions_of`."""
    regions = regions_of(kind)
    spots = [(int((y - item['top']) // 4), int((x - item['left']) // 4)) for _, x, y in item.get('spawns', [])]
    played = {int(regions[r, c]) for r, c in spots if 0 <= r < len(regions) and 0 <= c < regions.shape[1]} - {0}
    air = torch.isin(regions, torch.tensor(sorted(played), device=kind.device)) if played else regions >= 0
    return air & ((kind > 0).flip(0).cumsum(0).flip(0) > 0), regions


@torch.no_grad()
def generate(models, request, progress=lambda done, total, stage: None):
    """Draw `count` maps. Variant k is exactly the map a request with seed + k would draw alone."""
    models.load()
    device = models.device
    mode_name = request.get('mode', 'ctf')
    mode = MODES.index(mode_name) if mode_name in MODES else MODES.index('other')
    count = max(1, min(8, int(request.get('count', 1))))
    first = int(request.get('seed', 0)) & 0x7fffffff
    taste = max(0, min(3, int(request.get('taste', 3))))
    symmetric = dict(auto=0, no=1, yes=2).get(request.get('symmetric', 'auto'), 0)
    guidance = float(request.get('guidance', 3.))
    steps = max(8, min(200, int(request.get('steps', 48))))
    like = request.get('like')
    always, never, most = habits(models, mode_name)
    example = None

    if like:
        # "More like this": begin part of the way along the path, from the example's own latents.
        example, raw = encode(models, like)
        if (max(example.shape[1:]) > SIDES[-1]
                or canvas_side(example.shape[1]) * canvas_side(example.shape[2]) > EXAMPLE_CELLS):
            raise ValueError('The example map is too large')
        example_palette = palette_of(torch.from_numpy(raw).to(device))
        start_time = max(0., min(.9, 1 - float(like.get('strength', .5))))

    maps = []
    for k in range(count):
        seed = (first + k) & 0x7fffffff
        rng = np.random.default_rng(seed)
        generator = torch.Generator(device=device).manual_seed(seed)
        progress(k + 0 / 3, count, 'drawing_the_layout')
        # The library map whose broad layout this variant keeps, when the server sent one. Where the
        # ground lies at the scale of `coarse` cells comes from it, and so does the size; style,
        # colours and every shape are the drawing's own. A map too large for a canvas is not followed.
        layouts = request.get('layout') or []
        followed, plan = (layouts[k] if k < len(layouts) else None) if example is None else None, None
        if followed:
            plan, followed_raw = encode(models, followed)
            if max(plan.shape[1:]) > SIDES[-1] or canvas_side(plan.shape[1]) * canvas_side(plan.shape[2]) > MAX_CELLS:
                followed = plan = None
        redrawn = 0
        while True:
            start = guide = None
            if example is not None:
                h, w = example.shape[1:]
                canvas = (canvas_side(h), canvas_side(w))
                start = (place([example.cpu()], canvas, models.empty).to(device) - models.mean) / models.std
                style = style_of(((example[None] - models.mean) / models.std)[0])[None] if models.styles is not None else None
                palette = example_palette
            else:
                # Every attempt takes its size and its style from other library maps.
                h, w, style, donor = choose(models, mode_name, request.get('size', 'auto'), taste, symmetric, rng)
                if plan is not None:
                    h, w = plan.shape[1:]
                canvas = (canvas_side(h), canvas_side(w))
                if plan is not None:
                    guide = (place([plan.cpu()], canvas, models.empty).to(device) - models.mean) / models.std
                style = None if style is None else style[None]
                palette = None if donor is None or models.palettes is None else models.palettes[donor]
                if plan is not None and followed.get('style'):
                    # "More like this": the style and the colours are those of the followed map too.
                    style = None if style is None else style_of(((plan[None] - models.mean) / models.std)[0])[None]
                    palette = palette_of(torch.from_numpy(followed_raw).to(device))
            sizes = torch.tensor([[h, w]], device=device)
            top_cell, left_cell = (canvas[0] - h) // 2, (canvas[1] - w) // 2
            left, top = -(w * 32) // 2 // 32 * 32, -(h * 32) // 2 // 32 * 32
            z = sample(models.map_network(mode_name), canvas, sizes, torch.full((1,), mode, device=device),
                       torch.full((1,), taste, device=device), torch.full((1,), symmetric, device=device), steps=steps,
                       guidance=guidance, generator=generator, amp=models.amp, style=style,
                       start=start, start_time=start_time if start is not None else 0.,
                       layout=guide, coarse=max(1, int(followed.get('coarse', 4))) if followed else 4, layout_until=LAYOUT_UNTIL,
                       noise_scale=max(.3, min(1.5, float(request.get('noise', LAYOUT_NOISE if guide is not None else 1.)))))
            z = z[:, :, top_cell:top_cell + h, left_cell:left_cell + w]
            progress(k + 1 / 3, count, 'decoding')
            planes, scenery, markers, texture = decode(models, z)
            distance = nearest_known(models, planes[0, 2].float(), w / h)
            # The network must invent, not recite. A drawing that repeats a library map is drawn again.
            # "More like this" is meant to stay close to its example and a drawing with a layout map
            # to that map, so they are left alone. A drawing with hardly any ground in it is drawn
            # again in any case.
            bare = (planes[0, 0] > 0).float().mean().item() < BARE
            if redrawn >= REDRAWS or not (bare or (distance < NEAR_COPY and not like and plan is None)):
                break
            redrawn += 1
            progress(k + 0 / 3, count, 'drawing_the_layout')
        repaint(planes[0], palette)
        entry = dict(left=left, top=top, width=w * 8, height=h * 8, mode=mode_name, seed=seed, index=k,
                     spawns=peaks(markers[0], left, top), props=[], colliders=[], globals=None,
                     nearest=round(distance, 6), redrawn=redrawn)
        if followed:
            entry['layout'] = str(followed.get('name', ''))
        path = os.path.join(request['out'], '%s-%d.planes' % (request.get('id', 'map'), k))
        painted = scenery_bytes(scenery[0])
        np.concatenate((planes[0].cpu().numpy(), painted.cpu().numpy(), texture[0].cpu().numpy())).tofile(path)
        entry['planes'] = path
        if models.objects is not None:
            progress(k + 2 / 3, count, 'placing_scenery')
            with torch.autocast('cuda', dtype=torch.bfloat16, enabled=models.amp):
                memory, memory_mask = remember(models, z, mode, taste)
                limits = dict(texture=(0, min(TEXTURES, len(models.vocabulary.textures)) - 1))
                amount = SCENERY_COUNTS.get(request.get('scenery', 'auto'))
                # Without scenery the list ends after the spawn points. It is not written as a map
                # that has none: texture, sky and spawn points stay those of the seed.
                furnished = amount != (0, 0)
                if amount and furnished:
                    limits['count'] = amount
                # The sky, the texture and the other things a map has once are chosen a little more
                # carefully than the place of a single prop (GLOBAL_TEMPERATURE). A third of a
                # variant's progress is the scenery, and it moves while it is written.
                modern = models.vocabulary.version >= 5
                kind = planes[0, 0]
                tokens = models.objects.generate(memory, memory_mask, temperature=TEMPERATURE,
                                                 progress=lambda done, total, k=k: progress(
                                                     k + (2 + min(1., done / total)) / 3, count, 'placing_scenery'),
                                                 temperatures={field: GLOBAL_TEMPERATURE for field in GLOBAL_FIELDS + ('spawn',)},
                                                 limits=limits, generator=generator,
                                                 palette_end=models.vocabulary.palette_end, frame=(w * 32, h * 32),
                                                 props=furnished, standing=standing_room(kind), vocab=models.vocabulary,
                                                 surfaces=surfaces_of(kind) if models.vocabulary.version == 4 else None,
                                                 places=places_of(kind) if modern and furnished else None,
                                                 # The very bytes of the file: the assembler judges a free
                                                 # prop on them, and must find what the network was offered.
                                                 scenery=painted.float() / 255 if modern and furnished else None,
                                                 regions=regions_of(kind) if modern and mode_name in ONE_REGION else None,
                                                 # One block of the layout's scale around each of its spawn points.
                                                 layout=plan_of(followed, *kind.shape, 8 * max(1, int(followed.get('coarse', 4))),
                                                                device) if followed and request.get('plan', True) else None,
                                                 always=always, never=never, most=most)
            objects = detokenise(models.vocabulary, tokens, left, top)
            if objects:
                entry['props'], entry['colliders'] = objects.pop('props'), objects.pop('colliders')
                # A network that writes spawn points knows what a map of the mode has and on which
                # side: its list replaces the blobs read from the drawing. `spawns: "drawn"` keeps those.
                # The last position cell may reach past the frame by half a cell.
                written = [[team, min(max(x, left + 2), left + w * 32 - 2), min(max(y, top + 2), top + h * 32 - 2)]
                           for team, x, y in objects.pop('spawns')]
                if written and request.get('spawns', 'written') == 'written':
                    entry['drawnSpawns'], entry['spawns'] = len(entry['spawns']), written
                entry['globals'] = objects
        maps.append(entry)
    progress(count, count, 'done')
    return maps


@torch.no_grad()
def decorate(models, request, progress=lambda done, total, stage: None):
    """Scenery, colliders and kits for a finished map, as lists. The map is only read.

    request['map'] is the map as `encode` reads it, with its `globals` (raster.ts, mapObjects, and where its plain
    mapping starts). The network learned to write scenery where the drawing shows some, and a map without scenery
    shows none: left alone it closes its list at once. So the map's own texture, sky and spawn points are the
    beginning of the list, and the next word is how many pieces a map of its mode and size has (`amount`). From there it writes
    them where a floor, a ceiling or a wall lies within reach (`places_of`). Drawing scenery planes over the terrain with
    the map network first brought little ("Decorating a finished map" in scripts/ai/README.md).

    Nothing is written beside scenery the map has already (BESIDE) or where nobody sees it (behind the walls around its spawn
    points, under the map), and the floor there does not count. `room`: no more pieces than this. Kits: see KITS."""
    models.load()
    voc = models.vocabulary if models.objects is not None else None
    if voc is None or voc.version < 5:
        raise ValueError('This Map AI cannot decorate a map')
    device, item, mode_name = models.device, request['map'], request.get('mode', 'ctf')
    mode = MODES.index(mode_name) if mode_name in MODES else MODES.index('other')
    generator = torch.Generator(device=device).manual_seed(int(request.get('seed', 0)) & 0x7fffffff)
    progress(0, 1, 'placing_scenery')
    latents, raw = encode(models, item)
    if max(latents.shape[1:]) > SIDES[-1]:
        raise ValueError('The map is too large')
    kind = torch.from_numpy(raw[0]).to(device)
    air, regions = played_air(kind, item)
    free = torch.ones_like(air)
    for layer in torch.from_numpy(raw[PLANES.index('back'):PLANES.index('front') + 1].copy()).to(device) >= PAINTED * 255:
        # A layer that fills more than half of the air is a backdrop.
        if 2 * int((layer & air).sum()) <= int(air.sum()):
            free &= ~near(layer, BESIDE)
    # The map's own beginning of the list, up to the end of its spawn points. The amount is chosen below.
    given = tokenise(voc, dict(item, props=[], colliders=[]), stretch(raw)).tolist()[1:]
    given = given[:given.index(voc.token('spawn', SPAWNS_END))]
    given[GLOBAL_FIELDS.index('count')] = None
    density = DENSITY.get(mode_name, DENSITY['ctf'])[AMOUNTS.index(request.get('amount', 'normal'))]
    # Only what stands, hangs or leans: nothing shows where a piece in the open air or in front of the ground would belong.
    places = places_of(kind, air) & free
    places[list(FREE)] = False
    floors = ((kind[1:] > 0) & (kind[:-1] == 0) & (air & free)[:-1]).sum(0).double().cpu()
    # As many as the list holds, with 200 tokens for kits and for the ends of its parts.
    room = min(request.get('room', 500), (MAX_TOKENS - len(given) - MAX_PALETTE - TINTS - 200) // len(PROP_FIELDS))
    wanted = min(float(floors.sum()) * 4 / 1000 * density, room)
    step = count_bin(wanted)
    # The pieces follow the floors from left to right, a tenth of them ahead or behind.
    passed = F.pad(floors, (0, -len(floors) % (COARSE // 4))).view(-1, COARSE // 4).sum(1).cumsum(0) / max(1., float(floors.sum()))
    passed = [0.] * ORIGIN + passed.tolist()
    pace = [min(room, wanted * (share + .1)) for share in passed + [1.] * (CELLS - len(passed))]
    own = (len(given) - len(GLOBAL_FIELDS)) // len(SPAWN_FIELDS)
    has = {MARKER_OF_TEAM.get(int(team)) for team, _, _ in item.get('spawns', [])}
    shares = (models.markers or {}).get(mode_name)
    wants = [k for k in KITS if k not in has and (shares is None or shares[k] >= KITS_SHARE)]
    quarter = (floors.cumsum(0) / max(1., float(floors.sum())) * KITS_LEAST).ceil().clamp(1, KITS_LEAST).to(device)
    quarters = (quarter == torch.arange(1, KITS_LEAST + 1, device=device)[:, None])[:, None].expand(-1, len(kind), -1)
    with torch.autocast('cuda', dtype=torch.bfloat16, enabled=models.amp):
        memory, mask = remember(models, (latents[None] - models.mean) / models.std, mode, TASTES - 1)
        tokens = models.objects.generate(
            memory, mask, temperature=TEMPERATURE, generator=generator, given=given, limits=dict(count=(step, step)),
            temperatures=dict(spawn=GLOBAL_TEMPERATURE), palette_end=voc.palette_end, vocab=voc, props=step > 0,
            pictures=PICTURES[step], pace=pace,
            frame=(item['width'] * 4, item['height'] * 4), places=places, standing=standing_room(kind),
            regions=regions if mode_name in ONE_REGION else None,
            layout=[quarters if k in wants else quarters[:0] for k in range(len(MARKERS))],
            never=[k for k in range(len(MARKERS)) if k not in wants], most=(models.most or {}).get(mode_name),
            progress=lambda done, total: progress(min(1., done / total), 1, 'placing_scenery'))
    made = detokenise(voc, tokens, item['left'], item['top'])
    progress(1, 1, 'done')
    return dict(props=made['props'], colliders=made['colliders'], kits=made['spawns'][own:])


def depth_in(part, left, top, size, rows, columns, device):
    """How deep inside the outline `part` the middle of every square of a grid lies, in world units, negative outside it:
    [rows, columns] for squares of `size` units."""
    xs = left + (torch.arange(columns, device=device)[None] + .5) * size
    ys = top + (torch.arange(rows, device=device)[:, None] + .5) * size
    far = torch.full((rows, columns), math.inf, device=device)
    inside = torch.zeros((rows, columns), dtype=torch.bool, device=device)
    for (ax, ay), (bx, by) in zip(part, part[1:] + part[:1]):
        ex, ey = bx - ax, by - ay
        along = (((xs - ax) * ex + (ys - ay) * ey) / max(1e-9, ex * ex + ey * ey)).clamp(0, 1)
        far = torch.minimum(far, torch.hypot(xs - ax - along * ex, ys - ay - along * ey))
        if ay != by:
            inside ^= ((ay > ys) != (by > ys)) & (xs < ax + (ys - ay) * ex / ey)
    return torch.where(inside, far, -far)


@torch.no_grad()
def redraw(models, request, progress=lambda done, total, stage: None):
    """Draw the part of a finished map inside the outline request['part'] anew, `count` times, so that it goes on from the
    rest of the map. Returns for every drawing what a map of `generate` has: planes of the whole frame, of which only
    the part counts (src/shared/mapgen/redraw.ts), and the spawn points, scenery and colliders inside the part.

    request['map'] is the map as `decorate` reads it, with its `props`, file and colour of every piece, and the spawn points
    that lie `inside` the part. `keep`, 0 to .9: how much of the present ground is kept, as in "more like this". The part has the spawn points it had, every one at a new place, and as many
    pieces of scenery as `wanted`, of the pictures and colours the map uses."""
    models.load()
    voc = models.vocabulary if models.objects is not None else None
    if voc is None or voc.version < 5:
        raise ValueError('This Map AI cannot draw a part of a map')
    device, item, mode_name = models.device, request['map'], request.get('mode', 'ctf')
    mode = MODES.index(mode_name) if mode_name in MODES else MODES.index('other')
    part = [(float(x), float(y)) for x, y in request['part']]
    count = max(1, min(8, int(request.get('count', 1))))
    first = int(request.get('seed', 0)) & 0x7fffffff
    progress(0, count, 'drawing_the_layout')
    latents, raw = encode(models, item)
    h, w = latents.shape[1:]
    if max(h, w) > SIDES[-1] or canvas_side(h) * canvas_side(w) > EXAMPLE_CELLS:
        raise ValueError('The map is too large')
    canvas = (canvas_side(h), canvas_side(w))
    top_cell, left_cell = (canvas[0] - h) // 2, (canvas[1] - w) // 2
    known = (place([latents.cpu()], canvas, models.empty).to(device) - models.mean) / models.std
    style = style_of(((latents[None] - models.mean) / models.std)[0])[None] if models.styles is not None else None
    free = torch.zeros((1, 1, *canvas), device=device)
    free[0, 0, top_cell:top_cell + h, left_cell:left_cell + w] = (
        depth_in(part, item['left'], item['top'], 32, h, w, device) / FREE_FROM).clamp(0, 1)
    depth = depth_in(part, item['left'], item['top'], 4, h * 8, w * 8, device)
    within = depth > 0
    real = torch.from_numpy(raw.copy()).to(device)
    around = real[:PLANES.index('du')].clone()
    around[PLANES.index('alpha')][depth < -AROUND_PART] = 0
    palette = palette_of(around)

    # The beginning of the list: what the whole map has, its spawn points, its pictures and its tints.
    def beginning(spawns):
        given = tokenise(voc, dict(item, spawns=spawns, props=[], colliders=[]), stretch(raw)).tolist()[1:]
        given, size = given[:given.index(voc.token('spawn', SPAWNS_END))], len(SPAWN_FIELDS)
        return given[:len(GLOBAL_FIELDS)], [given[i:i + size] for i in range(len(GLOBAL_FIELDS), len(given), size)]
    head, rows = beginning(item['spawns'])
    left_over, moved = beginning(item['inside'])[1], []
    for row in rows:
        moved.append(row in left_over)
        if moved[-1]:
            left_over.remove(row)
    others = [s for s in item['spawns'] if s not in item['inside']]
    used, tints = {}, {}
    for prop in item['props']:
        asset = voc.asset_index.get(prop['file'].lower())
        if asset is not None:
            tint = voc.colour_bin(prop['colour'])
            used[asset], tints[tint] = used.get(asset, 0) + 1, tints.get(tint, 0) + 1
    listed = [voc.token('asset', a) for a in sorted(used, key=used.get, reverse=True)[:MAX_PALETTE]] + [voc.token('asset', voc.palette_end)]
    listed += [voc.token('colour', c) for c in sorted(tints, key=tints.get, reverse=True)[:TINTS]] + [voc.token('colour', COLOURS)]
    wanted = min(int(request.get('wanted', 0)), (MAX_TOKENS - len(head) - len(rows) * len(SPAWN_FIELDS) - len(listed) - 3) // len(PROP_FIELDS)) if used else 0
    head[GLOBAL_FIELDS.index('count')] = voc.token('count', count_bin(wanted))

    maps = []
    for k in range(count):
        seed = (first + k) & 0x7fffffff
        generator = torch.Generator(device=device).manual_seed(seed)
        progress(k, count, 'drawing_the_layout')
        z = sample(models.map_network(mode_name), canvas, torch.tensor([[h, w]], device=device), torch.full((1,), mode, device=device),
                   torch.full((1,), TASTES - 1, device=device), torch.zeros((1,), dtype=torch.long, device=device),
                   steps=max(8, min(200, int(request.get('steps', 48)))), guidance=float(request.get('guidance', 3.)), generator=generator,
                   amp=models.amp, style=style, start=known, start_time=max(0., min(.9, float(request.get('keep', 0)))), known=known, free=free,
                   noise_scale=max(.3, min(1.5, float(request.get('noise', PART_NOISE)))))
        z = z[:, :, top_cell:top_cell + h, left_cell:left_cell + w]
        progress(k + 1 / 3, count, 'decoding')
        planes, scenery, _, texture = decode(models, z)
        # Only what is drawn: the ground around it has its colours already.
        planes, alpha = planes[0], planes[0, PLANES.index('alpha')].clone()
        planes[PLANES.index('alpha')][~within] = 0
        repaint(planes, palette)
        planes[PLANES.index('alpha')] = alpha
        painted = scenery_bytes(scenery[0])
        path = os.path.join(request['out'], '%s-%d.planes' % (request.get('id', 'part'), k))
        np.concatenate((planes.cpu().numpy(), painted.cpu().numpy(), texture[0].cpu().numpy())).tofile(path)

        progress(k + 2 / 3, count, 'placing_scenery')
        kind = torch.where(within, planes[0], real[0])
        air, _ = played_air(kind, dict(item, spawns=others))
        # Where the usual places of a kind are not to be had, any place in the air of the part. Where it has no air at all, the
        # spawn point stays.
        standing = standing_room(kind) & within
        clear = ((kind == 0) & within).expand_as(standing)
        for better in (clear & air, standing, standing & air):
            clear = torch.where(better.flatten(1).any(1)[:, None, None], better, clear)
        written = [row[:1] + [None] * 4 if here and bool(clear[row[0] - voc.offset['spawn']].any()) else row for row, here in zip(rows, moved)]
        places = places_of(kind) & within
        with torch.autocast('cuda', dtype=torch.bfloat16, enabled=models.amp):
            memory, mask = remember(models, z, mode, TASTES - 1)
            tokens = models.objects.generate(
                memory, mask, temperature=TEMPERATURE, generator=generator, temperatures=dict(spawn=GLOBAL_TEMPERATURE),
                given=head + sum(written, []) + [voc.token('spawn', SPAWNS_END)] + listed, palette_end=voc.palette_end, vocab=voc,
                props=wanted > 0, pace=[wanted] * CELLS, frame=(w * 32, h * 32), standing=clear, places=places if wanted else None,
                scenery=torch.where(within, painted, real[9:12]).float() / 255 if wanted else None,
                progress=lambda done, total, k=k: progress(k + (2 + min(1., done / total)) / 3, count, 'placing_scenery'))
        made = detokenise(voc, tokens, item['left'], item['top'])
        maps.append(dict(planes=path, seed=seed, index=k, spawns=[s for s, here in zip(made['spawns'], moved) if here],
                         props=made['props'], colliders=made['colliders']))
    progress(count, count, 'done')
    return maps


def main():
    folder = sys.argv[1]
    # The server holds the lock itself while its worker draws.
    lock = training_lock() if '--once' in sys.argv else None  # noqa: F841
    device = resolve_device(os.environ.get('SMS_MAP_AI_DEVICE', 'auto'))
    budget = configure(device)
    # Every request has another map size: timing the convolutions anew each time would only slow it down.
    torch.backends.cudnn.benchmark = False
    models = Models(folder, device)
    if '--once' in sys.argv:
        text = sys.argv[sys.argv.index('--once') + 1]
        if text.startswith('@'):
            with open(text[1:], encoding='utf-8') as f:
                text = f.read()
        request = json.loads(text)
        request.setdefault('out', sys.argv[sys.argv.index('--out') + 1] if '--out' in sys.argv else '.')
        request.setdefault('id', 'once')
        os.makedirs(request['out'], exist_ok=True)
        started = time.monotonic()
        if request.get('cmd') == 'decorate':
            with open(os.path.join(request['out'], request['id'] + '.json'), 'w', encoding='utf-8') as f:
                json.dump(decorate(models, request), f)
            return
        maps = (redraw if request.get('cmd') == 'redraw' else generate)(models, request, lambda done, total, stage: print(stage, flush=True))
        with open(os.path.join(request['out'], request['id'] + '.json'), 'w', encoding='utf-8') as f:
            json.dump(maps, f)
        if request.get('cmd') == 'redraw':
            return
        for m in maps:
            print('map', m['index'], m['width'] * 4, 'x', m['height'] * 4, 'units', len(m['spawns']), 'spawns', len(m['props']), 'props',
                  (m['globals'] or {}).get('texture'))
        print('seconds', round(time.monotonic() - started, 1))
        if '--sheet' in sys.argv:
            from view import raw_pictures, sheet
            rows = []
            for m in maps:
                # The first twelve planes of a drawn map are laid out like those of a library map.
                drawn = np.fromfile(m['planes'], np.uint8).reshape(-1, m['height'], m['width'])
                raw = np.zeros((len(PLANES), m['height'], m['width']), np.uint8)
                raw[:12] = drawn[:12]
                marks = splat_markers(np.asarray(m['spawns'], np.float32).reshape(-1, 3), m['left'], m['top'], 0, 0,
                                      m['width'], m['height'])
                rows.append(list(raw_pictures(np.concatenate((raw, marks)))[:2]))
            sheet(rows, sys.argv[sys.argv.index('--sheet') + 1])
        return
    say(dict(ready=True, budget=budget, device=device))
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            request = json.loads(line)
            command = request.get('cmd')
            if command in ('generate', 'redraw'):
                ident = request.get('id')
                maps = (redraw if command == 'redraw' else generate)(models, request, lambda done, total, stage: say(dict(id=ident, progress=[done, total], stage=stage)))
                say(dict(id=ident, maps=maps))
            elif command == 'decorate':
                ident = request.get('id')
                made = decorate(models, request, lambda done, total, stage: say(dict(id=ident, progress=[done, total], stage=stage)))
                say(dict(id=ident, decoration=made))
            elif command == 'quit':
                break
            else:
                say(dict(error='Unknown command'))
        except Exception as error:  # One failed request must not end the worker.
            say(dict(id=request.get('id') if isinstance(locals().get('request'), dict) else None,
                     error='%s: %s' % (type(error).__name__, error)))
            if isinstance(error, torch.OutOfMemoryError):
                torch.cuda.empty_cache()
            elif broken_card(error):
                # The card's context is of no use any more, and the usual way out can hang (exits.py).
                # The server starts a new worker for the next request.
                leave(1)


if __name__ == '__main__':
    main()
