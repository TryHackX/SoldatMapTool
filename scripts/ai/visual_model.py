"""Local asset encoder and map-conditioned compatibility model. No pretrained downloads."""
import collections
import hashlib
import json
import math
import os
from pathlib import Path
import sys
import time

import numpy as np
import torch
from torch import nn
import torch.nn.functional as F
from training_memory import TrainingBank, finish_memory, memory_report

KINDS = ['scenery', 'texture', 'edge']
MODES = ['ctf', 'symmetric', 'trenchwars', 'climb', 'other']


class ImageModel(nn.Module):
    """Denoise premultiplied RGBA. Alpha carries silhouettes, thin edges and cutouts."""
    def __init__(self):
        super().__init__()
        self.encode = nn.Sequential(
            nn.Conv2d(4, 24, 4, 2, 1), nn.BatchNorm2d(24), nn.SiLU(),
            nn.Conv2d(24, 48, 4, 2, 1), nn.BatchNorm2d(48), nn.SiLU(),
            nn.Conv2d(48, 80, 4, 2, 1), nn.BatchNorm2d(80), nn.SiLU(),
            nn.Conv2d(80, 96, 4, 2, 1), nn.BatchNorm2d(96), nn.SiLU(),
            nn.Flatten(), nn.Linear(96 * 16, 144))
        self.decode = nn.Sequential(nn.Linear(144, 96 * 16), nn.Unflatten(1, (96, 4, 4)),
            nn.ConvTranspose2d(96, 80, 4, 2, 1), nn.BatchNorm2d(80), nn.SiLU(),
            nn.ConvTranspose2d(80, 48, 4, 2, 1), nn.BatchNorm2d(48), nn.SiLU(),
            nn.ConvTranspose2d(48, 24, 4, 2, 1), nn.BatchNorm2d(24), nn.SiLU(),
            nn.ConvTranspose2d(24, 4, 4, 2, 1), nn.Sigmoid())

    def forward(self, x):
        return self.decode(self.encode(x))


def standardize(x):
    return ((x - x.mean(0)) / x.std(0).clamp(min=.04)).clamp(-4, 4)


