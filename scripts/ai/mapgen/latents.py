"""Encode every exported map with the trained autoencoder.

  python -B -u scripts/ai/mapgen/latents.py DATASET AUTOENCODER.pt OUT_DIR [auto|cpu|cuda] [--stats FILE.json]

With --stats the channel statistics (`mean`, `std`, `empty`) are taken from that file instead of
being measured again. They are the scale in which the two other networks read the latents: while
the autoencoder is kept, networks that are trained on must keep reading them the way they learned
to, even after maps were added or removed.

Writes OUT_DIR/latents.bin (float16; per map the grid [16, h, w] of the map and of its mirror image)
and OUT_DIR/latents.json (offsets, grid sizes, left-right symmetry, channel statistics of the
training families, and the identity of the dataset the rows belong to). The network that draws
maps trains on these grids only.
"""
import json
import os
import sys
import time

import numpy as np
import torch
import torch.nn.functional as F

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from gpu_budget import configure, mixed_precision, progress, resolve_device  # noqa: E402
from exits import run  # noqa: E402
from data import (BENT, MARKERS, PLANES, SLOPE_AT, TEXTURE_LEVELS, TEXTURE_ZERO, Library, featurise, mirror,  # noqa: E402
                  mirror_shift)
from autoencoder import AutoEncoder, LATENT, encode_map  # noqa: E402
from steps import helpers  # noqa: E402


def load_autoencoder(path, device):
    saved = torch.load(path, map_location='cpu', weights_only=True)
    model = AutoEncoder(**saved['config'])
    model.load_state_dict(saved['model'])
    model.eval().requires_grad_(False)
    return model.to(device), saved


def symmetry(solid):
    """Overlap of the terrain with its mirror image, 0..1, allowing a shift of up to two cells.

    solid: bool [h, w], one value per latent cell."""
    rows = solid.any(1).nonzero()
    cols = solid.any(0).nonzero()
    if not len(rows) or not len(cols):
        return 0.
    box = solid[rows.min():rows.max() + 1, cols.min():cols.max() + 1]
    best = 0.
    for shift in range(-2, 3):
        a = F.pad(box, (max(0, shift), max(0, -shift)))
        b = a.flip(1)
        union = (a | b).sum().item()
        best = max(best, (a & b).sum().item() / union if union else 0.)
    return best


SIGNATURE = (24, 48)


def signature(cover):
    """A map's terrain as a small picture, uint8 [24, 48], for telling near copies from new maps.

    cover: float [H, W] in 0..255 on any device. Every map is stretched to the same grid, so maps of
    different sizes compare by shape."""
    return F.adaptive_avg_pool2d(cover[None, None].float(), SIGNATURE)[0, 0].round().clamp(0, 255).to(torch.uint8)


def stretch(raw):
    """Share of the painted pixels whose texture is bent (its slopes are away from plain, mirrored
    or not): 0 for a plain texture, near 1 for a texture laid along the terrain."""
    painted = raw[6] > 0
    if not painted.any():
        return 0.
    a, b, c, d = (raw[SLOPE_AT:SLOPE_AT + 4][:, painted].astype(np.float32) - TEXTURE_ZERO) / TEXTURE_LEVELS
    away = np.maximum.reduce((np.abs(np.abs(a) - 1), np.abs(b), np.abs(c), np.abs(np.abs(d) - 1)))
    return float((away > BENT).mean())


def encode_pair(model, raw, mirrored, device, amp):
    """Latent grids of a map and its mirror image [2, 16, h, w], or None when both together do not
    fit the memory. Its tensors are gone when it returns, so the caller can try again with less."""
    try:
        x = featurise(torch.stack((raw, mirrored)).to(device, non_blocking=True))
        with torch.autocast('cuda', dtype=torch.bfloat16, enabled=amp):
            return encode_map(model, x)
    except torch.OutOfMemoryError:
        return None


class Prepared(torch.utils.data.Dataset):
    """One map per item, ready for the encoder: its planes with markers, the same mirrored, and how
    much of its texture is stretched. Inflating and mirroring take longer than encoding, so worker
    processes do them."""

    def __init__(self, library):
        self.library = library

    def __len__(self):
        return len(self.library)

    def __getitem__(self, index):
        record = self.library.records[index]
        raw = np.concatenate((self.library.planes(index), self.library.markers(index)))
        flipped = mirror(raw, mirror_shift(record['width'], record['uv'][0]))
        return torch.from_numpy(raw), torch.from_numpy(flipped), stretch(raw)


