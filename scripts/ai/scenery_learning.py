"""Learn which local corrections generalize. No model predictions become training labels."""
import hashlib
import json
from pathlib import Path
import sys
import numpy as np
import torch
from torch.nn import functional as F

from visual_expansion import load_embeddings


def nearest(x, queries, candidates, k):
    """Bound similarity memory even when the whole catalogue has been reviewed."""
    count = min(k, len(candidates))
    left, right = [], []
    for q in queries.split(256):
        score = x[q] @ x[candidates].T
        score.masked_fill_(q[:,None] == candidates[None,:], -2.)
        best = score.topk(count, dim=1)
        keep = best.values > -1.5
        left.append(q[:,None].expand_as(best.indices)[keep])
        right.append(candidates[best.indices[keep]])
    return torch.cat(left), torch.cat(right)


def fit_metric(features, labels, left, right, expert):
    """Fit a small pair classifier using reviewed anchors and trusted seed roles."""
    x = features(left,right)
    y = (labels[left] == labels[right]).float()
    if y.sum() < 12 or (1-y).sum() < 12:
        return None
    torch.manual_seed(297)
    scorer = torch.nn.Sequential(torch.nn.Linear(x.size(1),16),torch.nn.SiLU(),torch.nn.Linear(16,1)).to(x.device)
    opt = torch.optim.AdamW(scorer.parameters(),lr=.04)
    weight = torch.where(expert[left] | expert[right],4.,1.)
    for _ in range(90):
        opt.zero_grad(set_to_none=True)
        loss = F.binary_cross_entropy_with_logits(scorer(x).flatten(),y,weight=weight)
        loss.backward()
        opt.step()
    return scorer.eval()


