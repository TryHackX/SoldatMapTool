"""Offline checks for artwork selection, no network, weights or local maps required."""
import base64
import contextlib
import hashlib
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import numpy as np
import torch
import torch.nn.functional as F

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts' / 'ai'))
from recognize import MODES
from semantic_catalog import MOUNT, infer, mounting, role_transfer, supported
from semantic_vision import PROMPTS
from semantic_vision import FEATURES, THEMES, WIDTH
import semantic_catalog
import visual_catalog
import visual_expansion
import visual_model


class Artwork(unittest.TestCase):
    def setUp(self):
        self.asset = dict(kind='scenery',name='żółw.jpg',valid=True,width=200,height=100,
                          size=4096,coverage=.44)

    def test_quarantine(self):
        self.assertTrue(supported(self.asset))
        for change in (dict(name='../a.png'),dict(name='x:abc.gif'),dict(width=8200),
                       dict(name='a'*21+'.gif',kind='texture'),dict(valid=False),
                       dict(trailingData=True),dict(wrongExtension=True),dict(name='🐈.png')):
            self.assertFalse(supported({**self.asset,**change}),change)
        profile = [.5,.2,.9,.03]
        def role(key, name, prior=None):
            return infer(self.asset,key,name,2.1,prior,profile,22)
        self.assertEqual(role('abc','lettering'),('lettering','supply',True))
        self.assertTrue(role('company_logo','tree',('tree',.99))[2])
        self.assertEqual(role('abc','ladder'),('wall','panel',False))
        self.assertEqual(role('abc','tree',('rock',.99)),('rock','rock',False))

    def test_the_application_and_the_training_know_the_same_labels_places_climates_and_modes(self):
        told = subprocess.run(['node', '--import', 'tsx', '--input-type=module', '-e', """
            import { SCENERY_LABELS, SCENERY_MOUNTS, mountForLabel } from './src/shared/sceneryReview.ts';
            import { COURSE_BIOMES } from './src/shared/courseScenery.ts';
            import { RECOGNITION_MODES } from './src/shared/trainingLabels.ts';
            console.log(JSON.stringify({ labels: Object.fromEntries(SCENERY_LABELS.map(l => [l, mountForLabel(l)])),
              mounts: SCENERY_MOUNTS, climates: COURSE_BIOMES, modes: RECOGNITION_MODES }));
            """], cwd=Path(__file__).resolve().parents[1], capture_output=True, text=True, encoding='utf-8', check=True)
        known = json.loads(told.stdout)
        self.assertEqual(known['labels'], {label: MOUNT.get(label, label) for label in PROMPTS})
        self.assertEqual(known['modes'], MODES)
        self.assertEqual(known['climates'], visual_catalog.BIOMES)
        self.assertEqual(known['climates'], list(visual_expansion.BIOMES))
        self.assertLessEqual(visual_expansion.ROLES, set(known['mounts']))

    def test_silhouettes_and_sheets(self):
        rgba = np.zeros((64,64,4),dtype=np.uint8)
        rgba[18:,:,3]=255
        self.assertEqual(mounting(self.asset,'x','tree','tree',rgba),('landscape',False))
        # A thumbnail keeps a wide picture in the middle, with empty rows above and below it
        padded = np.zeros((64,64,4),dtype=np.uint8)
        padded[16:48,:,3]=255
        self.assertEqual(mounting({**self.asset,'width':864,'height':432},'x','canopy','tree',padded),('landscape',False))
        rgba[:,31:39,3]=0
        self.assertTrue(mounting(self.asset,'x','tree','tree',rgba)[1])
        self.assertTrue(mounting(self.asset,'plane','cloud','cloud',rgba)[1])

    def test_local_classifier_holds_out_identical_views_together(self):
        x=np.random.default_rng(12).normal(size=(100,16)).astype('float32')
        x[:,0]=np.where(np.arange(100)<50,-10,10)
        tags={i:'tree' if i<50 else 'grass' for i in range(len(x))}
        y,score=role_transfer(x,tags,'cpu')
        self.assertGreater(score['held'],0)
        self.assertEqual(score['matches'],score['held'])
        self.assertEqual(y[60][0],'grass')
        self.assertEqual(role_transfer(np.tile(x[:1],(100,1)),tags,'cpu'),({},{}))

    def test_held_and_unlabelled_views_do_not_move_what_the_classifier_learns_from(self):
        x=np.random.default_rng(12).normal(size=(130,16)).astype('float32')
        x[:,0]=np.where(np.arange(130)<50,-10,10)
        tags={i:'tree' if i<50 else 'grass' for i in range(100)}
        held=next(i for i in tags if hashlib.sha256(x[i].tobytes()).digest()[0]%5==0)
        def first_batch(features):
            # The logits of the very first training step: the same seed and inputs give the same ones.
            seen=[]
            original=F.cross_entropy
            def record(logits,*args,**kwargs):
                seen.append(logits.detach().clone())
                return original(logits,*args,**kwargs)
            with patch.object(F,'cross_entropy',side_effect=record):
                role_transfer(features,tags,'cpu')
            return seen[0]
        before=first_batch(x)
        moved=x.copy()
        # Pictures nobody labelled, far from the rest, and a held picture changed but still held.
        moved[100:]+=40
        for scale in range(2,200):
            view=x[held]*scale
            if hashlib.sha256(view.tobytes()).digest()[0]%5==0:
                moved[held]=view
                break
        else:
            self.fail('no held variant')
        torch.testing.assert_close(first_batch(moved),before,rtol=0,atol=0)