def main():
    args = sys.argv[1:]
    kept = None
    if '--stats' in args:
        at = args.index('--stats')
        with open(args[at + 1], encoding='utf-8') as f:
            kept = json.load(f)
        del args[at:at + 2]
        if any(len(kept.get(key) or ()) != LATENT for key in ('mean', 'std', 'empty')):
            raise SystemExit('The statistics to keep do not belong to this autoencoder')
    dataset, weights, out = args[:3]
    device = resolve_device(args[3] if len(args) > 3 else 'auto')
    print('GPU budget', configure(device), flush=True)
    # Every map has another size: timing the convolutions anew for each one would only slow it down.
    torch.backends.cudnn.benchmark = False
    amp = mixed_precision(device)
    library = Library(dataset)
    model, saved = load_autoencoder(weights, device)
    os.makedirs(out, exist_ok=True)
    rows = []
    signatures = []
    total = torch.zeros(LATENT, dtype=torch.float64)
    squares = torch.zeros(LATENT, dtype=torch.float64)
    cells = 0
    start = time.monotonic()
    partial = os.path.join(out, 'latents.bin.tmp')
    workers = helpers(max(0, min(8, (os.cpu_count() or 2) - 2)))
    loader = torch.utils.data.DataLoader(Prepared(library), batch_size=None, shuffle=False, num_workers=workers,
                                         prefetch_factor=4 if workers else None)
    with open(partial, 'wb') as f:
        offset = 0
        for index, (raw, mirrored, stretched) in enumerate(loader):
            # The map and its mirror image have one size: both go through the encoder together.
            grids = encode_pair(model, raw, mirrored, device, amp)
            if grids is None:
                # The largest maps only fit one at a time. Nothing of the failed attempt is alive here.
                torch.cuda.empty_cache()
                parts = []
                for one in (raw, mirrored):
                    x = featurise(one[None].to(device))
                    with torch.autocast('cuda', dtype=torch.bfloat16, enabled=amp):
                        parts.append(encode_map(model, x))
                    del x
                grids = torch.cat(parts)
                del parts
            z = grids[0]
            # The statistics that scale the latents come from the training families only.
            if not library.records[index]['holdout']:
                total += z.sum((1, 2)).double().cpu()
                squares += z.square().sum((1, 2)).double().cpu()
                cells += z.shape[1] * z.shape[2]
            cover = raw[2].to(device).float()[None, None]
            signatures.append(signature(cover[0, 0]).cpu())
            solid = F.avg_pool2d(cover, 8)[0, 0] > 96
            data = grids.to(torch.float16).cpu().numpy().tobytes()
            f.write(data)
            rows.append(dict(offset=offset, h=z.shape[1], w=z.shape[2], symmetry=round(symmetry(solid), 4),
                             stretch=round(float(stretched), 4)))
            offset += len(data)
            if index % 500 == 0:
                progress(index, len(library), 'encoding')
                print('Encoded', index, 'of', len(library), round(time.monotonic() - start), 's', flush=True)
    mean = total / cells
    std = (squares / cells - mean.square()).clamp(min=1e-8).sqrt()
    # What an empty stretch of sky looks like to the encoder: the padding around a map.
    blank = featurise(torch.zeros((1, len(PLANES) + len(MARKERS), 256, 256), dtype=torch.uint8, device=device))
    empty = model.encoder(blank)[0][0, :, 8:-8, 8:-8].mean((1, 2)).float().cpu()
    if kept:
        mean, std, empty = (torch.tensor(kept[key], dtype=torch.float64) for key in ('mean', 'std', 'empty'))
        print('Latents keep the statistics of the installed model', flush=True)
    os.replace(partial, os.path.join(out, 'latents.bin'))
    np.save(os.path.join(out, 'signatures.npy'), torch.stack(signatures).numpy())
    with open(os.path.join(out, 'latents.json'), 'w', encoding='utf-8') as f:
        json.dump(dict(version=1, channels=LATENT, count=len(rows), dataset=library.meta['identity'],
                       mean=mean.tolist(), std=std.tolist(), empty=empty.tolist(), maps=rows), f)
    print('Latents', len(rows), 'maps', cells, 'cells', round(os.path.getsize(os.path.join(out, 'latents.bin')) / 2 ** 20),
          'MiB', round(time.monotonic() - start), 's', flush=True)
    progress(1, 1, 'encoding')
    # Worker processes of the loader would keep the interpreter alive on Windows.
    sys.stdout.flush()
    os._exit(0)


if __name__ == '__main__':
    run(main)
