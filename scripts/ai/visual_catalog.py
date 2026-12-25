"""Compile learned descriptors for the local browser. All eligible assets remain selectable."""
import base64
import collections
import json
import re
import numpy as np
import torch
import torch.nn.functional as F

BIOMES = ['forest', 'jungle', 'desert', 'winter', 'industrial']
# Class names are seeds. They disambiguate e.g. a distant tree and a similar
# opaque silhouette that actually represents lettering on a map.
HINTS = [
    ('vine', r'vine|liana|stalact|icicle'),
    ('supply', r'crate|barrel|sandbag|ammobox|woodbox|supply'),
    ('base', r'bunker|barricad|container|trenches|pillbox'),
    ('fence', r'fenc|barbwire|railing|barbed'),
    ('landmark', r'ruin|pilla?r|lamp|lighthouse|statue|lantern|pylon|chimney|watertower|windmill|cabin|watchtower'),
    ('tree', r'tree|pine|palm|spruce|cactus|oak|conifer|birch|willow|fir\d|building|skyscrap|factory'),
    ('bush', r'bush|shrub|fern|flower|foliage|bramble|thicket|reed|mushroom|plant'),
    ('grass', r'grass|weed|tuft'),
    ('rock', r'rock|stone|boulder|rubble|pebble|stump|logpile'),
    ('cloud', r'cloud|clouds'),
]
REJECT = re.compile(r'logo|text|title|sign|flag|font|advert|banner|screen|backgr|skybox|portrait|arrow|letter|watermark|blood|nude|corpse|deadbody|human|gore|zombie|bodypart|sex|naked|penis|porn|headshot|mario|kirby|sonic|pokemon')
THEMES = dict(forest='tree|forest|pine|wood|moss', jungle='tropic|palm|jungle|banana|vine|liana|ruin',
              desert='cactus|desert|dune|sand|dry', winter='snow|winter|frost|ice|dead(tree|wood)|icicle|spruce',
              industrial='urban|build|concrete|iron|metal|factory|skyscrap|steel|city|rust|trench|industrial|barbwire|barbed|tw_')


def packed(x):
    return base64.b64encode(x.tobytes()).decode('ascii')


