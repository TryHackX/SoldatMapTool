"""Regression tests for the opt-in scenery catalogue. Uses a synthetic cache."""
import base64
import json
from pathlib import Path
import sys
import tempfile
import unittest

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]/'scripts' / 'ai'))
import visual_expansion as ex


class VisualExpansionTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = root = Path(temp.name)
        self.model = root/'visual.json'
        self.assets = [dict(kind='scenery', name=name, size=8192, mtimeMs=42,
                            valid=True, width=64, height=64, coverage=.4, footX=.4, footY=.89)
                       for name in ('stock.png', 'bunker.bmp', 'tree.png', 'stock_copy.png')]
        self.write_assets()
        self.pixels = np.zeros((4, 64, 64, 4), dtype=np.uint8)
        self.pixels[0, :30, 2:40, :] = (123, 32, 68, 255)
        self.pixels[1, 25:, 10:50, :] = (100, 145, 80, 255)
        self.pixels[2, 1:55, 33:60, :] = (64, 80, 255, 255)
        self.pixels[3] = self.pixels[0, :, ::-1]
        self.pixels[3, 5, 47, 1] = 90
        self.pixels.tofile(root/'images.bin')
        self.rules = {ex.signature(self.assets[i], self.pixels[i]): ('base', ('forest', 'desert'))
                      for i in [0, 1, 3]}
        self.code = np.zeros((4, 48), dtype=np.float32)
        self.code[1, 0] = -.5
        self.frequency = np.eye(4, 5)
        self.write_embeddings()
        model = dict(version=1, items=[dict(name='stock.png', size=8192, mtime=42,
                                           roles=[dict(biome='forest', role='tree')],
                                           code=ex.packed(np.zeros(48, dtype=np.int8)))])
        self.model.write_text(json.dumps(model), encoding='utf8')

    def write_assets(self):
        (self.root/'assets.json').write_text(json.dumps(self.assets), encoding='utf8')

    def write_embeddings(self):
        np.savez(self.root/'embeddings.npz', appearance=np.eye(4), relation=self.code,
                 placement=np.full((4, 5, 17), .4), frequency=self.frequency)

    def extras(self):
        return ex.expansion(self.root, self.model, self.rules)

    def test_only_reviewed_distinct_art_uses_current_vectors(self):
        original = self.model.read_bytes()
        item, = self.extras()
        self.assertEqual(item['name'], 'bunker.bmp')
        self.assertEqual(item['counts'], [0, 1, 0, 0, 0])
        self.assertEqual(item['rgb'], [100, 145, 80])
        self.assertEqual(item['roles'], [dict(biome=b, role='base') for b in ('forest', 'desert')])
        self.assertEqual(base64.b64decode(item['code']), bytes([192])+bytes(47))
        self.assertEqual(self.model.read_bytes(), original)
        self.assertEqual(self.extras(), [item])

    def test_edited_asset_loses_approval_even_if_name_is_the_same(self):
        self.pixels[1, 30, 30, 0] += 1
        self.pixels.tofile(self.root/'images.bin')
        self.assertEqual(self.extras(), [])

    def test_invalid_or_overridden_files_are_rejected(self):
        for edit in [{'wrongExtension': True}, {'trailingData': True}, {'name': 'title.bmp'},
                     {'name': '../bunker.bmp'}, {'name': 'bunker.tga'}, {'valid': False},
                     {'footX': -1}, {'height': 4096}, {'name': 'a'*47+'.png'}]:
            self.assertFalse(ex.safe_asset({**self.assets[1], **edit}, set()), edit)
        self.assets[2]['name'] = 'BUNKER.PNG'
        self.write_assets()
        self.assertEqual(self.extras(), [])

    def test_unused_or_unreviewed_assets_are_not_admitted(self):
        self.frequency[1] = 0
        self.write_embeddings()
        self.assertEqual(self.extras(), [])

    def test_stale_embeddings_fail_closed(self):
        self.code[0, 1] = .25
        self.write_embeddings()
        with self.assertRaisesRegex(ValueError, 'different training runs'):
            self.extras()

    def test_local_review_list_is_well_formed(self):
        self.assertTrue(ex.reviewed())


if __name__ == '__main__':
    unittest.main()
