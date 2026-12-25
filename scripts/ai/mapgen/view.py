"""Pictures of planes, for checking the data and the networks by eye.

  python -B scripts/ai/mapgen/view.py DATASET OUT.png [--maps 6] [--name SUBSTRING]
"""
import argparse
import math
import os
import sys

import numpy as np
import torch
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from data import KINDS, MARKERS, MODES, PLANES, SLICES, Library, featurise  # noqa: E402

# One colour per collision kind (polyType + 1), close to the editor's physics overlay.
KIND_COLOURS = np.zeros((KINDS, 3), np.uint8)
for _kind, _hex in {1: '94a3b8', 2: 'fbbf24', 3: '38bdf8', 5: '67e8f9', 6: 'ef4444', 7: 'b91c1c', 8: 'f97316',
                    9: '22c55e', 10: 'ff4500', 11: 'fca5a5', 12: 'f87171', 13: '93c5fd', 14: '60a5fa', 15: 'fde047',
                    16: 'eab308', 17: '86efac', 18: '4ade80', 19: 'ec4899', 20: 'f59e0b', 21: 'fb7185', 22: 'e879f9',
                    23: 'c084fc', 24: 'f472b6'}.items():
    KIND_COLOURS[_kind] = [int(_hex[i:i + 2], 16) for i in (0, 2, 4)]
MARKER_COLOURS = np.array([[255, 255, 255], [255, 70, 60], [70, 120, 255], [255, 0, 0], [0, 60, 255], [255, 220, 40],
                           [60, 230, 120], [250, 130, 170], [200, 120, 255], [200, 200, 200]], np.float32)
# Tints of the three scenery layers in the pictures: back, middle, front.
SCENERY_COLOURS = np.array([[60, 140, 90], [150, 170, 60], [200, 90, 190]], np.float32)
SKY = np.array([34, 38, 48], np.float32)


def composite(rgba, markers=None, scenery=None):
    """Premultiplied RGBA [4, H, W] in 0..1 over a neutral sky, with scenery coverage as tints and
    markers on top. Returns uint8 [H, W, 3]."""
    rgba = np.asarray(rgba, np.float32)
    image = np.broadcast_to(SKY, rgba.shape[1:] + (3,)).copy()
    layers = None if scenery is None else np.asarray(scenery, np.float32)
    for layer in (0, 1):
        if layers is not None:
            image = image * (1 - .55 * layers[layer][..., None]) + SCENERY_COLOURS[layer] * .55 * layers[layer][..., None]
    image = rgba[:3].transpose(1, 2, 0) * 255 + image * (1 - rgba[3])[..., None]
    if layers is not None:
        image = image * (1 - .45 * layers[2][..., None]) + SCENERY_COLOURS[2] * .45 * layers[2][..., None]
    if markers is not None:
        m = np.asarray(markers, np.float32)
        for plane in range(len(MARKERS)):
            a = np.clip(m[plane], 0, 1)[..., None]
            image = image * (1 - a) + MARKER_COLOURS[plane] * a
    return np.clip(image, 0, 255).astype(np.uint8)


def kind_picture(kind, decor):
    """Collision kinds as flat colours, visual polygons as a dark tint. Returns uint8 [H, W, 3]."""
    kind = np.asarray(kind)
    image = KIND_COLOURS[np.clip(kind, 0, KINDS - 1)].astype(np.float32)
    decor = np.asarray(decor)
    empty = kind == 0
    image[empty & ((decor & 1) > 0)] = [70, 50, 90]
    image[empty & ((decor & 1) == 0) & ((decor & 6) > 0)] = [40, 50, 70]
    return image.astype(np.uint8)


def phase_picture(du, dv, painted):
    """Texture displacement as colour: hue from u, brightness from v."""
    du, dv = np.asarray(du, np.float32), np.asarray(dv, np.float32)
    h = du * 6
    r = np.clip(np.abs(h - 3) - 1, 0, 1)
    g = np.clip(2 - np.abs(h - 2), 0, 1)
    b = np.clip(2 - np.abs(h - 4), 0, 1)
    value = .45 + .55 * (.5 + .5 * np.cos(2 * math.pi * dv))
    image = np.stack((r, g, b), -1) * value[..., None] * 255
    image[~np.asarray(painted, bool)] = SKY
    return image.astype(np.uint8)


def raw_pictures(raw):
    """Three pictures of uint8 planes [18 (+ 10), H, W]: composite, kinds, texture displacement."""
    raw = np.asarray(raw)
    markers = raw[len(PLANES):] / 255 if len(raw) > len(PLANES) else None
    return (composite(raw[3:7] / 255, markers, raw[9:12] / 255), kind_picture(raw[0], raw[1]),
            phase_picture(raw[7] / 256, raw[8] / 256, raw[6] > 0))


def output_pictures(out):
    """Composite and kinds from decoder output [FEATURES, H, W] (logits)."""
    out = out.float()
    kind = out[SLICES['kind']].argmax(0).cpu().numpy()
    decor_bits = (out[SLICES['decor']] > 0).cpu().numpy()
    decor = decor_bits[0] + 2 * decor_bits[1] + 4 * decor_bits[2]
    rgba = out[SLICES['rgba']].sigmoid().cpu().numpy()
    markers = out[SLICES['markers']].sigmoid().cpu().numpy()
    scenery = out[SLICES['scenery']].sigmoid().cpu().numpy()
    return composite(rgba, markers, scenery), kind_picture(kind, decor)


def sheet(rows, path, gap=4):
    """rows: list of lists of uint8 [H, W, 3] pictures."""
    widths = [max(p.shape[1] for p in column) for column in zip(*rows)]
    heights = [max(p.shape[0] for p in row) for row in rows]
    canvas = np.full((sum(heights) + gap * (len(rows) + 1), sum(widths) + gap * (len(widths) + 1), 3), 16, np.uint8)
    y = gap
    for row, height in zip(rows, heights):
        x = gap
        for picture, width in zip(row, widths):
            canvas[y:y + picture.shape[0], x:x + picture.shape[1]] = picture
            x += width + gap
        y += height + gap
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    Image.fromarray(canvas).save(path)


@torch.no_grad()
def reconstruction_sheet(model, raw, path, amp=False):
    """Input above, reconstruction below, for each crop: composite and kinds."""
    model.eval()
    x = featurise(raw)
    with torch.autocast('cuda', dtype=torch.bfloat16, enabled=amp):
        out, _, _ = model(x, sample=False)
    rows = []
    for i in range(0, len(raw), 2):
        top, bottom = [], []
        for j in range(i, min(len(raw), i + 2)):
            top.extend(raw_pictures(raw[j].cpu().numpy())[:2])
            bottom.extend(output_pictures(out[j]))
        rows.extend((top, bottom))
    sheet(rows, path)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('dataset')
    parser.add_argument('out')
    parser.add_argument('--maps', type=int, default=6)
    parser.add_argument('--name', default='')
    args = parser.parse_args()
    library = Library(args.dataset)
    chosen = [i for i, r in enumerate(library.records) if args.name.lower() in r['name'].lower()][:args.maps]
    rows = []
    for index in chosen:
        raw = np.concatenate((library.planes(index), library.markers(index)))
        rows.append(list(raw_pictures(raw)))
        record = library.records[index]
        print(record['name'], raw.shape, MODES[record['mode']], record['stars'])
    sheet(rows, args.out)


if __name__ == '__main__':
    main()
