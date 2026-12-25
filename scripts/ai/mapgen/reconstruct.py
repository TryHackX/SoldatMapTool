"""What the autoencoder keeps of real maps: encode, decode and write the result in the worker's format.

  python -B scripts/ai/mapgen/reconstruct.py DATASET AUTOENCODER.pt OUT_DIR NAME [NAME ...]

For each named map it writes OUT_DIR/<dataset index>-<content key>.planes and OUT_DIR/reconstruct.json.
Two library maps can share a name (one in each source folder): the plane files are named by what tells
them apart, and every row of reconstruct.json carries its `datasetIndex` and `key` as well as the name
for labels. The scenery, the colliders and the globals are the map's own, so the pictures show only what
the planes lose. `generate.ts --drawn OUT_DIR/reconstruct.json` turns them into PMS files and a sheet.
"""
import json
import os
import re
import sys

import numpy as np
import torch

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from gpu_budget import mixed_precision, resolve_device, training_lock  # noqa: E402
from data import Library, defeaturise, featurise  # noqa: E402
from autoencoder import decode_map, encode_map  # noqa: E402
from latents import load_autoencoder  # noqa: E402
from worker import peaks  # noqa: E402


def plane_file(index, key):
    """The file of one map's decoded planes: its row in the dataset and its content key (`crc/size`),
    never its name, which another map may share. roundtrip-objects.ts finds it by the same two."""
    return '%06d-%s.planes' % (index, re.sub(r'[^0-9A-Za-z]+', '-', key))


def main():
    dataset, weights, out = sys.argv[1:4]
    names = [name.lower() for name in sys.argv[4:]]
    device = resolve_device('auto')
    amp = mixed_precision(device)
    library = Library(dataset)
    model, _ = load_autoencoder(weights, device)
    os.makedirs(out, exist_ok=True)
    maps = []
    for index, record in enumerate(library.records):
        if record['name'].lower() not in names:
            continue
        raw = np.concatenate((library.planes(index), library.markers(index)))
        x = featurise(torch.from_numpy(np.ascontiguousarray(raw)).to(device)[None])[0]
        with torch.no_grad(), torch.autocast('cuda', dtype=torch.bfloat16, enabled=amp):
            decoded = decode_map(model, encode_map(model, x))
        planes, scenery, markers, texture = defeaturise(decoded[None])
        path = os.path.join(out, plane_file(index, record['key']))
        np.concatenate((planes[0].cpu().numpy(), (scenery[0] * 255).round().to(torch.uint8).cpu().numpy(),
                        texture[0].cpu().numpy())).tofile(path)
        row = library.row(index)
        g = row['globals']
        maps.append(dict(left=record['left'], top=record['top'], width=record['width'], height=record['height'],
                         mode=row['mode'], seed=0, index=len(maps), name=record['name'], planes=path,
                         datasetIndex=index, key=record['key'],
                         spawns=peaks(markers[0], record['left'], record['top']),
                         props=[{k: p[k] for k in ('file', 'x', 'y', 'rotation', 'scaleX', 'scaleY', 'alpha', 'colour',
                                                   'level', 'support', 'width', 'height')} for p in row['props']],
                         colliders=row['colliders'],
                         globals=dict(texture=g['texture'], uvScaleX=g['uvScaleX'], uvScaleY=g['uvScaleY'],
                                      uvOffsetX=g['uvOffsetX'], uvOffsetY=g['uvOffsetY'], skyTop=g['skyTop'],
                                      skyBottom=g['skyBottom'], weather=g['weather'], steps=g['steps'], jet=g['jet'],
                                      grenades=g['grenades'], medikits=g['medikits'], stretch=0)))
        print(record['name'], record['width'] * 4, 'x', record['height'] * 4, 'units', len(maps[-1]['spawns']), 'spawns found of',
              len(record['spawns']))
    with open(os.path.join(out, 'reconstruct.json'), 'w', encoding='utf-8') as f:
        json.dump(maps, f)


if __name__ == '__main__':
    lock = training_lock()
    main()
