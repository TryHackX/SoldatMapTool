"""Optional contact-sheet hints. No description is used as a training label."""
import json
from pathlib import Path

import numpy as np


def read_hints(root, assets):
    source = Path(root).parent / 'scenery-descriptions' / 'descriptions.jsonl'
    if not source.is_file():
        return {}
    lookup = {('scenery/' + a['name']).lower(): i for i, a in enumerate(assets) if a['kind'] == 'scenery'}
    hints = {}
    with source.open(encoding='utf-8-sig') as file:
        for line in file:
            item = json.loads(line)
            i = lookup.get(item['key'].lower())
            if i is None:
                continue
            asset = assets[i]
            if (item['width'], item['height']) != (asset.get('width'), asset.get('height')):
                continue
            hints[i] = item
    return hints


def feature_hints(hints, count):
    if not hints:
        return None
    keys = ('category', 'subcategory', 'role', 'layer')
    vocab = sorted({(k, item[k]) for item in hints.values() for k in keys})
    index = {v: i for i, v in enumerate(vocab)}
    result = np.zeros((count, len(index)), dtype=np.float32)
    for i, item in hints.items():
        strength = min(1., min(item['width'], item['height']) / 48) * item['confidence']
        for k, scale in zip(keys, (.22, .32, .12, .05)):
            result[i, index[k, item[k]]] = strength * scale
    return result


def mount_hint(hint, role):
    if not hint or hint['confidence'] < .75 or min(hint['width'], hint['height']) < 22:
        return role
    if hint['role'] == 'wall-panel':
        return 'panel'
    if hint['role'] == 'structural-edge' and hint['subcategory'] in ('beam', 'bridge', 'pipe', 'platform'):
        return 'girder'
    if hint['role'] == 'backdrop' and hint['category'] == 'backdrop':
        return 'panorama'
    return role
