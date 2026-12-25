"""Export an optional local extension to the trained Visual AI catalogue.

python scripts/ai/visual_expansion.py CACHE VISUAL_JSON TARGET_JSON

The review list describes silhouettes, not file paths. A familiar name, high
usage or a close embedding alone must not admit an unreviewed graphic. Use the
same cache as visual_model.py. The regular visual model is never overwritten.
"""
import argparse
import base64
import collections
import hashlib
import json
import math
import os
from pathlib import Path
import re
import struct
import tempfile

import numpy as np


BIOMES = ('forest', 'jungle', 'desert', 'winter', 'industrial')
ROLES = {'base', 'supply', 'landmark', 'fence', 'tree', 'canopy', 'bush', 'grass',
         'rock', 'vine', 'cloud', 'sun', 'moon', 'girder', 'panel'}
MANIFEST = Path(__file__).with_suffix('.tsv')
FILE = re.compile(r'[a-z0-9_ .()+!@#-]+\.(?:png|bmp)', re.I | re.ASCII)
BLOCKED = re.compile(
    r'logo|text|title|sign|flag|font|advert|banner|screen|backgr|skybox|portrait|arrow|'
    r'letter|watermark|blood|nude|corpse|deadbody|human|gore|zombie|bodypart|sex|naked|'
    r'penis|porn|headshot|mario|kirby|sonic|pokemon|demon|weapon|weap\d|gun|skull|knife|'
    r'skeleton|assassin|shooter|(?:^|_)by|grave|bone|spike|monster|(?:^|_)f?bg|bridge|'
    r'zaxanq|car\d|catch|carpet|soldier|hentai|fuck|nazi|swast|gib_|gallows|miss[i]?le|'
    r'raato|body\d|tortur|character|(?:^|[-_])bg\d*$|wodne_odbici')


def signature(asset, pixels):
    """Pin each reviewed 64² RGBA thumbnail and its original PMS dimensions."""
    meta = struct.pack('<III', asset['width'], asset['height'], asset['size'])
    return hashlib.sha256(meta + pixels.tobytes()).hexdigest()[:32]


def reviewed(path=MANIFEST):
    rules = {}
    for row in path.read_text(encoding='utf-8-sig').splitlines():
        if not row or row.startswith('#'):
            continue
        key, role, allowed, _label = row.split('\t')
        groups = tuple(allowed.split(','))
        if not re.fullmatch('[a-f0-9]{32}', key) or key in rules or role not in ROLES or \
                len(groups) != len(set(groups)) or not set(groups).issubset(BIOMES):
            raise ValueError(f'Invalid review entry {key}')
        rules[key] = (role, groups)
    return rules


def safe_asset(a, png_names):
    if a['kind'] != 'scenery' or not a['valid'] or a.get('wrongExtension') or a.get('trailingData'):
        return False
    name = a['name'].lower()
    if not name or len(name) > 50 or name != name.strip() or not FILE.fullmatch(a['name']):
        return False
    if name.endswith('.bmp') and name[:-4]+'.png' in png_names:
        return False  # Soldat would use a different file.
    key = re.sub(r'_[a-z0-9]{13}$', '', name[:-4].removeprefix('s_'))
    w, h = a['width'], a['height']
    return (not BLOCKED.search(key) and 0 < w <= 1550 and 0 < h <= 1550 and
            .07 < w/h < 14 and .026 < a['coverage'] < .985 and
            0 < a['size'] <= 64 * 1024**2 and math.isfinite(a['mtimeMs']) and
            0 <= a['footX'] <= 1 and 0 <= a['footY'] <= 1)


def packed(raw):
    return base64.b64encode(raw.tobytes()).decode('ascii')


def load_embeddings(root, n):
    with np.load(root/'embeddings.npz', allow_pickle=False) as archive:
        z, rel, place, freq = [archive[k] for k in ('appearance', 'relation', 'placement', 'frequency')]
    if (z.ndim != 2 or z.shape[0] != n or rel.shape != (n, 48) or
            place.shape != (n, 5, 17) or freq.shape != (n, 5) or
            not all(np.isfinite(v).all() for v in (z, rel, place, freq)) or
            freq.min() < 0 or freq.max() > 1e8):
        raise ValueError('Visual cache has incomplete or incompatible embeddings')
    z = z / np.maximum(np.linalg.norm(z, axis=1, keepdims=True), 1e-8)
    code = np.rint(rel*127).clip(-127, 127).astype(np.int8)
    pose = np.rint(place.clip(0, 1)*255).astype(np.uint8)
    return z, rel, code, pose, freq


def report_known(manifest, found, total):
    """Hand-checked pictures are known by their thumbnail, which changes when the image library does."""
    print(f'Hand-checked pictures of {manifest.name}: {found} of {total} are here')
    if found < .95*total:
        print('WARNING: the others keep the role that was guessed for them. In a game folder with other pictures '
              'that is normal. After an update of the package sharp it means that the thumbnails changed and the '
              'list no longer fits them.')


