"""How well the marker planes that the autoencoder gives back show where the spawn points of real
maps are: the base of a rule that gives a written spawn point the places the drawing marks.

  python -B scripts/ai/mapgen/measure_markers.py DATASET AUTOENCODER.pt EVERY
"""
import os
import sys

import numpy as np
import torch
import torch.nn.functional as F

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from gpu_budget import mixed_precision, resolve_device, training_lock  # noqa: E402
from data import Library, MARKERS, MARKER_OF_TEAM, defeaturise, featurise  # noqa: E402
from autoencoder import decode_map, encode_map  # noqa: E402
from latents import load_autoencoder  # noqa: E402

dataset, weights, every = sys.argv[1], sys.argv[2], int(sys.argv[3])
lock = training_lock()
device = resolve_device('auto')
amp = mixed_precision(device)
library = Library(dataset)
model, _ = load_autoencoder(weights, device)
rival = {1: 2, 2: 1, 3: 4, 4: 3}
REACH = (2, 4, 8, 12)
LEVELS = (.02, .05, .1, .2, .35, .5)
own = {r: [[] for _ in MARKERS] for r in REACH}
other = {r: [[] for _ in MARKERS] for r in REACH}
area = {(r, t): [] for r in REACH for t in LEVELS}
maps = 0
for index, record in enumerate(library.records):
    if index % every or record['width'] * record['height'] > 600000:
        continue
    raw = np.concatenate((library.planes(index), library.markers(index)))
    x = featurise(torch.from_numpy(np.ascontiguousarray(raw)).to(device)[None])[0]
    with torch.no_grad(), torch.autocast('cuda', dtype=torch.bfloat16, enabled=amp):
        decoded = decode_map(model, encode_map(model, x))
    m = defeaturise(decoded[None])[2][0].float()
    maps += 1
    for r in REACH:
        pooled = F.max_pool2d(m[None], 2 * r + 1, 1, r)[0]
        for team, sx, sy in record['spawns']:
            p = MARKER_OF_TEAM.get(int(team))
            cx, cy = int((sx - record['left']) // 4), int((sy - record['top']) // 4)
            if p is None or not (0 <= cx < m.shape[2] and 0 <= cy < m.shape[1]):
                continue
            own[r][p].append(pooled[p, cy, cx].item())
            if p in rival:
                other[r][p].append(pooled[rival[p], cy, cx].item())
        for t in LEVELS:
            area[(r, t)].append((pooled[1:5] >= t).float().mean().item())
print('maps', maps, 'levels', LEVELS)
for r in REACH:
    print('reach', r, 'pixels: share of real spawn points whose own plane shows at least the level there')
    for p, name in enumerate(MARKERS):
        v = np.array(own[r][p])
        if not len(v):
            continue
        line = '  %-12s n %5d  ' % (name, len(v)) + '  '.join('%5.1f%%' % (100 * (v >= t).mean()) for t in LEVELS)
        if p in rival:
            o = np.array(other[r][p])
            line += '   rival plane at least as strong: %4.1f%%, rival at .1 and more: %4.1f%%' % (100 * (o >= v).mean(), 100 * (o >= .1).mean())
        print(line)
    print('  marked area of the four team planes, mean share of the frame:', '  '.join('%.2f%%' % (100 * np.mean(area[(r, t)])) for t in LEVELS))