def image_features(root, assets, device, report):
    raw = np.memmap(root / 'images.bin', dtype=np.uint8, mode='c', shape=(len(assets), 64, 64, 4))
    valid = np.array([a['valid'] for a in assets])
    # Whole duplicates share a validation fold, even if a map pack renamed a graphic.
    keys = [hashlib.blake2b(img, digest_size=12).digest() for img in raw]
    test = np.array([k[0] < 30 for k in keys])
    report['decoded'] = [sum(a['kind'] == k and a['valid'] for a in assets) for k in KINDS]
    report['files'] = [sum(a['kind'] == k for a in assets) for k in KINDS]
    print('Images', report['decoded'], 'of', report['files'])
    if (valid & test).sum() < 4 or (valid & ~test).sum() < 32:
        raise ValueError('Not enough images for an independent validation fold')
    hold = torch.tensor(np.flatnonzero(valid & test), device=device)
    train = torch.tensor(np.flatnonzero(valid & ~test), device=device)
    all_ids = torch.tensor(np.flatnonzero(valid), device=device)
    net = ImageModel().to(device, memory_format=torch.channels_last)
    report['imageParams'] = sum(p.numel() for p in net.parameters())
    version = b'img-v2' if device == 'cuda' else b'img-v1'
    stamp = hashlib.sha256(version + b''.join(keys) + valid.tobytes() + device.encode()).hexdigest()
    cached = root / 'image-features.npz'
    if os.environ.get('SMS_REENCODE_IMAGES') != '1' and cached.is_file():
        try:
            with np.load(cached, allow_pickle=False) as archive:
                codes = archive['z'] if archive['stamp'].item() == stamp else None
                if (codes is not None and codes.shape == (len(assets), 175) and
                        codes.dtype == np.float32 and np.isfinite(codes).all()):
                    free, total = torch.cuda.mem_get_info() if device == 'cuda' else (0, 0)
                    features = torch.from_numpy(codes).to(device)
                    report.update(json.loads(archive['metrics'].item()))
                    report['reusedImages'] = True
                    report['trainingMemory'] = memory_report(features, device + '-features', free, total)
                    print('Using unchanged image encodings')
                    return features
        except (ValueError, KeyError, OSError):
            pass
    x = TrainingBank(torch.from_numpy(raw), device, rgba=True)
    report['trainingMemory'] = x.report
    del raw
    cuda = device == 'cuda'
    batch = 192 if cuda else 48
    steps = 40 if cuda else 9
    opt = torch.optim.AdamW(net.parameters(), lr=.002)
    mixed = cuda and torch.cuda.is_bf16_supported()
    for epoch in range(steps + 4):
        if epoch == (26 if cuda else steps - 6):
            opt.param_groups[0]['lr'] = .00055
        if cuda and epoch == steps - 3:
            opt.param_groups[0]['lr'] = .0002
        if epoch == steps:
            net.eval()
            with torch.no_grad():
                avg = sum(x[i].sum(0) for i in train.split(batch)) / len(train)
                mse = baseline = 0.
                for i in hold.split(batch):
                    truth = x[i]
                    mse += (truth - net(truth)).square().mean() * len(i)
                    baseline += (truth - avg).square().mean() * len(i)
                metrics = dict(imageMse=float(mse / len(hold)), imageBaseline=float(baseline / len(hold)),
                               heldImages=len(hold))
                print('Held-out images', metrics)
                if not 0 <= metrics['imageMse'] < metrics['imageBaseline']:
                    raise ValueError('Image model did not beat the validation baseline')
                report.update(metrics)
            opt.param_groups[0]['lr'] = .00035
        net.train()
        ids = train if epoch < steps else all_ids
        for i in ids[torch.randperm(len(ids), device=device)].split(batch):
            target = x[i]
            if np.random.rand() < .5:
                target = target.flip(3)
            masked = (target + torch.randn_like(target) * .026).clamp(0, 1)
            mask = torch.rand((len(i), 1, 16, 16), device=device) > .05
            opt.zero_grad(set_to_none=True)
            with torch.autocast(device_type=device, dtype=torch.bfloat16, enabled=mixed):
                y = net(masked * F.interpolate(mask.float(), scale_factor=4)).float()
            loss = (y - target).square().mean() + .12 * (y - target).abs().mean()
            loss.backward()
            opt.step()
        if epoch % 4 == 0:
            print('Image epoch', epoch + 1, '/', steps + 4, round(float(loss.detach()), 5))
    net.eval()
    with torch.no_grad():
        codes = []
        for a in x.batches(batch):
            b = a.flip(3)
            z = (net.encode(a) + net.encode(b)) * .5
            # Keep fine-grained material statistics that a low-resolution reconstruction can lose.
            alpha = a[:, 3:4]
            rgb = a[:, :3].mean((2, 3)) / alpha.mean((2, 3)).clamp_min(.01)
            grad = [(a - a.roll(1, d)).abs().mean((2, 3)) for d in (2, 3)]
            codes.append(torch.cat([z, rgb, a.std((2, 3)), *grad, F.avg_pool2d(alpha, 16).flatten(1)], 1))
        z = standardize(torch.cat(codes))
        z[:, 144:] *= 1.45
    with open(root / 'image-features.tmp', 'wb') as f:
        np.savez(f, z=z.cpu().numpy(), stamp=stamp, metrics=json.dumps(metrics))
    (root / 'image-features.tmp').replace(cached)
    return z


# Placement targets: centre height, lateral zone, ground contact, ceiling contact,
# proximity to spawn, log width/height, opacity, shade, horizontal flip, layer, tilt and clustering.
def measurements(raw):
    x, y, w, h, angle, level, floor, spawn, alpha, flip, r, g, b, roof = raw[:, 1:].T
    # Distance to a nearby companion of another kind, in normalized map coordinates.
    dx = x[:, None] - x
    dy = y[:, None] - y
    metric = dx * dx + dy * dy * .45
    metric[raw[:, 0, None] == raw[:, 0]] = np.inf
    ids = metric.argmin(1)
    proximity = np.exp(-metric.min(1) / .002)
    values = np.column_stack([y, abs(2*x-1), abs(floor)<np.maximum(12, h*.22),
        abs(roof)<np.maximum(10, h*.16), np.exp(-spawn/240), np.log1p(w)/7, np.log1p(h)/7,
        alpha/255, r/255, g/255, b/255, flip, level==0, level==1, level==2,
        np.minimum(abs(angle), 1), proximity])
    return np.clip(values, 0, 1), ids, proximity


