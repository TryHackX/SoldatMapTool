"""Content suggestions learn from reviewed artwork without using generator heuristics as truth."""
from collections import defaultdict
import hashlib

import torch
from torch.nn import functional as F

from semantic_vision import PROMPTS


def family(rgba):
    """The same visible thumbnail, flipped horizontally or renamed, stays in one fold."""
    visible = rgba.copy()
    visible[visible[:, :, 3] == 0] = 0
    return hashlib.sha256(min(visible.tobytes(), visible[:, ::-1].tobytes())).hexdigest()


def classify(features, prior, train, truth, test):
    """Fit a linear correction to frozen language scores. No labels or features
    of the held-out images enter fitting or centering. The deployed predictor
    uses the same procedure with every trusted label."""
    if len(train) < 2:
        return prior[test]
    x = features[train]
    mean = x.mean(0)
    x = F.normalize(x - mean)
    labels = truth[train]
    baseline = prior[train]
    weights = x.new_zeros((x.size(1), prior.size(1)), requires_grad=True)
    optimizer = torch.optim.AdamW([weights], lr=.045)
    for _ in range(60):
        optimizer.zero_grad(set_to_none=True)
        loss = F.cross_entropy(baseline + x @ weights, labels, label_smoothing=.035)
        loss.backward()
        optimizer.step()
    with torch.no_grad():
        # A nearby inspected silhouette can be more informative than a global
        # linear head. A diffuse neighbourhood has little effect. Limit the
        # scratch matrix when the user has annotated thousands of graphics.
        onehot = F.one_hot(labels, prior.size(1)).float()
        def score(ids):
            query = F.normalize(features[ids] - mean)
            votes = F.softmax(14 * (query @ x.T), dim=1) @ onehot
            return prior[ids] + query @ weights + 2 * votes
        return torch.cat([score(ids) for ids in test.split(512)])


def recognize(raw, ids, inspected, human, excluded, embeddings, logits, device, hints=None):
    """Return display-only suggestions plus out-of-fold predictions for the history.
    Roles from filenames, catalogue filtering and earlier AI suggestions are
    deliberately absent. A conflicting family has no ground truth."""
    semantic = logits is not None
    version = 'scenery-v1' if semantic else 'scenery-appearance-v1'
    evaluation = dict(version=version, rows=[], rowsOwner=[])
    if not ids:
        return {}, evaluation
    classes = list(PROMPTS)
    groups = {i:family(raw[i]) for i in ids.values()}
    expert, audit = defaultdict(set), defaultdict(set)
    for i, key in groups.items():
        if i in excluded:
            continue
        if i in human:
            if human[i] in PROMPTS:
                expert[key].add(human[i])
        elif i in inspected and inspected[i] in PROMPTS:
            audit[key].add(inspected[i])
    # Choose representatives by filename, never by label or review order.
    by_group = {groups[i]:i for _,i in sorted(ids.items(), reverse=True)}
    targets = {}
    for key in sorted(by_group):
        labels = expert.get(key) or audit.get(key)
        if labels and len(labels) == 1:
            targets[by_group[key]] = next(iter(labels))
    if not semantic and (len(targets) < 20 or len(set(targets.values())) < 2):
        return {}, evaluation

    x = torch.as_tensor(embeddings, device=device, dtype=torch.float32)
    if hints is not None:
        x = torch.cat((F.normalize(x), torch.as_tensor(hints, device=device, dtype=torch.float32)), dim=1)
    if semantic:
        values = torch.as_tensor(logits, device=device, dtype=torch.float32)
        if values.shape != (len(raw),len(classes)) or not torch.isfinite(values).all():
            raise ValueError('Invalid semantic scores')
        prior = (values-values.mean(1,keepdim=True))*.72
    else:
        prior = x.new_zeros((len(raw),len(classes)))
    idx = lambda rows:torch.tensor(list(rows),dtype=torch.long,device=device)
    y = idx(classes.index(targets[i]) if i in targets else -1 for i in range(len(raw)))
    folds = {i:int(groups[i][:8],16)%5 for i in targets}
    for fold in range(5):
        test = [i for i in targets if folds[i]==fold]
        if not test:
            continue
        train = idx(i for i in targets if folds[i]!=fold)
        if not semantic and len(train)<2:
            continue
        predictions = classify(x,prior,train,y,idx(test)).argmax(1).tolist()
        for i,k in zip(test,predictions):
            row = dict(id=groups[i],actual=targets[i],predicted=classes[k])
            evaluation['rows'].append(row)
            if groups[i] in expert:
                evaluation['rowsOwner'].append(row)

    # Export top-two softmax weights, not a calibrated probability of correctness.
    scores = classify(x,prior,idx(targets),y,idx(ids.values())).softmax(1)
    if not torch.isfinite(scores).all():
        raise ValueError('Invalid content predictor')
    top = scores.topk(2,dim=1)
    suggestions = {}
    for (name,i),(a,b),(p,q) in zip(ids.items(),top.indices.tolist(),top.values.tolist()):
        suggestions[name] = dict(id=groups[i],first=classes[a],second=classes[b],
                                 top=round(p,6),next=round(q,6))
    return suggestions, evaluation