def train(root, rows, reviews, device, use_semantic, recognition=None):
    assets = json.loads((root/'assets.json').read_text('utf-8-sig'))
    lookup = {a['name']:i for i,a in enumerate(assets) if a['kind']=='scenery'}
    ids = {row['name']:lookup[row['name']] for row in rows}
    idx = lambda values:torch.as_tensor(list(values),device=device,dtype=torch.long)
    n = len(assets)
    image,context,_,_,_ = load_embeddings(root,n)
    for row in rows:
        a = assets[ids[row['name']]]
        if row['mtime']!=a['mtimeMs'] or row['size']!=a['size']:
            raise ValueError('Scenery metadata changed during training')
    if use_semantic:
        from semantic_vision import FEATURES, WIDTH
        with np.load(root/FEATURES,allow_pickle=False) as archive:
            semantic = archive['embeddings'].astype('float32')
            logits = archive['roles']
        if semantic.shape!=(n,WIDTH) or not np.isfinite(semantic).all():
            raise ValueError('Incomplete semantic descriptors')
    else:
        semantic = image
        logits = None
    tensor = lambda x:torch.as_tensor(x,device=device,dtype=torch.float32)
    candidates=idx(ids.values())
    def centered(x):
        return F.normalize(x-x[candidates].mean(0))
    vision = centered(tensor(semantic))
    appearance = centered(tensor(image))
    relation = centered(tensor(context))
    raw = np.memmap(root/'images.bin',dtype=np.uint8,mode='r',shape=(n,64,64,4))
    alpha = np.empty((n,16,16),dtype=np.float32)
    for i in range(0,n,512):
        alpha[i:i+512] = raw[i:i+512,:,:,3].reshape(-1,16,4,16,4).mean(axis=(2,4))/255
    shape = F.normalize(tensor(alpha.reshape(n,-1)))
    aspect = tensor([max(1,a.get('width',1))/max(1,a.get('height',1)) for a in assets]).log()
    coverage = tensor([a.get('coverage',0) for a in assets])
    # Full-colour semantic match dominates retrieval. Compare silhouettes,
    # learned neighbourhood, size and alpha separately before transferring.
    x=F.normalize(torch.cat((vision,appearance*.48,shape*.48),dim=1))
    def features(i,j):
        cos=lambda data:(data[i]*data[j]).sum(1)
        return torch.stack([cos(vision),cos(appearance),cos(relation),cos(shape),
                            (aspect[i]-aspect[j]).abs().neg().exp(),1-(coverage[i]-coverage[j]).abs()],dim=1)
    examples = {r['name']:r for r in reviews if r['name'] in ids
        and r['size']==assets[ids[r['name']]]['size'] and r['mtime']==assets[ids[r['name']]]['mtimeMs']}
    if recognition is not None:
        from scenery_recognition import recognize
        from semantic_catalog import verified_art
        inspected = {i:label for i,(label,_,_) in verified_art(assets,raw).items()}
        contents = {ids[name]:r['review']['label'] for name,r in examples.items() if r['review']['usage']!='exclude'}
        excluded = {ids[name] for name,r in examples.items() if r['review']['usage']=='exclude'}
        from scenery_descriptions import read_hints, feature_hints
        hints = feature_hints(read_hints(root, assets), len(assets))
        suggestions, evaluation = recognize(raw, ids, inspected, contents, excluded, semantic, logits, device, hints)
        recognition.update(suggestions=suggestions,evaluation=evaluation)
        check = evaluation['rows']
        print('Scenery content',len(suggestions),'held-out hits',
              sum(r['actual']==r['predicted'] for r in check),'/',len(check),'owner',len(evaluation['rowsOwner']))
    seeds, human, families = {}, {}, {}
    for row in rows:
        name=row['name']
        i=ids[name]
        r=examples.get(name)
        if r and r['review']['usage']!='exclude':
            human[i]=r
            seeds[i]=r['review']['mount']
        elif not r and (row.get('inspected') or row.get('origin') in ('stock','hint')) and not row.get('manual'):
            seeds[i]=row.get('mount',row['roles'][0]['role'])
        if i in seeds:
            families[i]=hashlib.sha256(raw[i].tobytes()).digest()[0]%5
    info=dict(reviewed=len(examples),examples=len(human),anchors=len(seeds),device=str(device))
    if not seeds:
        return [],info
    keys=sorted(set(seeds.values()))
    labels=idx(keys.index(seeds[i]) if i in seeds else -1 for i in range(n))
    expert=torch.zeros(n,device=device,dtype=torch.bool)
    expert[idx(human)]=True
    def fit(keys):
        left,right=nearest(x,keys,keys,12)
        return fit_metric(features,labels,left,right,expert)
    pool=idx(i for i in seeds if families[i])
    held=idx(i for i in seeds if not families[i])
    if len(held)>0 and len(pool)>12:
        metric=fit(pool)
        if metric is not None:
            with torch.no_grad():
                l,r=nearest(x,held,pool,1)
                f=features(l,r)
                accept=(metric(f).flatten().sigmoid()>=.93)&(f[:,0]>=.71)&(f[:,4]>.58)
                info.update(held=len(held),accepted=int(accept.sum()),
                            agreed=int(((labels[l]==labels[r])&accept).sum()))
    result=[]
    # Fit the deployable metric on all seed rows only after the hold-out audit.
    metric=fit(idx(seeds)) if len(seeds)>1 else None
    if not human:
        return result,info
    reviewed={ids[name] for name in examples}
    remaining=idx(i for i in ids.values() if i not in reviewed)
    if not len(remaining):
        return result,info
    proposals={}
    with torch.no_grad():
        for subset in idx(human).split(256):
            left,right=nearest(x,subset,remaining,24)
            f=features(left,right)
            prob=metric(f).flatten().sigmoid() if metric is not None else f[:,0]
            # Close copies can still be learned when only one label is available.
            duplicate=(f[:,0]>=.985)&(f[:,1]>=.97)&(f[:,3]>=.97)&(f[:,4]>=.975)&(f[:,5]>=.955)
            accept=duplicate|((prob>=.93)&(f[:,0]>=.71)&(f[:,4]>.58)&(f[:,3]>.34))
            rank=(f[:,0]*.56+f[:,3]*.16+f[:,4]*.1+torch.where(duplicate,1.,prob)*.18).clamp(0,1)
            for i,j,score in zip(left[accept].tolist(),right[accept].tolist(),rank[accept].tolist()):
                proposals.setdefault(j,[]).append((score,i))
    for j,matches in proposals.items():
        matches.sort(reverse=True)
        score,i=matches[0]
        if any(seeds[other]!=seeds[i] and score-alt<.055 for alt,other in matches[1:]):
            continue
        result.append({'from':human[i]['name'],'target':assets[j]['name'],
            'fingerprint':human[i]['fingerprint'],'confidence':round(score,5)})
    return result,info


def main():
    root,primary,extra,feedback=map(Path,sys.argv[1:5])
    model=json.loads(primary.read_text('utf8'))
    rows=[r for r in model['items'] if r.get('roles')]+json.loads(extra.read_text('utf8'))
    examples=json.loads(feedback.read_text('utf8'))
    device=model['report']['device']
    if device=='cuda' and not torch.cuda.is_available():
        device='cpu'
    torch.set_num_threads(4)
    recognition = {}
    lessons,report=train(root,rows,examples,device,model['report'].get('semantic'),recognition)
    print('Scenery feedback',report,'transfers',len(lessons))
    feedback.write_text(json.dumps(dict(lessons=lessons,report=report,**recognition),allow_nan=False),'utf8')


if __name__=='__main__':
    main()