def observations(root, assets, device, report):
    n = len(assets)
    kinds = np.array([KINDS.index(a['kind']) for a in assets])
    valid = np.array([a['valid'] for a in assets])
    # Sufficient statistics of per-asset, per-mode placement targets. Every observed
    # instance contributes, without retaining millions of Python prop records in RAM.
    sums = np.zeros((2, n, len(MODES), 18), dtype=np.float64)
    freq = np.zeros((n, len(MODES)), dtype=np.float64)
    edges = [collections.defaultdict(float) for _ in range(2)]
    maps = count = 0
    with open(root / 'maps.jsonl', encoding='utf-8-sig') as source:
        for line in source:
            row = json.loads(line)
            mode = MODES.index(row['mode'])
            fold = int(row['holdout'])
            weight = float(row['weight'])
            maps += 1
            surf = row['texture']
            links = edges[fold]
            materials = []
            if 0 <= surf < n and valid[surf]:
                materials.append(surf)
                e = assets[surf].get('edge', -1)
                if isinstance(e, int) and 0 <= e < n and valid[e]:
                    materials.append(e)
                    links[surf, e] += weight
                freq[materials, mode] += weight
            if not row['props']:
                continue
            p = np.asarray(row['props'], dtype=np.float32)
            p = p[np.isfinite(p).all(1) & (p[:, 0]>=0) & (p[:, 0]<n) & (p[:, 3]>0) & (p[:, 4]>0)]
            p = p[valid[p[:, 0].astype(int)]]
            if not len(p):
                continue
            count += len(p)
            a = p[:, 0].astype(int)
            vals, nearest, closeness = measurements(p)
            unique, times = np.unique(a, return_counts=True)
            freq[unique, mode] += weight
            # Each map can provide hundreds of placements of a single grass file.
            # Compress the influence of repeats without ignoring their distribution.
            norm = np.zeros(max(a)+1)
            norm[unique] = weight / times**.67
            np.add.at(sums[fold, :, mode], a, np.column_stack([np.ones(len(a)), vals]) * norm[a,None])
            for i, j, strength in zip(a.tolist(), a[nearest].tolist(), closeness.tolist()):
                if i != j and strength > .02:
                    links[min(i,j), max(i,j)] += norm[i]*strength
            for i in unique.tolist():
                for j in materials:
                    links[i, j] += weight
            if len(unique) > 1:
                # Co-occurrence at map scale is weaker than a close neighbour.
                for shift in range(1, min(5, len(unique))):
                    for i, j in zip(unique.tolist(), np.roll(unique, shift).tolist()):
                        links[min(i,j),max(i,j)] += .22 * weight
    report.update(maps=maps, props=count, pairs=len(set(edges[0]) | set(edges[1])))
    print('Observations', maps, count, report['pairs'])
    if not edges[0] or not edges[1]:
        raise ValueError('No independent graphic association examples')
    pairs = []
    for links in edges:
        index = torch.tensor(list(links.keys()), dtype=torch.long, device=device)
        weights = torch.tensor(list(links.values()), dtype=torch.float32, device=device)
        pairs.append((index, weights.sqrt()))
    return torch.tensor(sums, device=device, dtype=torch.float32), pairs, freq, kinds

class Context(nn.Module):
    """Visual tower with an asset residual, metric learning and conditional placement."""
    def __init__(self, total, dim):
        super().__init__()
        self.appearance = nn.Sequential(nn.Linear(dim, 192), nn.LayerNorm(192), nn.SiLU(),
                                        nn.Linear(192, 80))
        self.residual = nn.Parameter(torch.zeros(total, 80))
        self.mode = nn.Embedding(len(MODES), 12)
        self.fit = nn.Linear(80, 48)
        self.where = nn.Sequential(nn.Linear(92, 96), nn.SiLU(), nn.Linear(96, 17), nn.Sigmoid())

    def forward(self, x, strength):
        h = self.appearance(x) + self.residual * strength
        return h, F.normalize(self.fit(h), dim=-1)

    def predict(self, h, ids):
        return self.where(torch.cat([h[ids[:, 0]], self.mode(ids[:, 1])], 1))


def refine_placement(prediction, train, ids):
    """Pool observations across modes before using mode-specific examples.
    Never read the validation fold here. Use the same rule for scoring and
    export so the placement error actually measures what reaches the editor."""
    local = train[ids[:, 0], ids[:, 1]]
    others = (train.sum(1)[ids[:, 0]] - local).clamp_min(0)
    strength = 3. / (others[:, :1] + 3.)
    prior = strength * (prediction + others[:, 1:] / 3.)
    return (local[:, 1:] + prior * 4) / (local[:, :1] + 4)


