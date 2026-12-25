"""Small, offline checks. Does not read the user's library or train a model."""
import base64
import hashlib
import json
import os
import sqlite3
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

import numpy as np
import torch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts' / 'ai'))
from spatial_model import Arena, read_samples, spatial_bank
from training_memory import MIB, TrainingBank, finish_memory, gpu_formats
import visual_model
import gpu_budget
from gpu_budget import budget_bytes, resolve_device
from scenery_descriptions import feature_hints, mount_hint, read_hints


class TrainingMemoryTests(unittest.TestCase):
    def setUp(self):
        torch.set_num_threads(2)

    def test_visual_placement_prior_only_uses_other_modes_of_same_graphic(self):
        counts = torch.zeros(3, 5, 18)
        ids = torch.tensor([[0, 0], [1, 0], [2, 0]])
        predicted = torch.full((3, 17), .4)
        counts[0, 1, 0], counts[0, 1, 1:] = 3, 2.4
        counts[1, 0, 0], counts[1, 0, 1:] = 4, .8
        targets = visual_model.refine_placement(predicted, counts, ids)
        # Other mode contributes to the prior. Local observations enter
        # exactly once. An unseen asset keeps the neural prediction.
        torch.testing.assert_close(targets[0], torch.full((17,), .6))
        torch.testing.assert_close(targets[1], torch.full((17,), .3))
        torch.testing.assert_close(targets[2], predicted[2])

    def test_budget_reserves_working_memory(self):
        self.assertEqual(gpu_formats(300*MIB, 9000*MIB, 12288*MIB), ['cuda-f32', 'cuda-u8'])
        self.assertEqual(gpu_formats(300*MIB, 3000*MIB, 12288*MIB), ['cuda-u8'])
        self.assertEqual(gpu_formats(300*MIB, 2100*MIB, 12288*MIB), [])

    def test_asset_relations_are_symmetric_and_keep_unseen_graphics(self):
        codes = torch.eye(4)
        pairs = torch.tensor([[0, 1], [1, 2]])
        weights = torch.tensor([2., 1.])
        a = visual_model.related_codes(codes, pairs, weights)
        b = visual_model.related_codes(codes, pairs.flip(1), weights)
        torch.testing.assert_close(a,b)
        torch.testing.assert_close(a[3],codes[3])
        self.assertGreater(a[1, 0], a[1, 2])
        torch.testing.assert_close(a.norm(dim=1), torch.ones(4))

    def check_images(self, device):
        rng = np.random.default_rng(42)
        raw = torch.from_numpy(rng.integers(0, 256, (517, 8, 8, 4), dtype=np.uint8))
        copy = raw.clone()
        bank = TrainingBank(raw, device, rgba=True)
        ids = torch.tensor([516, 1, 0, 512, 1], device=device)
        expected = raw.permute(0, 3, 1, 2).to(device)[ids].float() / 255.
        expected[:, :3] *= expected[:, 3:4]
        self.assertTrue(torch.equal(bank[ids], expected))
        self.assertTrue(bank[ids].is_contiguous(memory_format=torch.channels_last))
        self.assertTrue(torch.equal(torch.cat(list(bank.batches(31)))[ids], expected))
        self.assertTrue(torch.equal(copy, raw))
        finish_memory(bank.report, device)
        self.assertEqual(bank.report['rows'], len(raw))
        self.assertGreater(bank.report['datasetMiB'], 0)
        return bank.report

    def test_cpu_uses_compact_images(self):
        report = self.check_images('cpu')
        self.assertEqual(report['storage'], 'cpu-u8')
        self.assertEqual(report['peakReservedMiB'], 0)
        self.assertEqual(report['gpuTotalMiB'], 0)

    @unittest.skipUnless(torch.cuda.is_available(), 'CUDA unavailable')
    def test_cuda_cache_and_fallback_policies_have_identical_values(self):
        for options in [['cuda-f32'], ['cuda-u8'], []]:
            with patch('training_memory.gpu_formats', return_value=options):
                report = self.check_images('cuda')
                self.assertEqual(report['storage'], options[0] if options else 'cpu-u8')
                self.assertGreater(report['gpuTotalMiB'], 0)
                self.assertGreater(report['peakReservedMiB'], 0)
        with patch('training_memory.gpu_formats', return_value=['cuda-f32','cuda-u8']), \
             patch.object(TrainingBank, '_prepare', side_effect=torch.cuda.OutOfMemoryError):
            self.assertEqual(self.check_images('cuda')['storage'], 'cuda-u8')

    def test_rasters_remain_in_order_and_fit_the_spatial_encoder(self):
        rng = np.random.default_rng(73)
        data = rng.integers(0, 256, (6, 3, 40, 64), dtype=np.uint8)
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp) / 'maps.jsonl'
            source.write_text(''.join(json.dumps(dict(key=i, holdout=i==1,
                raster=base64.b64encode(x.tobytes()).decode()))+'\n' for i,x in enumerate(data)))
            rows, raw = read_samples(source)
            self.assertEqual(rows, [dict(key=i,holdout=i==1) for i in range(len(data))])
            source.write_text('{"raster":"AA=="}\n')
            with self.assertRaises(ValueError):
                read_samples(source)
        for device in (['cpu', 'cuda'] if torch.cuda.is_available() else ['cpu']):
            fields = spatial_bank(raw, device)
            baseline = torch.from_numpy(data).to(device).float().div_(255.)
            ids = torch.tensor([3,5,0,4],device=device)
            self.assertTrue(torch.equal(fields[ids], baseline[ids]))
            self.assertTrue(torch.equal(torch.cat(list(fields.batches(4))), baseline))
            with torch.no_grad():
                model = Arena().to(device).eval()
                self.assertTrue(torch.isfinite(model(fields[ids])).all())
            fields.release()
            self.assertIsNone(fields.data)

    def test_cached_image_vectors_and_explicit_reencoding(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            data = np.random.default_rng(23).integers(0,256,(128,64,64,4),dtype=np.uint8)
            data.tofile(root/'images.bin')
            assets = [dict(kind='scenery',valid=True) for _ in data]
            keys = b''.join(hashlib.blake2b(img,digest_size=12).digest() for img in data)
            stamp = hashlib.sha256(b'img-v1'+keys+np.ones(len(data),dtype=bool).tobytes()+b'cpu').hexdigest()
            z = np.zeros((len(data),175),dtype=np.float32)
            def cache(values):
                np.savez(root/'image-features.npz',z=values,stamp=stamp,metrics='{}')
            cache(z)
            def fresh(*args, **kwargs):
                raise RuntimeError('fresh encoding')
            # A Mock's call history would keep the memory-mapped tensor open on Windows.
            with patch.object(visual_model, 'TrainingBank', new=fresh):
                report = {}
                with patch.dict(os.environ, {'SMS_REENCODE_IMAGES':'0'}):
                    features = visual_model.image_features(root,assets,'cpu',report)
                    self.assertTrue(report['reusedImages'])
                    self.assertEqual(report['trainingMemory']['storage'],'cpu-features')
                    self.assertEqual(features.shape,z.shape)
                with patch.dict(os.environ, {'SMS_REENCODE_IMAGES':'1'}):
                    with self.assertRaisesRegex(RuntimeError,'fresh encoding'):
                        visual_model.image_features(root,assets,'cpu',{})
                with patch.dict(os.environ, {'SMS_REENCODE_IMAGES':'0'}):
                    cache(z[:-1])
                    with self.assertRaisesRegex(RuntimeError,'fresh encoding'):
                        visual_model.image_features(root,assets,'cpu',{})


class BudgetTests(unittest.TestCase):
    def test_budget_is_measured_and_leaves_room_for_the_desktop(self):
        total = 12288 * MIB
        self.assertEqual(budget_bytes(11000 * MIB, total), 11000 * MIB - total // 10)
        # A busy card still yields a small working budget instead of zero.
        self.assertEqual(budget_bytes(900 * MIB, total), 256 * MIB)
        self.assertEqual(budget_bytes(11000 * MIB, total, 4096), 4096 * MIB)
        self.assertLessEqual(budget_bytes(total, total), int(total * .92))
        self.assertEqual(budget_bytes(4096 * MIB, 4096 * MIB), 4096 * MIB - 1024 * MIB)

    def test_cpu_is_always_available_and_auto_never_fails(self):
        self.assertEqual(resolve_device('cpu'), 'cpu')
        self.assertIn(resolve_device('auto'), ('cpu', 'cuda'))


class SceneryDescriptionTests(unittest.TestCase):
    def test_description_weight_and_mounting(self):
        hint = dict(category='structure', subcategory='beam', role='structural-edge', layer='back',
                    width=100, height=50, confidence=.9)
        small = dict(hint, width=8)
        values = feature_hints({0: hint, 1: small}, 3)
        self.assertGreater(float(values[0].sum()), float(values[1].sum()))
        self.assertEqual(float(values[2].sum()), 0.)
        self.assertIsNone(feature_hints({}, 2))
        self.assertEqual(mount_hint(hint, 'panel'), 'girder')
        self.assertEqual(mount_hint(small, 'panel'), 'panel')

    def test_descriptions_of_every_vocabulary_version_are_read(self):
        with tempfile.TemporaryDirectory(prefix='sms-') as home:
            file = Path(home)/'scenery-descriptions'/'descriptions.jsonl'
            file.parent.mkdir()
            rows = [dict(key=f'scenery/{name}.png', width=8, height=8, taxonomy=version)
                    for name, version in (('a', 0), ('b', 1), ('c', 2))]
            file.write_text('\n'.join(map(json.dumps, rows)), encoding='utf-8')
            assets = [dict(kind='scenery', name=f'{name}.PNG', width=8, height=side) for name, side in zip('abcb', (8, 8, 8, 9))]
            self.assertEqual(sorted(read_hints(Path(home)/'visual-cache', assets[:3])), [0, 1, 2])
            self.assertEqual(sorted(read_hints(Path(home)/'visual-cache', assets[3:])), [], 'another file by now')


class TrainingLockTests(unittest.TestCase):
    def test_a_tool_started_by_hand_waits_for_nobody_and_keeps_others_out(self):
        with tempfile.TemporaryDirectory(prefix='sms-') as home:
            self.assertIsNone(gpu_budget.training_lock(os.path.join(home, 'no-library')))
            lock = gpu_budget.training_lock(home)
            other = sqlite3.connect(os.path.join(home, 'training.sqlite'), timeout=0, isolation_level=None)
            with self.assertRaises(sqlite3.OperationalError):
                other.execute('BEGIN EXCLUSIVE')
            lock.close()
            other.execute('BEGIN EXCLUSIVE')
            with self.assertRaisesRegex(SystemExit, 'Another training, or a drawing of the Map AI, is using the graphics card'):
                gpu_budget.training_lock(home)
            other.close()


if __name__ == '__main__':
    unittest.main()
