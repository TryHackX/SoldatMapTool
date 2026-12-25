"""Connect local art recognition to learned palettes and attachment points."""
import collections
import hashlib
import json
import re
import sys
from pathlib import Path
import numpy as np
import torch
import torch.nn.functional as F

from semantic_vision import PROMPTS
from visual_expansion import BIOMES, load_embeddings, packed, report_known
from visual_catalog import HINTS, THEMES
from scenery_descriptions import read_hints, mount_hint

SPECIAL = {'lettering','sprite','symbol','scene','weapon','remains','animal','decal','aircraft'}
# Semantic labels remain separate from mounting roles. A beam mounts differently
# from a bush, even if both occupy the same authored rectangle on screen.
MOUNT = {'light':'landmark', 'surface':'panel', 'wall':'panel', 'beam':'girder',
         'bridge':'girder', 'water':'panel', 'landscape':'panorama', 'sign':'landmark',
         'mask':'panel', **{r:'supply' for r in SPECIAL},'vehicle':'base','aircraft':'cloud',
         'machine':'landmark','furniture':'supply','cable':'vine','decal':'panel','door':'panel'}
MANUAL = re.compile(r'(?:^|[_-])by[_-]|copyright|watermark|swast|font|logo|credits|banner|nazi|blood|naked|sex|porn|gore|deadbody|hentai|nude|corpse|bodypart|penis|zombie|(?:^|_)gib_|mario|kirby|sonic|pokemon')
FILE = re.compile(r'[^\\/:*?"<>|\x00-\x1f]+\.(?:png|bmp|jpg|gif|tga|jpeg)', re.I)


def supported(a):
    name = a['name']
    try:
        name.encode('cp1250')
    except UnicodeError:
        return False
    return (a['valid'] and not a.get('wrongExtension') and not a.get('trailingData')
            and 0 < a['size'] <= 64*1024**2 and 0 < a['width'] <= 8192 and 0 < a['height'] <= 8192
            and len(name) <= (24 if a['kind']=='texture' else 50) and name == name.strip()
            and FILE.fullmatch(name) is not None)


def verified_art(assets,raw):
    """Local reference labels are bound to content and aspect, never filenames."""
    manifest={}
    path=Path(__file__).with_name('reviewed_scenery.tsv')
    for line in path.read_text('utf8').splitlines():
        if not line or line.startswith('#'):
            continue
        sha,w,h,label,role,usage=line.split('\t')
        key=(sha,int(w),int(h))
        if key in manifest or label not in PROMPTS or usage not in ('manual','auto'):
            raise ValueError('Invalid reviewed artwork')
        manifest[key]=(label,role,usage=='manual')
    matches={}
    found=set()
    for i,a in enumerate(assets):
        if a['kind']=='scenery' and supported(a):
            key=(hashlib.sha256(raw[i].tobytes()).hexdigest(),a['width'],a['height'])
            if key in manifest:
                matches[i]=manifest[key]
                found.add(key)
    report_known(path,len(found),len(manifest))
    return matches


def role_transfer(features, targets, device):
    """Fit a local visual classifier with stock and reviewed examples.
    Evaluate on held-out image families before using all labels. Do not
    propagate a closed-set class into unrelated open-set graphics."""
    if len(targets)<20:
        return {},{}
    labels = sorted(set(targets.values()))
    ids = list(targets)
    torch.manual_seed(9343)
    raw = torch.as_tensor(features,dtype=torch.float32,device=device)
    y = torch.tensor([labels.index(targets[i]) for i in ids],device=device)
    # Deduplicate identical views across splits.
    folds = [hashlib.sha256(features[i].tobytes()).digest()[0]%5 for i in ids]
    mask = torch.tensor(folds,device=device)!=0
    if not mask.any() or mask.all():
        return {},{}
    # The centre of the validated classifier comes from its training views alone. Held views and the
    # rest of the catalogue must not move the vectors it learns from, or the score measures a
    # classifier that has seen the pictures it is tested on.
    picked = raw[ids]
    inputs = F.normalize(picked-picked[mask].mean(0))
    def fit(a,b):
        model = torch.nn.Linear(a.shape[1],len(labels)).to(device)
        opt = torch.optim.AdamW(model.parameters(),lr=.04)
        for _ in range(100):
            loss = F.cross_entropy(model(a), b, label_smoothing=.04)
            opt.zero_grad(set_to_none=True)
            loss.backward()
            opt.step()
        return model
    model=fit(inputs[mask],y[mask])
    with torch.no_grad():
        matches=int((model(inputs[~mask]).argmax(1)==y[~mask]).sum())
    report=dict(labels=len(ids),held=int((~mask).sum()),matches=matches)
    # Reported: the classifier that labels the catalogue is fitted on everything, centre included.
    x = F.normalize(raw-raw.mean(0))
    model=fit(x[ids],y)
    with torch.no_grad():
        prob,label=model(x).softmax(1).max(1)
    return {i:(labels[l],v) for i,(l,v) in enumerate(zip(label.tolist(),prob.tolist()))},report