def related_codes(codes, pairs, weights):
    """Pool related asset codes using only associations in the current fold.
    Discount ubiquitous textures, which otherwise connect unrelated themes."""
    src, dst = pairs.T
    degree = torch.bincount(pairs.flatten(), minlength=len(codes)).clamp_min(1)
    def messages(left, right):
        coeff = weights / degree[right].float().sqrt()
        return torch.zeros_like(codes).index_add_(0, left, codes[right] * coeff[:, None])
    related = messages(src, dst) + messages(dst, src)
    return F.normalize(codes + .35 * F.normalize(related))


def train_context(x, sums, pair_data, kinds, report):
    device = x.device
    n = len(x)
    kind = torch.from_numpy(kinds).to(device)
    model = Context(n, x.shape[1]).to(device)
    report['contextParams'] = sum(p.numel() for p in model.parameters())
    opt = torch.optim.AdamW(model.parameters(), lr=.004)
    # Limit passes over the per-file residual. Longer runs memorise common
    # pairs at the expense of novel combinations on other terrains.
    steps = 20 if device.type == 'cuda' else 12
    batch = 8192
    for epoch in range(steps + 5):
        if epoch in (0, steps):
            if epoch:
                pairs, weights = [torch.cat(a) for a in zip(*pair_data)]
                train = sums.sum(0)
            else:
                pairs, weights = pair_data[0]
                train = sums[0]
            rows = torch.nonzero(train[:, :, 0] > 0)
            freq = torch.bincount(pairs.flatten(), minlength=n).float()
            strength = (freq / (freq+5)).sqrt()[:, None] * 5.
            # Draw plausible negatives of the same kind at a similar popularity.
            # A texture cannot 'win' simply because the other candidates are trees.
            def draw(dest):
                return noise[kind[dest, None], torch.randint(0, 100000, (len(dest), 15), device=device)]
            mass = F.one_hot(kind, 3).T.float() * freq.pow(.64)
            noise = torch.multinomial(mass + 1e-10, 100000, replacement=True)
        if epoch == steps - 5:
            opt.param_groups[0]['lr'] = .0015
        for ids in torch.randperm(len(pairs), device=device).split(batch):
            p = pairs[ids]
            a, b = torch.where(torch.rand((len(ids), 1), device=device) < .5, p, p.flip(1)).T
            wrong = draw(b)
            h, embeds = model(x, strength)
            pos = (embeds[a] * embeds[b]).sum(1, keepdim=True)
            neg = torch.einsum('ij,ikj->ik', embeds[a], embeds[wrong])
            neg.masked_fill_((wrong == b[:, None]) | (wrong == a[:, None]), -10)
            error = torch.logsumexp(torch.cat([pos, neg], 1)*12, 1) - pos[:, 0]*12
            w = weights[ids]
            link = (error*w).sum() / w.sum().clamp_min(.01)
            examples = rows[torch.randint(len(rows), (min(len(rows), 4096),), device=device)]
            counts = train[examples[:, 0], examples[:, 1]]
            pop = counts[:, :1]
            y = counts[:, 1:] / pop
            pred = model.predict(h, examples)
            loss = link + 14 * ((pred-y).square() * (pop/(pop+1)).sqrt()).mean()
            opt.zero_grad(set_to_none=True)
            loss.backward()
            opt.step()
        if epoch % 5 == 0:
            print('Scene epoch', epoch+1, '/', steps+5, round(float(loss.detach()), 5))
        if epoch == steps - 1:
            with torch.no_grad():
                h, embeds = model(x, strength)
                v = sums[1]
                observed = torch.nonzero(v[:, :, 0] > 0)
                c = v[observed[:, 0], observed[:, 1]]
                y = c[:, 1:] / c[:, :1]
                base = train.sum(0)
                naive = base[:, 1:] / base[:, :1].clamp_min(1e-6)
                poses = refine_placement(model.predict(h, observed), train, observed)
                report['placeMse'] = float((poses-y).square().mean())
                report['placeBaseline'] = float((naive[observed[:, 1]]-y).square().mean())
                # Pairwise preference against a same-kind alternative, on maps kept
                # out of training. Also isolate novel pairs to separate
                # generalization from associations that recur across families.
                a, b = pair_data[1][0].T
                # Keep the existing seeded draw and epoch count for comparisons
                # with the previous catalogue on identical map families.
                wrong = draw(b)
                ok = (wrong != b[:, None]) & (wrong != a[:, None])
                train_a, train_b = pair_data[0][0].T
                novel = ~torch.isin(a*n+b, train_a*n+train_b, assume_unique=True)
                def score(vectors):
                    # Bound the transient negatives without sampling fewer examples.
                    results = []
                    for start in range(0,len(a),8192):
                        idx = slice(start,start+8192)
                        anchors = vectors[a[idx]]
                        pos = (anchors*vectors[b[idx]]).sum(1,keepdim=True)
                        delta = pos - torch.einsum('ij,ikj->ik', anchors, vectors[wrong[idx]])
                        wins = (delta>0).float() + .5*(delta==0)
                        results.append((wins*ok[idx]).sum(1)/ok[idx].sum(1).clamp_min(1))
                    return torch.cat(results)
                learned = score(related_codes(embeds, pairs, weights))
                image = score(F.normalize(x, dim=1))
                usable = ok.any(1)
                novel &= usable
                report.update(heldPairs=len(a), heldPlacements=len(observed),
                              pairWin=float(learned[usable].mean()), imageWin=float(image[usable].mean()))
                if novel.any():
                    report.update(novelPairs=int(novel.sum()), novelWin=float(learned[novel].mean()),
                                  novelImageWin=float(image[novel].mean()))
                print('Held-out context', report)
                if report['pairWin'] <= .5:
                    raise ValueError('Context model did not beat the validation baseline')
    with torch.no_grad():
        h, embeds = model(x, strength)
        def mode_prediction(i):
            ids = torch.stack([torch.arange(n, device=device), torch.full((n,), i, device=device)], 1)
            return refine_placement(model.predict(h, ids), train, ids)
        targets = torch.stack([mode_prediction(i) for i in range(len(MODES))], 1)
    return related_codes(embeds, pairs, weights), targets


