"""Classify game types from geometry and gameplay. Names are never features."""
import base64
import hashlib
import torch
from torch import nn
import torch.nn.functional as F

# Append in the order of RECOGNITION_MODES.
MODES = ['ctf', 'symmetric', 'climb', 'trenchwars', 'other', 'rscs',
         'db', 'inf', 'htf', 'sniper', 'hns', 'zombie', 'rpg', 'weapon_arena', 'sports_fun', 'realistic',
         'volleyball', 'kb']
CTF, CLIMB = MODES.index('ctf'), MODES.index('climb')


def independent_rows(rows):
    """A map can occur with another filename and CRC. Keep at most one
    observation of a held-out terrain image or its reflection, and only if
    the image was absent from training. The family/author split is upstream.
    """
    seen = {r.get('geometry', r['key']) for r in rows if not r['holdout']}
    mask = []
    for row in rows:
        key = row.get('geometry', row['key'])
        mask.append(row['holdout'] and key not in seen)
        seen.add(key)
    return mask


def standardise(features, ids):
    # Calculate all feature scales on training examples only.
    fold = features[ids]
    return ((features - fold.mean(0)) / fold.std(0).clamp(min=.05)).clamp(-4, 4)


def _head(rows, centers, weights, validation, seed=211113, gameplay_only=False):
    device = centers.device
    gameplay = torch.tensor([r['gameplay'] + r.get('context', []) for r in rows],
                            dtype=torch.float32, device=device)
    if len(rows[0]['gameplay']) >= 22:
        # Presence matters separately from counts. Two bases with one spawn
        # each still support team play, while a missing objective is distinct.
        markers = (gameplay[:, 13:22] > 0).float()
        gameplay = torch.cat((gameplay, markers), 1)
    x = gameplay if gameplay_only else torch.cat((centers, gameplay), 1)
    labels = [r.get('recognitionMode', r['mode']) for r in rows]
    target = torch.tensor([MODES.index(label) for label in labels], device=device)
    known = torch.tensor([not r['unknown'] or bool(r.get('reviewedMode')) for r in rows], device=device)
    train = known if validation is None else known & ~validation
    ids = torch.where(train)[0]
    if len(ids) < 64:
        return None
    x = standardise(x, ids)
    torch.manual_seed(seed)
    head = nn.Sequential(nn.Linear(x.shape[1], 128), nn.SiLU(), nn.Dropout(.18),
                         nn.Linear(128, 64), nn.Tanh(), nn.Linear(64, len(MODES))).to(device)
    optimizer = torch.optim.AdamW(head.parameters(), lr=.002)
    priority = torch.tensor([5. if r['manual'] else 3. if r.get('reviewedMode') else 1.
                             for r in rows], device=device)
    mass = torch.bincount(target[ids], weights[ids], minlength=len(MODES)).clamp(min=1)
    weight = weights * priority * (mass.max() / mass[target]).sqrt()
    # The catch-all class contains both true nonstandard modes and weak
    # source assignments. Its noisy labels must not outweigh inspected maps.
    weak_other = (target == MODES.index('other')) & (priority == 1)
    weight = torch.where(weak_other, .65 * weight, weight)
    for _ in range(35):
        for batch in ids[torch.randperm(len(ids), device=device)].split(384):
            logits = head(x[batch])
            losses = F.cross_entropy(logits, target[batch], label_smoothing=.04, reduction='none')
            loss = (losses * weight[batch]).mean()
            optimizer.zero_grad(set_to_none=True)
            loss.backward()
            optimizer.step()
    head.eval()
    with torch.no_grad():
        embedding = head[:-1](x)
        # A rare manual class may have no examples in this fold. Never
        # suggest a class from random logits / label smoothing alone.
        seen = torch.bincount(target[ids], minlength=len(MODES)) > 0
        probabilities = (head[-1](embedding) / 1.25).masked_fill(~seen, -torch.inf).softmax(1)

    # Names and hazard thresholds are noisy for this pair in particular.
    # Learn a second opinion exclusively from inspected and user-labelled
    # examples. Other classes retain exactly their original probability.
    inspected = torch.tensor([bool(r['manual'] or r.get('reviewedMode')) for r in rows], device=device)
    trusted = train & inspected & ((target == CTF) | (target == CLIMB))
    pair = torch.where(trusted)[0]
    if min(int((target[pair] == mode).sum()) for mode in (CTF, CLIMB)) >= 15:
        inputs = standardise(gameplay, pair)
        model = nn.Sequential(nn.Linear(inputs.shape[1], 32), nn.SiLU(), nn.Dropout(.2),
                              nn.Linear(32, 2)).to(device)
        optimizer = torch.optim.AdamW(model.parameters(), lr=.007)
        y = (target[pair] == CLIMB).long()
        scale = weights[pair] * priority[pair]
        scale = scale / torch.bincount(y, scale, minlength=2)[y].clamp(min=1e-6)
        for _ in range(65):
            loss = F.cross_entropy(model(inputs[pair]), y, label_smoothing=.05, reduction='none')
            optimizer.zero_grad(set_to_none=True)
            (loss * scale).sum().backward()
            optimizer.step()
        model.eval()
        with torch.no_grad():
            opinion = (model(inputs) / 1.25).softmax(1)
            existing = probabilities[:, [CTF, CLIMB]]
            confidence = (opinion[:, 0] - opinion[:, 1]).abs().unsqueeze(1)
            probabilities[:, [CTF, CLIMB]] = existing.lerp(
                opinion * existing.sum(1, keepdim=True), .7 * confidence)
        print('Inspected CTF/Climb training maps', len(pair))
    return probabilities, embedding, known, target