def mounting(a, key, label, predicted, rgba):
    """Detect sheets of detached sprites and flat-bottomed background cutouts."""
    mask=rgba[:,:,3]>32
    columns=mask.any(axis=0)
    spans=np.diff(np.where(np.diff(np.r_[False,columns,False]))[0].reshape(-1,2),axis=1)
    detached=(spans>=5).sum()>1 and (np.diff(np.where(columns)[0])>=4).any()
    if (detached and label in ('tree','canopy','base','landmark','bush') or
            max(a['width'],a['height'])>=3000 and a['coverage']<.22 or
            label=='cloud' and re.search(r'plane|aircraft|ship|wing',key)):
        return label, True
    if label in ('tree','canopy','bush','landmark','base','shadow','cloud','landscape'):
        if re.search(r'cityscape|skyline|backdrop|background|(?:^|_)bg\d*(?:-|_|$)',key):
            return 'landscape',False
        if predicted=='landscape' and (label=='canopy' or a['width']>1.8*a['height']):
            return 'landscape',False
        if label in ('tree','canopy') and (predicted in ('wall','ladder','beam','bridge','light','base') or
                                           re.search(r'building|factory',key)):
            return 'landmark',False
        # Wide cutouts with a filled baseline need support under both corners.
        rows=np.where(mask.any(axis=1))[0]
        if label in ('tree','canopy') and rows.size and mask[max(0,rows[-1]-2):rows[-1]+1].mean()>.78:
            return ('landscape' if a['width']>1.25*a['height'] else 'landmark'),False
    return label,False


def infer(a,key,label,score,prior,profile,spread):
    hint=next((role for role,pattern in HINTS if re.search(pattern,key)),None)
    local,certainty = prior or (None,0)
    w,h=a['width'],a['height']
    ratio = w/h
    solid = a['coverage']>.96
    hand = bool(MANUAL.search(key)) or a['coverage']<.001
    if re.search(r'(?:^|[_-])(?:body\d+|raato\d*|carcass\d*|torture\w*)$',key):
        label='remains'
    elif label in SPECIAL and score>1.3:
        hand=True
    elif local and certainty>.84 and (not solid or local in ['base','supply']):
        label=local
    elif hint and (score<1.6 or label in ['light','shadow','ladder','mask','wall']):
        label=hint
    if label in SPECIAL:
        hand=True
    if label=='sign' and not re.search(r'arrow|sign|flag',key):
        hand=True
    if label=='ladder' and (ratio>.85 or solid):
        label='beam' if ratio>2.25 else 'wall'
    if label in ['shadow','glow','mask'] and (solid or spread>38):
        label='surface' if solid else ('beam' if ratio>2.1 else 'rock')
    if solid and label not in SPECIAL|{'wall','surface','bridge','beam','water','landscape','sign','door'}:
        label='surface'
    if label=='cloud' and (ratio<1.25 or solid or a['coverage']>.79):
        label='shadow'
    if label in ('sun','moon') and (ratio<.72 or ratio>1.4 or score<1.1):
        label='glow'
    if label=='landscape' and not solid:
        label='canopy'
    if label=='light' and ratio>1.35:
        label='beam'
    if label in ('grass','rock','bush') and profile[3]>.58 and profile[2]<.2 and not solid:
        label='vine'
    return label, MOUNT.get(label,label), hand


