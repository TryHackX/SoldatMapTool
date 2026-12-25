"""Cross-fitted content suggestions never use the evaluated family's labels."""
import sys
import unittest
from pathlib import Path

import numpy as np
import torch

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'scripts' / 'ai'))
from scenery_recognition import classify, family, recognize
from semantic_vision import PROMPTS


class Recognition(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        threads = torch.get_num_threads()
        torch.set_num_threads(2)
        cls.addClassCleanup(torch.set_num_threads, threads)

    def setUp(self):
        n = 36
        rng = np.random.default_rng(42)
        self.raw = rng.integers(0,256,(n,8,8,4),dtype=np.uint8)
        self.raw[1] = self.raw[0,:,::-1]
        self.ids = {str(i):i for i in range(n)}
        self.x = rng.standard_normal((n,7)).astype('float32')*.03
        self.x[:,0] = np.where(np.arange(n)<18,1.,-1.)
        self.tags = {i:'tree' if i<18 else 'grass' for i in range(n)}
        self.prior = np.zeros((n,len(PROMPTS)),dtype='float32')

    def check_model(self, owners, excluded=()):
        return recognize(self.raw,self.ids,self.tags,owners,set(excluded),self.x,self.prior,'cpu')

    def test_duplicates_and_held_out_truth(self):
        scores,report = self.check_model({})
        self.assertEqual(len(report['rows']),35)
        self.assertEqual(scores['0']['id'],scores['1']['id'])
        self.assertTrue(all(row['actual']==row['predicted'] for row in report['rows']))
        new,report = self.check_model({1:'bush',0:'bush'})
        self.assertEqual(report['rowsOwner'],[dict(id=scores['0']['id'],actual='bush',predicted='tree')])
        self.assertEqual(len(report['rows']),35)
        self.assertTrue(all(0<=a['next']<=a['top']<=1 and a['first']!=a['second'] for a in new.values()))

    def test_no_self_generated_examples(self):
        original = self.tags
        self.tags = {}
        scores,report = self.check_model({})
        self.assertEqual(report['rows'],[])
        self.assertEqual(len(scores),len(self.raw))
        trained,report = self.check_model(original)
        self.assertEqual(trained['8']['first'],'tree')
        self.assertEqual(trained['22']['first'],'grass')
        self.assertEqual(report['rows'],report['rowsOwner'])

    def test_exclusions_conflicts_and_missing_weights(self):
        _,report = self.check_model({0:'tree',1:'bush',3:'cloud'},[3])
        keys = {r['id'] for r in report['rows']}
        for i in range(2):
            self.assertNotIn(family(self.raw[i]),keys)
        self.assertNotIn(family(self.raw[3]),keys)
        self.assertEqual(report['rowsOwner'],[])
        self.prior = None
        scores,report = self.check_model({})
        self.assertEqual(report['version'],'scenery-appearance-v1')
        self.assertEqual(len(scores),len(self.raw))
        self.tags = {}
        self.assertEqual(self.check_model({})[0],{})

    def test_hidden_rgb_is_not_a_new_family(self):
        base = self.raw[0].copy()
        base[1,2,3] = 0
        alt = base.copy()
        alt[1,2,0] ^= 128
        self.assertEqual(family(base),family(alt))

    def test_neighbourhood_votes_use_training_truth_only_and_bound_queries(self):
        x = torch.tensor(self.x)
        prior = torch.tensor(self.prior)
        labels = (x[:, 0] > 0).long()
        train = torch.arange(5, 30)
        query = torch.tensor([2, 31])
        first = classify(x, prior, train, labels, query)
        labels[query] = 1 - labels[query]
        after = classify(x, prior, train, labels, query.repeat(300))
        torch.testing.assert_close(first.repeat(300, 1), after)


if __name__=='__main__':
    unittest.main()
