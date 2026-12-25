"""Small, offline train/transfer checks. No application database is opened."""
import json
from pathlib import Path
import sys
import tempfile
import unittest

import numpy as np
import torch

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'scripts' / 'ai'))
from scenery_learning import nearest, train
from semantic_catalog import infer
from fetch_siglip import verified


class SceneryLearning(unittest.TestCase):
    def test_downloaded_weights_are_verified(self):
        import hashlib
        path = self.root / 'model.safetensors'
        path.write_bytes(b'1234')
        digest = hashlib.sha256(b'1234').hexdigest()
        self.assertTrue(verified(path, 4, digest))
        path.write_bytes(b'1235')
        self.assertFalse(verified(path, 4, digest))

    def setUp(self):
        cache=tempfile.TemporaryDirectory()
        self.addCleanup(cache.cleanup)
        self.root=Path(cache.name)
        names=['first.png','twin.png','copy.png','opposite.png','distant.png']
        self.rows=[dict(name=name,mtime=250,size=13,roles=[dict(role='tree')],origin='semantic') for name in names]
        n=len(names)
        assets=[dict(name=name,mtimeMs=250,size=13,kind='scenery',width=100,height=100,coverage=.44) for name in names]
        (self.root/'assets.json').write_text(json.dumps(assets),'utf8')
        z=np.eye(n,dtype='float32')
        z[:3]=z[0]
        np.savez(self.root/'embeddings.npz',appearance=z,relation=np.ones((n,48),dtype='float32'),
                 placement=np.zeros((n,5,17)),frequency=np.zeros((n,5)))
        raw=np.full((n,64,64,4),255,dtype=np.uint8)
        raw[-1]=0
        raw.tofile(self.root/'images.bin')
        self.labels=[self.example(names[0],'tree'),self.example(names[-1],'base')]

    def example(self,name,mount):
        return dict(name=name,mtime=250,size=13,fingerprint='f'*64,review=dict(usage='auto',mount=mount))

    def test_self_neighbours_are_ignored(self):
        a,b=nearest(torch.eye(4),torch.tensor([0,2]),torch.arange(4),5)
        self.assertEqual(len(a),6)
        self.assertTrue((a!=b).all())

    def test_no_annotations_and_stale_annotations_produce_no_rules(self):
        self.assertEqual(train(self.root,self.rows,[],'cpu',False)[0],[])
        stale=[{**entry,'size':15} for entry in self.labels]
        self.assertEqual(train(self.root,self.rows,stale,'cpu',False)[0],[])

    def test_supervised_copies_and_conflicting_labels(self):
        first,_=train(self.root,self.rows,self.labels[:1],'cpu',False)
        self.assertEqual({r['target'] for r in first},{'twin.png','copy.png'})
        rules,report=train(self.root,self.rows,self.labels,'cpu',False)
        self.assertEqual(report['examples'],2)
        self.assertEqual({r['target'] for r in rules},{'twin.png','copy.png'})
        self.assertTrue(all(r['from']=='first.png' for r in rules))
        self.labels.append(self.example('twin.png','ladder'))
        self.assertEqual(train(self.root,self.rows,self.labels,'cpu',False)[0],[])

    def test_do_not_propagate_exclusions(self):
        self.labels[0]['review']['usage']='exclude'
        self.assertEqual(train(self.root,self.rows,self.labels,'cpu',False)[0],[])

    def test_content_cues_override_foliage_on_special_art(self):
        asset=dict(width=100,height=90,coverage=.47)
        for key in ['body008','raato7','carcass2']:
            self.assertEqual(infer(asset,key,'bush',3,None,[0,0,1,0],25),('remains','supply',True))
        self.assertEqual(infer(asset,'flight','aircraft',2,None,[0,0,1,0],25),('aircraft','cloud',True))


if __name__=='__main__':
    torch.set_num_threads(2)
    unittest.main()