class SceneryTraining(unittest.TestCase):
    """The steps of a scenery training on a small made-up picture cache, on the processor."""

    def cache(self,root):
        rng=np.random.default_rng(5)
        assets,pixels=[],[]
        def add(kind,name,rgb,top,**more):
            picture=np.zeros((64,64,4),dtype=np.uint8)
            left,right=rng.integers(2,16),rng.integers(44,62)
            picture[top:,left:right]=[*rgb,255]
            picture[top:,left:right,:3]+=rng.integers(0,24,(64-top,right-left,1),dtype=np.uint8)
            if kind!='scenery':
                picture=np.dstack((np.broadcast_to(np.uint8(rgb),(64,64,3))+rng.integers(0,40,(64,64,1),dtype=np.uint8),np.full((64,64),255,np.uint8)))
            pixels.append(picture)
            assets.append(dict(kind=kind,name=name,size=1000+len(assets),mtimeMs=7,width=64,height=64,footX=.5,footY=1,
                               coverage=float((picture[:,:,3]>0).mean()),valid=True,**more))
        for i in range(36):
            add('scenery',f'tree{i:02}.png',(20,120,30),4+i%9,roles=[dict(biome='forest',role='tree')])
        for i in range(36):
            add('scenery',f'crate{i:02}.png',(150,90,30),34+i%9,roles=[dict(biome='industrial',role='supply')])
        # Without a role and without a word that gives one away
        add('scenery','abc.png',(20,120,30),9)
        for i in range(8):
            add('texture',f'soil{i}.png',(90,120,60) if i<4 else (130,120,110),0,edge=81+i)
        for i in range(8):
            add('edge',f'soil{i}.png',(60,160,40),0)
        (root/'assets.json').write_text(json.dumps(assets),encoding='utf-8')
        np.stack(pixels).tofile(root/'images.bin')
        # What the picture network and SigLIP say is taken from their stored answers: the first would need more
        # pictures than this to learn anything, the second its weights.
        n=len(assets)
        groups=[0 if a['name'].startswith('tree') or i==72 else 1 if a['kind']=='scenery' else 2 for i,a in enumerate(assets)]
        stamp=b''.join(hashlib.blake2b(p,digest_size=12).digest() for p in pixels)+np.ones(n,dtype=bool).tobytes()
        look=rng.normal(size=(n,175)).astype('float32')*.2
        look[range(n),groups]+=4
        np.savez(root/'image-features.npz',z=look,stamp=hashlib.sha256(b'img-v1'+stamp+b'cpu').hexdigest(),
                 metrics=json.dumps(dict(imageMse=.01,imageBaseline=.1,heldImages=9)))
        with (root/'maps.jsonl').open('w',encoding='utf-8') as out:
            for m in range(90):
                wood=m%2==0
                # id, x, y, w, h, angle, layer, floor, spawn, alpha, flip, r, g, b, ceiling
                props=[[int(p)+(0 if wood else 36),*rng.random(2).tolist(),64,64,0,1,0,90,255,0,255,255,255,99]
                       for p in rng.choice(36,8,replace=False)]
                if wood:
                    props.append([72,.5,.5,64,64,0,1,0,90,255,0,255,255,255,99])
                out.write(json.dumps(dict(mode='ctf' if wood else 'trenchwars',weight=1,holdout=m%9==0,
                                          texture=73+int(rng.integers(4))+(0 if wood else 4),props=props))+'\n')
        detail=root/'images-224.bin'
        with detail.open('wb') as out:
            out.truncate(n*224*224*4)
        stamp=hashlib.sha256((root/'assets.json').read_bytes()).hexdigest()
        (root/'images-224.bin.sha256').write_text(stamp,'ascii')
        (root.parent/'siglip').mkdir()
        (root.parent/'siglip'/'model.safetensors').touch()
        stamp+=hashlib.sha256(json.dumps([PROMPTS,THEMES,'dual-v1']).encode()).hexdigest()
        meaning=rng.normal(size=(n,WIDTH)).astype('float32')*.2
        logits=np.zeros((n,len(PROMPTS)),dtype='float32')
        themes=np.zeros((n,len(THEMES)),dtype='float32')
        for i,group in enumerate(groups):
            meaning[i,group]+=9
            logits[i,list(PROMPTS).index(('tree','supply','surface')[group])]=5
            themes[i,(0,4,2)[group]]=9
        np.savez(root/FEATURES,embeddings=meaning,roles=logits,themes=themes,stamp=stamp,
                 report=json.dumps(dict(rows=n,device='cpu',storage='cpu',bankMiB=1,resolution=224,params=1,seconds=1,
                                        peakMiB=0,reservedMiB=0,reused=False)))

    def test_a_training_makes_a_catalogue_that_the_application_accepts(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d)/'visual-cache'
            root.mkdir()
            self.cache(root)
            log=io.StringIO()
            with contextlib.redirect_stdout(log), patch.object(sys,'argv',['',str(root),str(root/'base.json'),'cpu']):
                visual_model.main()
                model=json.loads((root/'base.json').read_text('utf-8'))
                extra=visual_expansion.expansion(root,root/'base.json')
                semantic_catalog.extend(root,model,extra)
            items={item['name']:item for item in model['items']+extra if item.get('roles')}
            self.assertEqual(len(items),73)
            self.assertEqual(items['tree07.png']['roles'],[dict(biome='forest',role='tree')])
            self.assertEqual(items['crate07.png']['roles'],[dict(biome='industrial',role='supply')])
            # The picture nobody named is recognised, and it keeps company with the trees.
            self.assertEqual(items['abc.png']['label'],'tree')
            self.assertEqual({t['biome'] for t in items['abc.png']['roles']}-{'jungle'},{'forest'})
            codes={name:np.frombuffer(base64.b64decode(item['code']),np.int8).astype(float) for name,item in items.items()}
            near=lambda group:np.mean([codes['abc.png']@codes[f'{group}{i:02}.png'] for i in range(36)])
            self.assertGreater(near('tree'),near('crate'))
            self.assertEqual(sum('edge' in item for item in model['items']),8)
            # The pictures of the lists that were checked by hand are not here, and the log says so.
            self.assertEqual(log.getvalue().count('WARNING: the others keep the role'),2)
            model['extra']=extra
            (root/'model.json').write_text(json.dumps(model),encoding='utf-8')
            told=subprocess.run(['node','--import','tsx','--input-type=module','-e',"""
                import fs from 'node:fs';
                import { validVisualModel } from './src/shared/visualModel.ts';
                console.log(validVisualModel(JSON.parse(fs.readFileSync(process.argv[1], 'utf8'))));
                """,str(root/'model.json')],cwd=Path(__file__).resolve().parents[1],capture_output=True,text=True,check=True)
            self.assertEqual(told.stdout.strip(),'true')


if __name__ == '__main__':
    torch.set_num_threads(2)
    unittest.main()
