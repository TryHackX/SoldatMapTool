"""Offline checks of the reconstruction files: no training, library or weights."""
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

import numpy as np
import torch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts' / 'ai'))
sys.path.insert(0, str(ROOT / 'scripts' / 'ai' / 'mapgen'))
import reconstruct  # noqa: E402


class Reconstruction(unittest.TestCase):
    def test_two_maps_with_one_name_keep_their_own_plane_files(self):
        size = 2
        records = [dict(name='ctf_A', key='aa/100', left=0, top=0, width=size, height=size, spawns=np.zeros((0, 3))),
                   dict(name='ctf_A', key='bb/200', left=0, top=0, width=size, height=size, spawns=np.zeros((0, 3))),
                   dict(name='ctf_B', key='cc/300', left=0, top=0, width=size, height=size, spawns=np.zeros((0, 3)))]
        globals_ = dict(texture='a.bmp', uvScaleX=128, uvScaleY=128, uvOffsetX=0, uvOffsetY=0, skyTop=[0, 0, 0],
                        skyBottom=[0, 0, 0], weather=0, steps=0, jet=0, grenades=0, medikits=0)

        class Library:
            def __init__(self, _):
                self.records = records

            def planes(self, index):
                # Each map decodes to something of its own.
                return np.full((1, size, size), index + 1, np.uint8)

            def markers(self, _):
                return np.zeros((0, size, size), np.uint8)

            def row(self, _):
                return dict(mode='ctf', globals=globals_, props=[], colliders=[])

        def defeaturise(x):
            planes = x.to(torch.uint8)
            zero = torch.zeros_like(x, dtype=torch.float32)
            return planes, zero, zero, torch.zeros_like(planes)

        with tempfile.TemporaryDirectory() as out, \
                patch.object(sys, 'argv', ['reconstruct.py', 'dataset', 'weights.pt', out, 'CTF_A']), \
                patch.object(reconstruct, 'Library', Library), \
                patch.object(reconstruct, 'load_autoencoder', return_value=(None, None)), \
                patch.object(reconstruct, 'resolve_device', return_value='cpu'), \
                patch.object(reconstruct, 'mixed_precision', return_value=False), \
                patch.object(reconstruct, 'featurise', side_effect=lambda t: t.float()), \
                patch.object(reconstruct, 'encode_map', side_effect=lambda _, x: x), \
                patch.object(reconstruct, 'decode_map', side_effect=lambda _, z: z), \
                patch.object(reconstruct, 'defeaturise', side_effect=defeaturise), \
                patch.object(reconstruct, 'peaks', return_value=[]):
            reconstruct.main()
            with open(os.path.join(out, 'reconstruct.json'), encoding='utf-8') as f:
                made = json.load(f)
            # Both maps called ctf_A, each in its own file, labelled by its name.
            self.assertEqual([m['name'] for m in made], ['ctf_A', 'ctf_A'])
            self.assertEqual([m['datasetIndex'] for m in made], [0, 1])
            self.assertEqual([m['key'] for m in made], ['aa/100', 'bb/200'])
            self.assertEqual([m['index'] for m in made], [0, 1])
            files = [m['planes'] for m in made]
            self.assertEqual([os.path.basename(f) for f in files], ['000000-aa-100.planes', '000001-bb-200.planes'])
            self.assertEqual(sorted(os.listdir(out)), ['000000-aa-100.planes', '000001-bb-200.planes', 'reconstruct.json'])
            first, second = (Path(f).read_bytes() for f in files)
            self.assertEqual(first[:size * size], bytes([1] * size * size))
            self.assertEqual(second[:size * size], bytes([2] * size * size))
            for m in made:
                for field in ('left', 'top', 'width', 'height', 'spawns', 'props', 'colliders', 'globals'):
                    self.assertIn(field, m)


if __name__ == '__main__':
    unittest.main()
