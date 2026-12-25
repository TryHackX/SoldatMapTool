"""A small library of artificial maps in the format of the export, with random latents: enough for the
trainers of the Map AI to run on the processor in seconds."""
import json
import os
import zlib

import numpy as np

import data
from latents import SIGNATURE

MODES = ('ctf', 'climb', 'trenchwars')
CELLS = 8  # every map is 8 x 8 latent cells, 64 x 64 pixels


def row(index, holdout):
    prop = dict(file='tree.png', x=20., y=40., rotation=0., scaleX=1., scaleY=1., alpha=255, colour=[255, 255, 255], level=0,
                support=0, width=64, height=96, b=[0., 0., -3., 0.], h=[0., -96., 93., None], c=[0., -48., 45.], u=0.)
    return dict(key='%x/%d' % (index, 1000 + index), name='map%d' % index, mode=MODES[index % 3], stars=4. * (index % 2), weight=1.,
                family=index, holdout=holdout, left=-128, top=-128, width=8 * CELLS, height=8 * CELLS, polygons=2,
                globals=dict(texture='rock.bmp', uvScaleX=128, uvScaleY=128, uvOffsetX=0., uvOffsetY=0., skyTop=[10, 20, 30],
                             skyBottom=[200, 210, 220], weather=0, steps=0, jet=190, grenades=5, medikits=3),
                props=[prop], colliders=[], spawns=[[1, -60., 0.], [2, 60., 0.]])


def write_library(folder, training=258, held=18):
    """The dataset of an export in `folder`. The held-out maps come last."""
    os.makedirs(folder, exist_ok=True)
    rng = np.random.default_rng(1)
    position = 0
    with open(os.path.join(folder, 'maps.jsonl'), 'w', encoding='utf-8', newline='\n') as lines, \
            open(os.path.join(folder, 'rasters-0.bin'), 'wb') as rasters:
        for index in range(training + held):
            planes = np.zeros((len(data.PLANES), 8 * CELLS, 8 * CELLS), np.uint8)
            floor = int(rng.integers(20, 50))
            planes[0, floor:] = 1
            planes[2, floor:] = planes[6, floor:] = 255
            planes[3:6, floor:] = rng.integers(40, 220, (3, 1, 1))
            planes[data.SLOPE_AT:data.SLOPE_AT + 4] = np.array([176, 128, 128, 176], np.uint8)[:, None, None]
            packed = zlib.compress(planes.tobytes())
            rasters.write(packed)
            lines.write(json.dumps(dict(row(index, index >= training), shard=0, offset=position, length=len(packed))) + '\n')
            position += len(packed)
    with open(os.path.join(folder, 'meta.json'), 'w', encoding='utf-8') as f:
        json.dump(dict(version=4, planes=data.PLANES, kinds=data.KINDS, modes=data.MODES, identity='tiny', shards=1), f)


def write_latents(folder, maps, alike=None):
    """What latents.py would leave in `folder` for `maps` maps: random grids of one scale. Those of the mode
    `alike` are nearly the same one, so there is something to learn about it."""
    os.makedirs(folder, exist_ok=True)
    rng = np.random.default_rng(2)
    grids = rng.normal(size=(maps, 2, 16, CELLS, CELLS))
    if alike:
        first = MODES.index(alike)
        grids[first::len(MODES)] = .2 * grids[first::len(MODES)] + rng.normal(size=grids.shape[2:])
    grids = grids.astype(np.float16)
    grids.tofile(os.path.join(folder, 'latents.bin'))
    np.save(os.path.join(folder, 'signatures.npy'), np.zeros((maps, *SIGNATURE), np.uint8))
    size = grids[0].nbytes
    with open(os.path.join(folder, 'latents.json'), 'w', encoding='utf-8') as f:
        json.dump(dict(version=1, channels=16, count=maps, dataset='tiny', mean=[0.] * 16, std=[1.] * 16, empty=[0.] * 16,
                       maps=[dict(offset=i * size, h=CELLS, w=CELLS, symmetry=0., stretch=0.) for i in range(maps)]), f)


def write_pairs(folder, latents, count, corrected):
    """Corrected drawings as export-pairs.ts and latents.py leave them. `corrected(rng, k)` is what a correction adds to the
    latents of its cells, [16]. The first quarter of the pairs is held out."""
    write_library(folder, 0, 0)
    os.makedirs(latents, exist_ok=True)
    rng = np.random.default_rng(3)
    ground, grids = rng.normal(size=(16, CELLS, CELLS)), []
    with open(os.path.join(folder, 'maps.jsonl'), 'w', encoding='utf-8', newline='\n') as lines:
        for k in range(count):
            drawn = ground + .3 * rng.normal(size=ground.shape)
            top, left = rng.integers(0, CELLS - 2, 2)
            better = drawn.copy()
            better[:, top:top + 3, left:left + 3] += corrected(rng, k)[:, None, None]
            grids += [np.stack((grid, grid[:, :, ::-1])) for grid in (drawn, better)]
            changed = [int(y * CELLS + x) for y in range(top, top + 3) for x in range(left, left + 3)]
            for side in ('drawn', 'corrected'):
                lines.write(json.dumps(dict(row(0, k < count / 4), key='%d|%s' % (k, side), stars=0, changed=changed, shard=0, offset=0, length=0)) + '\n')
    grids = np.stack(grids).astype(np.float16)
    grids.tofile(os.path.join(latents, 'latents.bin'))
    size = grids[0].nbytes
    with open(os.path.join(latents, 'latents.json'), 'w', encoding='utf-8') as f:
        json.dump(dict(version=1, channels=16, count=len(grids), dataset='tiny', mean=[0.] * 16, std=[1.] * 16, empty=[0.] * 16,
                       maps=[dict(offset=i * size, h=CELLS, w=CELLS, symmetry=0., stretch=0.) for i in range(len(grids))]), f)