def main():
    root, target, preference = sys.argv[1:4]
    root = Path(root)
    start = time.monotonic()
    device = ('cuda' if torch.cuda.is_available() else 'cpu') if preference == 'auto' else preference
    torch.set_num_threads(4)
    np.random.seed(291221)
    torch.manual_seed(291221)
    hardware = torch.cuda.get_device_name() if device == 'cuda' else 'CPU'
    if device == 'cuda':
        torch.set_float32_matmul_precision('high')
        torch.cuda.reset_peak_memory_stats()
    print('Visual model', hardware)
    assets = json.loads((root / 'assets.json').read_text(encoding='utf-8-sig'))
    report = dict(device=device, hardware=hardware, reusedImages=False)
    z = image_features(root, assets, device, report)
    if target == 'images':
        finish_memory(report['trainingMemory'], device)
        print(report)
        return
    from semantic_vision import encode
    semantic = encode(root, assets, device, report)
    torch.manual_seed(211025)
    sums, pairs, freq, kinds = observations(root, assets, device, report)
    dim = torch.tensor([[math.log1p(a['width']), math.log1p(a['height']),
                         a['coverage']] for a in assets], device=device)
    x = torch.cat([z, standardize(dim)*2, F.one_hot(torch.tensor(kinds, device=device), 3)*3], 1)
    if semantic is not None:
        # Mix what an object depicts with its silhouette and material cues.
        # Cosine features are already normalized. Avoid whitening colour and
        # shape away or letting the extra channels dominate training.
        language = torch.as_tensor(semantic[0], device=device)
        semantic_x = F.normalize(language-language.mean(0), dim=-1)
        x = torch.cat([x, semantic_x*14], dim=1)
    relation, placement = train_context(x, sums, pairs, kinds, report)
    # Keep embeddings for every image locally, including ambiguous assets.
    with open(root / 'embeddings.tmp', 'wb') as f:
        np.savez(f, appearance=z.cpu().numpy(), relation=relation.cpu().numpy(),
                 placement=placement.cpu().numpy(), frequency=freq)
    (root / 'embeddings.tmp').replace(root / 'embeddings.npz')
    from visual_catalog import compile_catalog
    items = compile_catalog(root, assets, z, relation, freq, report)
    finish_memory(report['trainingMemory'], device)
    report.update(seconds=round(time.monotonic()-start),peakMiB=round(torch.cuda.max_memory_allocated()/2**20)
                  if device=='cuda' else 0)
    print('Completed', report)
    with open(target, 'x', encoding='utf-8') as f:
        json.dump(dict(version=1, report=report, items=items), f, allow_nan=False, separators=(',', ':'))


if __name__ == '__main__':
    main()
