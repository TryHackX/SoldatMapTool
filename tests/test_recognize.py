"""CPU-only tests for the map classification split and supervised examples."""
from pathlib import Path
import base64
import contextlib
import hashlib
import io
import json
import runpy
import sys
import tempfile
import unittest
from unittest.mock import patch

import torch

SCRIPTS = Path(__file__).resolve().parents[1] / 'scripts' / 'ai'
sys.path.insert(0, str(SCRIPTS))
from spatial_model import spatial_bank, train_spatial
from recognize import MODES, classify, independent_rows, train_recognizer


class RecognitionTests(unittest.TestCase):
    def test_db_is_available_to_the_classifier_without_creating_unseen_modes(self):
        torch.set_num_threads(1)
        rows = [dict(gameplay=[float(i%2), i/100.], context=[float(i%2)], mode='other',
                     key=str(i), recognitionMode='db' if i%2 else 'ctf',
                     unknown=False, manual=True) for i in range(84)]
        result = train_recognizer(rows, torch.zeros(len(rows),128), torch.ones(len(rows)))
        self.assertEqual(result['version'], 3)
        self.assertEqual(result['modes'][:7], ['ctf','symmetric','climb','trenchwars','other','rscs','db'])
        for i in range(len(rows)):
            scores = result['items'][str(i)][0]
            self.assertEqual(MODES[scores.index(max(scores))], rows[i]['recognitionMode'])
            self.assertEqual(scores[MODES.index('rpg')], 0)

    def test_duplicates_do_not_inflate_agreement(self):
        examples = [{'geometry': image, 'key': str(i), 'holdout': fold} for i, (image, fold) in enumerate([
            ('a', True), ('b', True), ('a', False), ('b', True), ('c', True)])]
        self.assertEqual(independent_rows(examples), [False, True, False, False, True])

    def test_holdout_labels_have_no_effect_on_predictions(self):
        torch.set_num_threads(1)
        rows = [dict(gameplay=[i / 100., i % 2], context=[i % 3], mode='other',
                     recognitionMode='ctf' if i % 2 else 'climb',
                     unknown=False, manual=i < 56) for i in range(84)]
        centers = torch.zeros(len(rows), 128)
        weights = torch.ones(len(rows))
        validation = torch.arange(len(rows)) >= 76
        scores, embedding, *_ = classify(rows, centers, weights, validation)
        self.assertEqual(embedding.shape, (84, 64))
        torch.testing.assert_close(scores.sum(1), weights)
        for r in rows[76:]:
            r.update(evaluation='climb', recognitionMode='rscs', manual=True)
        weights[76:] = 250
        after, *_ = classify(rows, centers, weights, validation)
        torch.testing.assert_close(scores, after, rtol=0, atol=0)

    def test_evaluation_uses_only_independent_held_predictions(self):
        torch.set_num_threads(1)
        rows = [dict(gameplay=[i / 100., i % 2], context=[i % 3], mode='ctf', key=f'{i:x}/123',
                     geometry=str(i), holdout=i >= 76, unknown=False, manual=False) for i in range(83)]
        rows[0].update(manual=True)  # training example, must not count
        rows[76].update(evaluation='climb')  # audited label differs from the source
        rows[77].update(evaluation='climb', geometry='0')  # seen in training
        rows[78].update(evaluation='ctf', geometry='76')  # mirrored duplicate
        rows[79].update(manual=True, recognitionMode='rscs')
        rows[80].update(unknown=True, evaluation='ctf')  # no weak target
        rows[81].update(unknown=True)
        centers = torch.zeros(len(rows), 128)
        weights = torch.ones(len(rows))
        validation = torch.arange(len(rows)) >= 76
        evaluation = {}
        metrics = train_recognizer(rows, centers, weights, validation, evaluation)

        def key(i):
            return hashlib.sha256(rows[i]['key'].encode()).hexdigest()

        def cases(group):
            return {case['id']: case['actual'] for case in evaluation[group]}

        self.assertEqual(cases('rows'), {key(76): 'climb', key(80): 'ctf'})
        self.assertEqual(cases('rowsOwner'), {key(79): 'rscs'})
        self.assertEqual(cases('rowsWeak'), {key(76): 'ctf', key(79): 'rscs', key(82): 'ctf'})
        for mode in MODES:
            guesses = [r['predicted'] for r in evaluation['rowsWeak'] if r['actual'] == mode]
            self.assertEqual(metrics[mode], [guesses.count(mode), len(guesses)])
        before = {name: list(entries) for name, entries in evaluation.items()}
        full = train_recognizer(rows, centers, weights, evaluation=evaluation)
        self.assertEqual(len(full['items']), len(rows))
        self.assertEqual(evaluation, before)

    def test_a_library_without_enough_known_modes_trains_without_a_recogniser(self):
        torch.set_num_threads(2)
        rasters = torch.zeros(136, 3, 40, 64, dtype=torch.uint8)
        for i in range(136):
            rasters[i, 0, i * 7 % 40:] = 255
        rows = [dict(holdout=i % 8 == 0, weight=1) for i in range(136)]
        with contextlib.redirect_stdout(io.StringIO()), patch('spatial_model.train_recognizer', return_value=None):
            report, recognition = train_spatial(rows, 'cpu', spatial_bank(bytearray(rasters.numpy().tobytes()), 'cpu'))
        self.assertIsNone(recognition)
        # The server takes a report without the key, not an empty one (src/shared/spatialModel.ts).
        self.assertNotIn('classifier', report)
        self.assertEqual((report['train'], report['validation']), (119, 17))

    def test_the_driver_writes_report_and_recognition_and_leaves_a_small_library_alone(self):
        script = str(SCRIPTS / 'train_generator.py')
        with tempfile.TemporaryDirectory() as folder:
            source, target = Path(folder, 'samples.jsonl'), Path(folder, 'model.json')

            def run(count):
                row = dict(raster=base64.b64encode(bytes(3 * 40 * 64)).decode('ascii'), holdout=False, weight=1)
                source.write_text('\n'.join([json.dumps(row)] * count), encoding='utf-8')
                with patch.object(sys, 'argv', [script, str(source), str(target), 'cpu']), contextlib.redirect_stdout(io.StringIO()):
                    runpy.run_path(script)

            with self.assertRaisesRegex(SystemExit, 'Too few maps'):
                run(127)
            self.assertFalse(target.exists())
            with patch('spatial_model.train_spatial', return_value=({'used': 128}, {'items': {}})) as train:
                run(128)
            self.assertEqual(len(train.call_args.args[2]), 128)
            written = json.loads(target.read_text(encoding='utf-8'))
            self.assertEqual((written['version'], written['device'], written['spatial'], written['recognition']), (1, 'cpu', {'used': 128}, {'items': {}}))


if __name__ == '__main__':
    unittest.main()
