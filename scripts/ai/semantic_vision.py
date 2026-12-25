"""Local SigLIP inference on original artwork, cached independently of map edits.

No model code or weights are fetched here. The optional pinned weights can be
installed once with fetch_siglip.py. Supply the game's own RGBA previews only.
"""
import hashlib
import json
from pathlib import Path
import time

import numpy as np
import torch
from torch.nn import functional as F

# More than one cue per material. The same image can have a semantic class
# (e.g. masonry) and a different mounting role (e.g. parapet or wall lining).
PROMPTS = {
    'tree': ['a single tree with a trunk and leaves', 'a pine or other conifer tree', 'a bare dead tree with branches'],
    'canopy': ['the canopy of a forest, treetops and branches', 'a silhouette of a group of trees'],
    'bush': ['a small bush or shrub', 'a fern, flower or leafy plant'],
    'grass': ['a strip of green grass', 'tufts of grass, weeds or reeds'],
    'vine': ['hanging vines, roots or branches', 'stalactites or icicles hanging from the ceiling'],
    'rock': ['a boulder or a pile of rocks', 'a stone or rocky outcrop', 'a rock formation'],
    'base': ['a concrete military bunker or pillbox', 'a military fortification with sandbags', 'a trench dugout'],
    'supply': ['a wooden crate, box or barrel', 'a stack of sandbags or ammunition boxes', 'military equipment'],
    'fence': ['a fence, barrier or railing', 'barbed wire fence'],
    'landmark': ['a tower, lighthouse, chimney or factory', 'a tall pillar, ancient ruins or a statue', 'a house, cabin or building'],
    'beam': ['a wooden board or log', 'a steel girder, metal railing or beam', 'a pipe or cable'],
    'wall': ['a brick, stone or concrete wall', 'a wooden plank wall', 'a corrugated metal panel with rivets'],
    'bridge': ['a wooden bridge or walkway', 'a steel truss bridge or scaffold'],
    'ladder': ['a ladder with rungs', 'a staircase'],
    'light': ['a streetlamp, lantern or light fixture'],
    'cloud': ['a white fluffy cloud', 'a single cloud of mist or smoke'],
    'sun': ['the bright sun with rays', 'a glowing orange sun'],
    'moon': ['a crescent moon', 'a full moon with craters'],
    'glow': ['a soft circular blurred glow', 'a small star or light flare'],
    'shadow': ['a shadow or a black gradient fading out'],
    'landscape': ['a landscape with distant mountains', 'a panoramic city skyline', 'a landscape with sky and clouds', 'a forest landscape'],
    'water': ['a strip of water or a waterfall', 'a blue lake, waves or ripples'],
    'surface': ['a repeating seamless ground texture', 'a pattern of small tiles or pixels', 'a close-up of dirt, gravel or sand'],
    'sign': ['a road sign, an arrow or a warning sign', 'a flag or banner on a pole'],
    'lettering': ['letters, a word, a number or a text message', 'a signature, copyright logo or watermark', 'stylized lettering on a transparent background'],
    'sprite': ['a cartoon character or pixel art game sprite', 'a person, animal or soldier', 'a portrait or a human face'],
    'symbol': ['an icon, emblem or game interface button', 'a symbol or a brand logo'],
    'weapon': ['a firearm, knife, gun or weapon', 'a bloody body part, skull or gore'],
    'mask': ['a plain solid color rectangle', 'a simple geometric shape or mask'],
    'scene': ['a photo or an illustration in a rectangular frame', 'a screenshot or a game menu'],
    'vehicle': ['a car, pickup truck or van seen from the side', 'an armoured vehicle, tank or military truck'],
    'aircraft': ['a helicopter or fighter jet', 'an airplane seen from the side'],
    'furniture': ['a chair, table or desk', 'a piece of indoor furniture'],
    'machine': ['an industrial machine or mechanical equipment', 'a vending machine, telephone booth or electrical cabinet'],
    'cable': ['a hanging cable, rope or wire', 'a clothesline with hanging laundry'],
    'decal': ['a bullet hole, cracks or scratches in a wall', 'a small splatter or impact mark'],
    'remains': ['a skeleton or pile of skulls', 'a fallen soldier lying on the ground'],
    'animal': ['an animal, a sheep or bird', 'a small wild animal'],
    'door': ['a closed door or gate', 'a window in a building'],
}
THEMES = ['a green temperate forest', 'a tropical jungle with palm trees', 'an arid sandy desert',
          'a snowy winter landscape', 'an industrial city or military fortification']


FEATURES = 'semantic.npz'
WIDTH = 768