def classify(rows, centers, weights, validation):
    base = _head(rows, centers, weights, validation)
    if base is None:
        return None
    # A gameplay-only opinion is independent of the VAE noise and flips.
    # Average the posteriors, keeping the full geometry code for neighbours.
    auxiliary = _head(rows, centers, weights, validation, seed=37033, gameplay_only=True)
    return (base[0].lerp(auxiliary[0], .45), *base[1:])


def agreement(predicted, truth, mask):
    correct = (predicted == truth) & mask
    return {name: [int((correct & (truth == i)).sum()), int((mask & (truth == i)).sum())]
            for i, name in enumerate(MODES)}


def evaluation_rows(rows, predicted, truth, mask):
    """Keep content identities, never local file names or paths. The source key is
    the CRC/length pair used for the family split and review lookup. A terrain hash
    would merge maps with the same ground but different starts and objectives."""
    data = zip(torch.where(mask)[0].tolist(), predicted[mask].tolist(), truth[mask].tolist())
    return [{'id': hashlib.sha256(rows[i]['key'].encode('utf-8')).hexdigest(),
             'actual': MODES[label], 'predicted': MODES[guess]}
            for i, guess, label in data]


def train_recognizer(rows, centers, weights, validation=None, evaluation=None):
    device = centers.device
    result = classify(rows, centers, weights, validation)
    if result is None:
        return None
    scores, embedding, known, target = result
    if validation is not None:
        independent = validation & torch.tensor(independent_rows(rows), device=device)
        print('Independent classification rasters', int(independent.sum()), 'of', int(validation.sum()))
        audited = torch.tensor([MODES.index(r['evaluation']) if r.get('evaluation') else -1
                                for r in rows], device=device)
        human = independent & (audited >= 0)
        predicted = scores.argmax(1)
        print('Remaining errors on visual review', [
            (rows[i]['key'], MODES[int(audited[i])], MODES[int(predicted[i])])
            for i in torch.where(human & (predicted != audited))[0].tolist()
        ])
        metrics = agreement(predicted, target, independent & known)
        print('Mode agreement on independent visual review', agreement(predicted, audited, human))
        print('Mode agreement on held-out labels', metrics)
        if evaluation is not None:
            # Only predictions made before the final all-family training passes
            # belong here. The weak source set overlaps the other two sets and
            # must be reported separately, never pooled for a single accuracy.
            owner = torch.tensor([r['manual'] for r in rows], device=device)
            evaluation.update(
                rows=evaluation_rows(rows, predicted, audited, human & ~owner),
                rowsWeak=evaluation_rows(rows, predicted, target, independent & known),
                rowsOwner=evaluation_rows(rows, predicted, target, independent & known & owner))
        return metrics
    vectors = (F.normalize(embedding - embedding.mean(0)) * 127).round().to(torch.int8).cpu().numpy()
    probabilities = scores.cpu().tolist()
    items = {r['key']: [[round(p, 6) for p in prob], base64.b64encode(code.tobytes()).decode('ascii')]
             for r, prob, code in zip(rows, probabilities, vectors)}
    return dict(version=3, modes=MODES, items=items)