def compile_catalog(root, assets, z, relation, freq, report):
    raw = np.memmap(root / 'images.bin', dtype=np.uint8, mode='c', shape=(len(assets), 64, 64, 4))
    valid = [i for i,a in enumerate(assets) if a.get('roles') and a['valid']]
    if not valid:
        # A completely custom game folder may have no stock asset at all.
        # Named assets are still useful and can bootstrap visual neighbours.
        valid = [i for i,a in enumerate(assets) if a['kind']=='scenery' and a['valid']][:1]
    normal = F.normalize(z, dim=-1)
    affinity = normal @ normal[valid].T
    mates = relation @ relation[valid].T
    quality, indices = affinity.topk(min(6, len(valid)))
    quality, indices = quality.cpu().numpy(), indices.cpu().numpy()
    biome = []
    for name in BIOMES:
        ids = [j for j,i in enumerate(valid) if any(t['biome']==name and
               t['role'] in ['tree','bush','grass','canopy','landmark','vine'] for t in assets[i].get('roles', []))]
        if not ids:
            biome.append(torch.zeros(len(assets), device=z.device))
            continue
        def nearest(s):
            return s[:, ids].topk(min(6,len(ids))).values.mean(1)
        biome.append(.6*nearest(affinity) + .4*nearest(mates))
    theme = torch.stack(biome, 1).cpu().numpy()
    rel = (relation*127).round().clamp(-127,127).to(torch.int8).cpu().numpy()
    features = collections.Counter()
    seen = set()
    items = []
    usage = freq.sum(1)
    order = np.argsort(-usage, kind='stable')
    for idx in order.tolist():
        a = assets[idx]
        name = a['name']
        if not a['valid'] or a.get('wrongExtension') or a.get('trailingData') or a['kind']=='edge':
            continue
        texture = a['kind']=='texture'
        if len(name) > (24 if texture else 50) or not re.fullmatch(r'[a-z0-9_ .()+!@#-]+\.(?:png|bmp)', name, re.I):
            continue
        key = re.sub(r'_[a-z0-9]{13}$','',name.lower().rsplit('.',1)[0].removeprefix('s_'))
        if REJECT.search(key) or re.search(r'demon|weapon|weap\d|gun|skull|knife|skeleton|assassin|shooter|corpse|(?:^|_)by|grave|bone|spike|grave|monster|(?:^|_)bg|bridge|(?:^|_)fbg|screen|zaxanq|car\d|catch|logo|flag|carpet',key) or not 1<=a['width']<=2048 or not 1<=a['height']<=2048:
            continue
        ratio = a['width']/a['height']
        mass = a['coverage']
        rgb = raw[idx,:,:,:3].astype(np.float32)
        alpha = raw[idx,:,:,3]
        opaque = alpha>90
        if opaque.sum() < 12:
            continue
        color = rgb[opaque].mean(0)
        lum = rgb[opaque] @ np.array([.25,.62,.13])
        spread = float(lum.std())
        avg = float(lum.mean())
        item = dict(name=name, size=a['size'], mtime=a['mtimeMs'], width=a['width'], height=a['height'],
                    rgb=np.round(color).astype(int).tolist(), code=packed(rel[idx]),
                    counts=np.round(freq[idx],3).tolist())
        if texture:
            if min(a['width'],a['height']) < 16 or ratio > 3 or ratio < .33 or opaque.mean()<.985:
                continue
            if not (74 < avg < 245 and 3.2 < spread < 61) or usage[idx] < 1:
                continue
            edge = assets[a['edge']] if a.get('edge', -1)>=0 else None
            if edge and edge['valid'] and not edge.get('wrongExtension') and edge['coverage']>.02 and edge['height']<=edge['width'] and re.fullmatch(r'[a-z0-9_ .()+!@#-]+\.(?:png|bmp)',edge['name'],re.I):
                item['edge'] = dict(name=edge['name'], size=edge['size'], mtime=edge['mtimeMs'], code=packed(rel[a['edge']]))
        else:
            if not .026<mass<.985 or not .07 < ratio < 14 or max(a['width'],a['height'])>1550:
                continue
            roles = a.get('roles', [])
            known = bool(roles)
            hint = next((role for role,pattern in HINTS if re.search(pattern,key)),None)
            votes = collections.Counter()
            for similarity, neighbour in zip(quality[idx],indices[idx]):
                found = assets[valid[neighbour]].get('roles', [])
                if similarity < .64:
                    continue
                for role in set(t['role'] for t in found):
                    votes[role] += (float(similarity)-.64)**2
            near = votes.most_common(1)[0][0] if votes else None
            if not roles:
                # The network can generalise to unnamed variations. Keep uncertain
                # signs, full backgrounds and sprites out of automatic decoration.
                if not hint:
                    if not near or quality[idx,0]<.88 or votes[near]<sum(votes.values())*.75:
                        continue
                    if near in ['sun','moon','glow','shadow','cloud','base','supply','fence','landmark']:
                        continue
                    if quality[idx,0]<.95 and usage[idx]<2:
                        continue
                role = hint or near
                if role=='tree' and ratio>2.65 or role in ['grass','rock','bush'] and ratio<.3:
                    continue
                if role not in ['vine','cloud'] and mass>.92 or usage[idx]<.15 and quality[idx,0]<.83:
                    continue
                if role=='cloud' and ratio<1.2:
                    continue
                score = theme[idx] + .15*np.array([bool(re.search(pattern,key)) for pattern in THEMES.values()], np.float32)
                b = int(score.argmax())
                groups = [BIOMES[b]]
                if role in ['rock','supply','base','fence','cloud']:
                    groups = BIOMES
                elif role in ['tree','grass','bush'] and not re.search('snow|dry|cactus|palm|dead|build|house|factory|industrial|tw_',key):
                    groups = list(dict.fromkeys(groups+['forest','jungle']))
                roles = [dict(biome=b,role=role) for b in groups]
            item.update(roles=roles, footX=a['footX'], footY=a['footY'],
                        origin='stock' if known else 'hint' if hint else 'vision')
        sig = (texture, hash(raw[idx].tobytes()))
        if sig in seen:
            continue
        seen.add(sig)
        items.append(item)
        features[item.get('origin','texture')] += 1
    stats = root/'dataset.json'
    if stats.is_file():
        source = json.loads(stats.read_text(encoding='utf-8-sig'))
        report['missing'] = source.get('skippedProps',0)
        report['excluded'] = source.get('excluded',0)
    report.update(eligible=[len(items)-features['texture'],features['texture'],sum('edge' in a for a in items)],
                  transferred=features['vision'])
    print('Browser catalogue', features)
    return items