def encode(root, assets, device, report):
    weights = root.parent/'siglip'
    source = root/'images-224.bin'
    if not (weights/'model.safetensors').exists():
        return None
    size = len(assets)*224*224*4
    stamp = hashlib.sha256((root/'assets.json').read_bytes()).hexdigest()
    if source.stat().st_size != size or stamp != (root/'images-224.bin.sha256').read_text('ascii'):
        raise ValueError('Run the asset scan before training SigLIP features')
    stamp += hashlib.sha256(json.dumps([PROMPTS, THEMES, 'dual-v1']).encode()).hexdigest()
    target = root/FEATURES
    if target.exists():
        with np.load(target,allow_pickle=False) as archive:
            if str(archive['stamp']) == stamp:
                data = [archive[k] for k in ('embeddings', 'roles', 'themes')]
                if all(np.isfinite(v).all() for v in data) and data[0].shape==(len(assets),WIDTH):
                    report['semantic'] = {**json.loads(str(archive['report'])), 'reused':True}
                    print('Using cached SigLIP features', report['semantic'])
                    return data
    from transformers import SiglipModel
    from tokenizers import Tokenizer
    start=time.monotonic()
    dtype=torch.float16 if device=='cuda' else torch.float32
    model=SiglipModel.from_pretrained(str(weights),local_files_only=True,use_safetensors=True,
                                      dtype=dtype).eval().to(device)
    memory = dict(rows=sum(int(a['valid']) for a in assets),device=device,bankMiB=round(size/2**20,2),
                  storage='cpu',resolution=224,params=sum(v.numel() for v in model.parameters()),reused=False)
    tok=Tokenizer.from_file(str(weights/'tokenizer.json'))
    tok.enable_padding(pad_id=1,pad_token='</s>',length=64)
    tok.enable_truncation(max_length=64)
    groups=list(PROMPTS.values())+[[theme] for theme in THEMES]
    texts=[prompt for group in groups for noun in group for prompt in
           (f'a 2d game graphic of {noun}.',f'an image of {noun}.')]
    input_ids=torch.tensor([row.ids for row in tok.encode_batch(texts)], device=device)
    normalize=lambda x:F.normalize(x.float(),dim=-1)
    with torch.inference_mode():
        text=normalize(model.text_model(input_ids=input_ids).pooler_output)
        text=normalize(torch.stack([x.mean(0) for x in text.split([len(g)*2 for g in groups])]))
        # Keep the entire byte bank resident on a 12GB card. Conversion and
        # attention are batched. The host fallback retains exactly the same rows.
        bank=torch.from_numpy(np.memmap(source,mode='c',dtype=np.uint8,shape=(len(assets),224,224,4)))
        if device=='cuda' and torch.cuda.mem_get_info()[0]>size+2304*2**20:
            try:
                bank=bank.to(device)
                memory['storage']='cuda'
            except torch.cuda.OutOfMemoryError:
                torch.cuda.empty_cache()
        print('SigLIP RGBA bank',memory,flush=True)
        outputs=[]
        i=0
        batch=96 if device=='cuda' else 12
        def forward(raw):
            values=raw.permute(0,3,1,2).to(device=device,dtype=dtype)/255
            alpha=values[:,3:]
            rgb=values[:,:3]*alpha
            # Keep black outlines and white silhouettes visible, even with
            # transparency. Neutral backgrounds avoid learning the old green key.
            variants=[2*(rgb+bg*(1-alpha))-1 for bg in (.23,.76)]
            return normalize(sum(normalize(model.vision_model(pixel_values=x).pooler_output) for x in variants))
        while i<len(bank):
            try:
                block=forward(bank[i:i+batch])
            except torch.cuda.OutOfMemoryError:
                if batch<=1:
                    raise
                batch=max(1,batch//2)
                torch.cuda.empty_cache()
                continue
            outputs.append(block)
            i+=len(block)
            if i%(batch*12)==0 or i==len(bank):
                print('SigLIP',i,'/',len(bank),round(time.monotonic()-start),'s',flush=True)
        appearance=torch.cat(outputs)
        logits=(appearance@text.T)*model.logit_scale.exp().float()
        roles=logits[:,:len(PROMPTS)]
        themes=logits[:,len(PROMPTS):]
        if not torch.isfinite(logits).all():
            raise ValueError('Non-finite SigLIP outputs')
        data=[v.cpu().numpy() for v in (appearance,roles,themes)]
        memory.update(seconds=round(time.monotonic()-start),
                      peakMiB=round(torch.cuda.max_memory_allocated()/2**20) if device=='cuda' else 0,
                      reservedMiB=round(torch.cuda.max_memory_reserved()/2**20) if device=='cuda' else 0)
    with target.with_suffix('.tmp').open('wb') as out:
        np.savez(out,embeddings=data[0],roles=data[1],themes=data[2],stamp=stamp,report=json.dumps(memory))
    target.with_suffix('.tmp').replace(target)
    report['semantic']=memory
    print('SigLIP descriptors',memory)
    return data


if __name__=='__main__':
    root=Path(__file__).resolve().parents[2]/'data'/'generator'/'visual-cache'
    a=json.loads((root/'assets.json').read_text(encoding='utf-8-sig'))
    encode(root,a,'cuda' if torch.cuda.is_available() else 'cpu',{})