def extend(root,model,extra):
    if not model['report'].get('semantic'):
        return
    assets=json.loads((root/'assets.json').read_text('utf-8-sig'))
    hints = read_hints(root, assets)
    from semantic_vision import FEATURES
    with np.load(root/FEATURES,allow_pickle=False) as archive:
        meaning, logits, themes = [archive[k] for k in ('embeddings','roles','themes')]
    if logits.shape!=(len(assets),len(PROMPTS)):
        raise ValueError('Recognition classes changed. Run full visual training to refresh the image cache.')
    device=model['report']['device']
    if device=='cuda' and not torch.cuda.is_available():
        device='cpu'
    n=len(assets)
    _,_,code,pose,freq=load_embeddings(root,n)
    raw=np.memmap(root/'images.bin',dtype=np.uint8,mode='r',shape=(n,64,64,4))
    inventory={(a['kind'],a['name']):i for i,a in enumerate(assets)}
    base={inventory['scenery' if row.get('roles') else 'texture',row['name']]:row for row in model['items']+extra}
    targets={i:a['roles'][0]['role'] for i,a in base.items() if a.get('roles') and a.get('origin')!='vision'}
    inspected=verified_art(assets,raw)
    targets.update({i:label for i,(label,_,_) in inspected.items()})
    neighbors,metrics=role_transfer(meaning,targets,device)
    names=list(PROMPTS)
    order=(-logits).argsort(1)
    catalogs=collections.Counter()
    audit=[]
    edge_names=set()
    for i,a in enumerate(assets):
        if a['kind']=='edge' or not supported(a):
            continue
        name=a['name']
        key=re.sub(r'_[a-z0-9]{13}$','',name.lower().rsplit('.',1)[0].removeprefix('s_'))
        texture=a['kind']=='texture'
        fresh=i not in base
        colors=raw[i,:,:,:3][raw[i,:,:,3]>32]
        rgb=colors.mean(0).round().astype(int).tolist() if len(colors) else [0]*3
        lum=colors @ np.array([.25,.62,.13])
        spread=float(lum.std()) if len(lum) else 0
        score=themes[i].copy()*.13
        for bi,regex in enumerate(THEMES.values()):
            if re.search(regex,key):
                score[bi]+=.68
        row=base.get(i) or dict(name=name,width=a['width'],height=a['height'],size=a['size'],mtime=a['mtimeMs'],
            rgb=rgb,code=packed(code[i]),counts=np.round(freq[i],3).tolist(),origin='semantic')
        if texture:
            # Some packs include emblems, lettering and even whole screenshots
            # as terrain textures. Preserve access through explicit selection.
            row['label']=names[order[i,0]]
            if row['label'] in SPECIAL|{'sign'}:
                row['manual']=True
            else:
                row.pop('manual',None)
            if fresh:
                model['items'].append(row)
            j=a.get('edge')
            if j is not None and supported(assets[j]):
                e=assets[j]
                # The renderer extrudes by the original edge height. Some
                # legacy packs have a whole terrain tile in the edge folder.
                if e['height']>24:
                    row['manual']=True
                row['edge']=dict(name=e['name'],size=e['size'],mtime=e['mtimeMs'],code=packed(code[j]))
                edge_names.add(e['name'])
            continue
        b,c=order[i,:2]
        margin=float(logits[i,b]-logits[i,c])
        predicted=names[b]
        profile=np.average(pose[i]/255,axis=0,weights=freq[i]+.01)
        label,role,hand=infer(a,key,predicted,margin,neighbors.get(i),profile,spread)
        if fresh:
            row.update(roles=[dict(biome=BIOMES[int(score.argmax())],role=role)],
                       footX=a['footX'],footY=a['footY'])
            extra.append(row)
        else:
            role=row['roles'][0]['role']
            label=role
            hand=bool(MANUAL.search(key))
        adjusted,sheet=mounting(a,key,label,predicted,raw[i])
        if adjusted!=label:
            label=adjusted
            role=MOUNT.get(label,label)
            # Keep reviewed roles intact for repeatable catalogue expansion.
            if fresh:
                row['roles'][0]['role']=role
            else:
                row['mount']=role
        else:
            row.pop('mount',None)
        hand=hand or sheet
        if i in inspected:
            label,role,hand=inspected[i]
            row['mount']=role
            row['inspected']=True
            if fresh:
                row['roles'][0]['role']=role
        hint = hints.get(i)
        if hint and i not in inspected and (fresh or row.get('origin') in ('vision','semantic')):
            suggested = mount_hint(hint, role)
            if suggested != role:
                role = row['mount'] = suggested
        if hint and hint.get('unsuitable'):
            hand = True
        row['label']=label
        if hand:
            row['manual']=True
        else:
            row.pop('manual',None)
        catalogs[label]+=1
        audit.append([name,predicted,label,role,round(margin,3),float(freq[i].sum()),hand])
    s=model['report']['semantic']
    s['inspected']=len(inspected)
    s.update(classes=dict(catalogs),manual=sum(row[-1] for row in audit),recognized=len(audit),
             local=metrics,pairedEdges=len(edge_names))
    r=model['report']
    r['eligible']=[sum(bool(x.get('roles')) for x in model['items']),
                   sum(not x.get('roles') for x in model['items']),
                   sum(bool(x.get('edge')) for x in model['items'])]
    print('Semantic catalog',s)
    (root/'semantic-labels.json').write_text(json.dumps(audit,ensure_ascii=False),'utf-8')


if __name__=='__main__':
    root,source,target=map(Path,sys.argv[1:4])
    model=json.loads(source.read_text('utf8'))
    extra=json.loads(target.read_text('utf8'))
    torch.set_num_threads(4)
    extend(root,model,extra)
    source.write_text(json.dumps(model,separators=(',',':'),allow_nan=False),'utf8')
    target.write_text(json.dumps(extra,separators=(',',':'),allow_nan=False),'utf8')