def distinct(raw, existing, ids):
    """Drop exact copies, mirrored copies and slight resizes of the same art.

    Compare premultiplied colours and alpha at 16×16, normalised by total
    visible energy. Without normalisation two thin cables would nearly always
    compare equal because most of the pixels in both images are transparent.
    """
    pool = existing + ids
    desc = np.empty((len(pool), 16, 16, 4), dtype=np.float32)
    for offset in range(0, len(pool), 128):
        pixels = raw[pool[offset:offset+128]].astype(np.float32)/255
        pixels[:, :, :, :3] *= pixels[:, :, :, 3:]
        desc[offset:offset+len(pixels)] = pixels.reshape(-1, 16, 4, 16, 4, 4).mean(axis=(2, 4))
    flat = desc.reshape(len(pool), -1)
    energy = np.square(flat).sum(axis=1)
    selected = np.zeros(len(pool), dtype=bool)
    selected[:len(existing)] = True
    for offset in range(len(existing), len(pool), 64):
        end = min(offset+64, len(pool))
        normal = flat[offset:end]
        mirror = desc[offset:end, :, ::-1].reshape(len(normal), -1)
        match = np.maximum(normal @ flat[:end].T, mirror @ flat[:end].T)
        # A normalised squared difference below 1% counts as the same object.
        close = 2*match >= .99*(energy[offset:end, None] + energy[None, :end])
        for i, row in enumerate(close, offset):
            if not np.any(row & selected[:end]):
                selected[i] = True
                yield i-len(existing)


def expansion(root, model_path, rules=None):
    assets = json.loads((root/'assets.json').read_text(encoding='utf-8-sig'))
    model = json.loads(model_path.read_text(encoding='utf-8-sig'))
    if model['version'] != 1 or not assets:
        raise ValueError('Expected visual model v1 and its source assets')
    if rules is None:
        rules = reviewed()
    n = len(assets)
    if (root/'images.bin').stat().st_size != n*64*64*4:
        raise ValueError('Invalid Visual AI image cache')
    raw = np.memmap(root/'images.bin', dtype=np.uint8, mode='r', shape=(n, 64, 64, 4))
    _, _, codes, _, freq = load_embeddings(root, n)
    known = {}
    for i, a in enumerate(assets):
        if a['kind'] == 'scenery' and a['valid']:
            key = signature(a, raw[i])
            if key in rules:
                known[i] = key
    report_known(MANIFEST, len(set(known.values())), len(rules))
    names = {(a['kind'], a['name'].lower()): i for i, a in enumerate(assets)}
    png = {name for kind, name in names if kind == 'scenery' and name.endswith('.png')}
    existing = []
    stock = set()
    for item in model['items']:
        category = 'scenery' if item.get('roles') else 'texture'
        name = item['name'].lower()
        i = names.get((category, name))
        if (i is None or assets[i]['size'] != item['size'] or
                assets[i]['mtimeMs'] != item['mtime'] or packed(codes[i]) != item['code']):
            raise ValueError('Input model and embeddings are from different training runs')
        stock.add(name)
        if category == 'scenery':
            existing.append(i)
    ids, details = [], []
    for i in np.argsort(-freq.sum(axis=1), kind='stable').tolist():
        a = assets[i]
        name = a['name'].lower()
        if name in stock or freq[i].sum() < .15 or not safe_asset(a, png):
            continue
        if i not in known:
            continue
        role, allowed = rules[known[i]]
        ratio = a['width']/a['height']
        if (a['coverage'] > .92 and role not in ('vine', 'cloud') or
                role == 'tree' and ratio > 2.65 or role in ('rock', 'bush', 'grass') and ratio < .3 or
                role == 'cloud' and ratio < 1.2):
            continue
        colors = raw[i, :, :, :3][raw[i, :, :, 3] > 90]
        if len(colors) < 12:
            continue
        stock.add(name)
        ids.append(i)
        details.append((role, allowed, np.rint(colors.mean(axis=0)).astype(int).tolist()))
    if not ids:
        return []
    keep = list(distinct(raw, existing, ids))
    if not keep:
        return []
    ids, details = [ids[j] for j in keep], [details[j] for j in keep]
    extra = []
    for i, (role, allowed, rgb) in zip(ids, details):
        a = assets[i]
        extra.append(dict(name=a['name'], size=a['size'], mtime=a['mtimeMs'],
                          width=a['width'], height=a['height'], rgb=rgb, code=packed(codes[i]),
                          counts=freq[i].round(3).tolist(), origin='hint',
                          roles=[dict(biome=b, role=role) for b in allowed],
                          footX=a['footX'], footY=a['footY']))
    return extra


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('cache', type=Path)
    cli.add_argument('model', type=Path)
    cli.add_argument('target', type=Path)
    opt = cli.parse_args()
    target = opt.target.resolve()
    if (target in (opt.model.resolve(), MANIFEST.resolve()) or
            target.name.lower() in ('visual.json', 'visual-previous.json') or
            target in {opt.cache.resolve()/n for n in ('assets.json', 'dataset.json', 'images.bin', 'maps.jsonl', 'embeddings.npz')}):
        cli.error('Choose a separate output file')
    items = expansion(opt.cache, opt.model)
    payload = json.dumps(items, separators=(',', ':'), allow_nan=False)
    with tempfile.NamedTemporaryFile(mode='w', dir=target.parent, delete=False, encoding='utf8') as f:
        f.write(payload)
    try:
        os.replace(f.name, target)
    finally:
        Path(f.name).unlink(missing_ok=True)
    counts = collections.Counter(a['roles'][0]['role'] for a in items)
    print('Additional reviewed scenery', len(items), dict(counts))


if __name__ == '__main__':
    main()
