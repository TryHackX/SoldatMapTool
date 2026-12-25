"""The trainers of the Map AI on a tiny artificial library, on the processor: what a short lack of memory, a
broken number or a full disk costs, and what the report says about the installed network."""
import contextlib
import functools
import gc
import io
import json
import os
import shutil
import sys
import tempfile
import threading
import time
import unittest
from unittest import mock

import numpy as np
import torch

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path[:0] = [os.path.join(ROOT, 'scripts', 'ai'), os.path.join(ROOT, 'scripts', 'ai', 'mapgen'), os.path.join(ROOT, 'tests')]

import data  # noqa: E402
import flow  # noqa: E402
import latents  # noqa: E402
import preference  # noqa: E402
import steps  # noqa: E402
import tiny_library  # noqa: E402
import train_autoencoder  # noqa: E402
import train_flow  # noqa: E402
import train_objects  # noqa: E402
from clock import Clock  # noqa: E402


class Ticks(Clock):
    """A second for every step, however busy the computer is."""

    def read(self):
        self.seconds += 1
        return self.seconds


def full():
    return torch.OutOfMemoryError('CUDA out of memory')


def finite(network):
    return all(bool(torch.isfinite(v).all()) for v in network.values())


class StepsTest(unittest.TestCase):
    def setUp(self):
        torch.manual_seed(1)
        self.net = torch.nn.Linear(4, 1)
        self.x = torch.randn(8, 4)
        self.quiet = contextlib.redirect_stdout(io.StringIO())
        self.out = self.quiet.__enter__()
        self.addCleanup(self.quiet.__exit__, None, None, None)

    def stepper(self, net):
        return steps.Steps('Test', net, torch.optim.SGD(net.parameters(), lr=.1), 1.)

    def test_a_batch_that_does_not_fit_is_learned_from_in_pieces(self):
        other = torch.nn.Linear(4, 1)
        other.load_state_dict(self.net.state_dict())
        sizes = []

        def learn(net, most):
            def of(part):
                sizes.append(len(self.x[part]))
                if len(self.x[part]) > most:
                    raise full()
                return net(self.x[part]).square().sum() / len(self.x)
            return of
        whole = self.stepper(self.net)(8, learn(self.net, 8))
        pieces = self.stepper(other)(8, learn(other, 3))
        self.assertEqual(sizes, [8, 8, 4, 2, 2, 2, 2])
        self.assertAlmostEqual(whole, pieces, places=5)
        for a, b in zip(self.net.parameters(), other.parameters()):
            self.assertTrue(torch.allclose(a, b, atol=1e-6))

    def test_a_loss_that_is_no_number_never_reaches_the_weights(self):
        step = self.stepper(self.net)
        before = self.net.weight.detach().clone()
        for broken in (float('inf'), float('nan')):
            self.assertIsNone(step(8, lambda part: self.net(self.x[part]).sum() * broken))
        self.assertTrue(torch.equal(self.net.weight, before))
        self.assertIsNotNone(step(8, lambda part: self.net(self.x[part]).square().mean()))
        self.assertFalse(torch.equal(self.net.weight, before))
        self.assertTrue(finite(self.net.state_dict()))

    def test_batches_that_keep_failing_end_the_trainer(self):
        step = self.stepper(self.net)

        def never(part):
            raise full()
        for _ in range(step.IN_A_ROW - 1):
            self.assertIsNone(step(1, never))
        # One that works in between starts the count anew.
        self.assertIsNotNone(step(1, lambda part: self.net(self.x[part]).square().mean()))
        for _ in range(step.IN_A_ROW - 1):
            step(1, never)
        with self.assertRaisesRegex(RuntimeError, '20 batches in a row could not be learned from, the last one does not fit'):
            step(1, never)

    def test_batches_are_made_while_the_step_runs_and_the_thread_ends_with_the_loop(self):
        made, threads = [], threading.active_count()

        def source():
            for i in range(100):
                made.append(i)
                yield i
        seen = []
        for item in steps.ahead(source()):
            seen.append(item)
            if item == 1:
                # Still busy with this one: the next ones are made meanwhile, but not all of them.
                until = time.monotonic() + 10
                while len(made) < 5 and time.monotonic() < until:
                    time.sleep(.01)
                self.assertTrue(5 <= len(made) <= 7, made)
            if item == 3:
                break
        self.assertEqual(seen, [0, 1, 2, 3])
        self.assertEqual(threading.active_count(), threads)
        self.assertEqual(list(steps.ahead(iter([5, 6]))), [5, 6])

        def broken():
            yield 1
            raise ValueError('a damaged map')
        with self.assertRaisesRegex(ValueError, 'a damaged map'):
            list(steps.ahead(broken()))

    def test_a_checkpoint_is_written_every_ten_minutes_and_a_full_disk_only_costs_it(self):
        with tempfile.TemporaryDirectory(prefix='sms-') as folder:
            file = os.path.join(folder, 'net.ckpt')
            checkpoint = steps.Checkpoint(file)
            saved = lambda: torch.load(file, weights_only=True)['elapsed'] if os.path.exists(file) else None
            seen = []
            for elapsed in (120., 599., 600., 720., 1190., 1201.):
                checkpoint.write(dict(elapsed=elapsed))
                seen.append(saved())
            self.assertEqual(seen, [None, None, 600., 600., 600., 1201.])
            with mock.patch('torch.save', side_effect=RuntimeError('No space left on device')):
                checkpoint.write(dict(elapsed=2000.))
            self.assertEqual((saved(), os.listdir(folder)), (1201., ['net.ckpt']))
            self.assertIn('No space left on device', self.out.getvalue())
            # The next look tries again, and an early stop does not wait for its time.
            checkpoint.write(dict(elapsed=2100.))
            checkpoint.write(dict(elapsed=2101.), now=True)
            self.assertEqual(saved(), 2101.)

    def test_a_checkpoint_is_read_only_by_the_run_that_wrote_it(self):
        with tempfile.TemporaryDirectory(prefix='sms-') as folder:
            file = os.path.join(folder, 'net.ckpt')
            self.assertIsNone(steps.Checkpoint(None).read('one'))
            self.assertIsNone(steps.Checkpoint(file).read('one'))
            steps.Checkpoint(file).write(dict(identity='one', elapsed=700.))
            self.assertIsNone(steps.Checkpoint(file).read('two'))
            checkpoint = steps.Checkpoint(file)
            self.assertEqual(checkpoint.read('one')['elapsed'], 700.)
            # The next one is due ten minutes after the one it went on from.
            checkpoint.write(dict(identity='one', elapsed=1200.))
            self.assertEqual(steps.Checkpoint(file).read('one')['elapsed'], 700.)
            with open(file, 'wb') as out:
                out.write(b'half of a file')
            self.assertIsNone(steps.Checkpoint(file).read('one'))
            self.assertIn('is ignored', self.out.getvalue())

    def test_the_best_weights_are_kept_and_a_run_without_better_ones_ends(self):
        best, weight = steps.Best(2, .1), self.net.state_dict()['weight']
        looks = []
        for step, score in enumerate((3., 2., 1.95, 1., 1.2, .95)):
            weight.fill_(step)
            looks.append(best.look(self.net, step, score, dict(ctf=score)))
        self.assertEqual(looks, [False, False, False, False, False, True])
        self.assertEqual((best.score, best.step, best.modes), (1., 3, dict(ctf=1.)))
        self.assertTrue((best.weights['weight'] == 3).all())
        # What a checkpoint keeps of it is all of it.
        other = steps.Best(2, .1)
        other.restore(best.state())
        self.assertEqual((other.score, other.step, other.stale, other.weights), (best.score, best.step, best.stale, best.weights))

    def test_the_learning_rate_warms_up_and_follows_the_clock(self):
        self.assertAlmostEqual(steps.rate(1., 0, 0., 100.), 1 / 300)
        self.assertAlmostEqual(steps.rate(1., 999, 0., 100.), 1.)
        self.assertAlmostEqual(steps.rate(1., 999, 50., 100.), .525)
        self.assertAlmostEqual(steps.rate(1., 999, 130., 100.), .05)
        self.assertAlmostEqual(steps.rate(1., 999, 0., 100., gentle=True), .5)

    def test_pairs_are_of_one_kind(self):
        kind = lambda i: i % 5
        pairs = steps.twins([0, 1, 2, 3, 4], [11, 12, 13, 16, 18], kind, np.random.default_rng(1))
        self.assertEqual(sorted(a for a, _ in pairs), [1, 2, 3])
        self.assertTrue(all(kind(a) == kind(b) and b > 10 for a, b in pairs))

    def test_the_curves_of_a_long_training_are_thinned_and_keep_their_end(self):
        looks = [(step, 1., .5, step * 60, .5 - step / 1000, .4) for step in range(1, 171)]
        curve = steps.curve_of([(0, 1., .5, 0)] + looks)
        self.assertEqual(curve[-1], [10200, .5 - .17, .4])
        self.assertTrue(50 <= len(curve) <= 60, len(curve))
        self.assertEqual({b[0] - a[0] for a, b in zip(curve, curve[1:])}, {180})
        self.assertEqual(steps.curve_of([]), [])


class TrainersTest(unittest.TestCase):
    """Whole short runs of the three trainers."""

    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory(prefix='sms-')
        cls.addClassCleanup(cls.temp.cleanup)
        cls.addClassCleanup(gc.collect)  # closes the mapped files of the runs, which Windows would not delete
        cls.dataset, cls.latents = os.path.join(cls.temp.name, 'dataset'), os.path.join(cls.temp.name, 'latents')
        tiny_library.write_library(cls.dataset)
        tiny_library.write_latents(cls.latents, 276)

    def run_trainer(self, trainer, name, count, *args, every=5):
        """(report, saved file, what it printed) of a run whose time is over after `count` steps."""
        out, text = os.path.join(self.temp.name, name + '.pt'), io.StringIO()
        inputs = [self.dataset] if trainer is train_autoencoder else [self.dataset, self.latents]
        with mock.patch.object(sys, 'argv', ['trainer', *inputs, out, 'cpu', '--minutes', str(count / 60), *args]), \
                mock.patch.object(trainer, 'Clock', Ticks), mock.patch.object(trainer, 'CHECK_EVERY', every), mock.patch.object(os, '_exit'), contextlib.redirect_stdout(text):
            trainer.main()
        with open(out[:-3] + '.json', encoding='utf-8') as f:
            report = json.load(f, parse_constant=lambda name: self.fail(name + ' in the report'))
        return report, torch.load(out, weights_only=True), text.getvalue()

    FLOW = ('--width', '32', '--depth', '1', '--cells', '2048')
    OBJECTS = ('--width', '64', '--layers', '1', '--tokens', '1000')

    def test_the_encoder_writes_what_the_two_networks_read(self):
        coder = train_autoencoder.AutoEncoder(encoder=(16, 16, 16), decoder=(16, 16, 16))
        weights, out = os.path.join(self.temp.name, 'small.pt'), os.path.join(self.temp.name, 'encoded')
        torch.save(dict(config=coder.config, model=coder.state_dict()), weights)

        def encode(*args):
            # Two cores leave none for helper processes.
            with mock.patch.object(sys, 'argv', ['latents', self.dataset, weights, out, 'cpu', *args]), mock.patch.object(os, 'cpu_count', lambda: 2), \
                    mock.patch.object(os, '_exit'), contextlib.redirect_stdout(io.StringIO()):
                latents.main()
            with open(os.path.join(out, 'latents.json'), encoding='utf-8') as f:
                return json.load(f)
        first = encode()
        self.assertEqual((first['count'], first['dataset'], len(np.load(os.path.join(out, 'signatures.npy')))), (276, 'tiny', 276))
        library = data.Library(self.dataset)
        bank = flow.LatentBank(out, library)
        # The scale is that of the maps learned from, so read back they have mean 0 and spread 1.
        learned = torch.stack([bank.normalise(bank.grid(i)[None])[0] for i in range(258)])
        self.assertTrue(torch.allclose(learned.mean((0, 2, 3)), torch.zeros(16), atol=.01))
        self.assertTrue(torch.allclose(learned.std((0, 2, 3)), torch.ones(16), atol=.02))
        # Every map lies on its canvas in one piece, as it is or mirrored.
        x, modes, *_, styles = bank.batch(bank.canvas[0], np.array([0, 1]), np.array([False, True]))
        self.assertEqual((len(x), modes.tolist(), len(styles)), (2, bank.mode[:2].tolist(), 2))
        self.assertFalse(torch.equal(bank.grid(1), bank.grid(1, True)))
        # 86 maps of a mode are few: they come up more often than their weight says.
        self.assertTrue(np.allclose(bank.weight, (1000 / 86) ** .5))
        # While the autoencoder is kept, so is the scale the installed networks read.
        stats = os.path.join(self.temp.name, 'kept.json')
        kept = dict(mean=[.5] * 16, std=[2.] * 16, empty=[.1] * 16)
        with open(stats, 'w', encoding='utf-8') as f:
            json.dump(kept, f)
        del bank  # Windows does not replace a file that is mapped
        self.assertEqual({key: value for key, value in encode('--stats', stats).items() if key in kept}, kept)

    def test_the_map_network_survives_short_memory_a_broken_loss_and_a_full_disk(self):
        real, save, calls = train_flow.flow_loss, torch.save, []

        def loss(net, x, *args, **kwargs):
            if torch.is_grad_enabled():
                calls.append(len(x))
                if len(calls) > 5 and len(x) > 4:
                    raise full()
                if len(calls) == 4:
                    return real(net, x, *args, **kwargs) * float('inf')
            return real(net, x, *args, **kwargs)

        def disk(state, file):
            if '.ckpt' in file:
                raise RuntimeError('No space left on device')
            return save(state, file)
        with mock.patch.object(train_flow, 'flow_loss', loss), mock.patch.object(torch, 'save', disk), \
                mock.patch.object(steps.Checkpoint, 'EVERY', 0.):
            report, saved, text = self.run_trainer(train_flow, 'flow', 20, *self.FLOW, '--patience', '1000', '--checkpoint', os.path.join(self.temp.name, 'flow.ckpt'))
        self.assertIn(4, calls[6:])
        self.assertIn('did not fit the memory at once, the last one was learned from in 2 pieces', text)
        self.assertEqual(report['steps'], 19)
        self.assertTrue(finite(saved['model']))
        self.assertIn('left out 1 batch(es), the last one gave a loss or a gradient that is no number', text)
        self.assertIn('The checkpoint could not be saved (RuntimeError: No space left on device). The training goes on.', text)
        self.assertRegex(text, r'18 pairs of like maps: held out [\d.]+, learned from [\d.]+')
        # Every mode has a number of its own, and together they are the score that chooses the weights.
        modes = report['perMode']
        self.assertEqual({mode: row['maps'] for mode, row in modes.items()}, dict(ctf=6, climb=6, trenchwars=6))
        self.assertAlmostEqual(sum(row['loss'] for row in modes.values()) / 3, report['heldOutLoss'], places=5)
        self.assertIsNone(report['compared'])
        self.assertEqual(len(saved['styles']), 258)
        # As many maps it learns from are scored at every check. These here are noise, so both are alike.
        self.assertEqual(len(report['curve']), len(report['history']))
        self.assertAlmostEqual(report['curve'][-1][1], report['history'][-1][2], places=5)
        self.assertAlmostEqual(report['curve'][-1][2] / report['curve'][-1][1], 1, places=1)

    def test_a_map_excluded_while_the_training_was_interrupted_is_not_learned_from_any_more(self):
        """Its row stays in the export with weight 0 (scripts/ai/mapgen/forget.ts, leaveOut)."""
        dataset = os.path.join(self.temp.name, 'left-out')
        shutil.copytree(self.dataset, dataset)
        file, out = os.path.join(dataset, 'maps.jsonl'), range(0, 200, 2)
        with open(file, encoding='utf-8') as f:
            rows = [json.loads(line) for line in f]
        for i in out:
            rows[i]['weight'] = 0
            rows[i]['props'][0]['file'] = 'only-there.png'
        with open(file, 'w', encoding='utf-8', newline='\n') as f:
            f.writelines(json.dumps(row) + '\n' for row in rows)
        real, drawn = flow.LatentBank.batch, set()

        def batch(bank, canvas, ids, mirrored):
            drawn.update(int(i) for i in ids)
            return real(bank, canvas, ids, mirrored)
        with mock.patch.object(self, 'dataset', dataset), mock.patch.object(flow.LatentBank, 'batch', batch):
            _, saved, _ = self.run_trainer(train_flow, 'left-out', 40, *self.FLOW, every=100)
            self.assertEqual(len(saved['styles']), 258 - len(out))
            self.assertGreater(len(drawn), 100)
            self.assertFalse(drawn & set(out))
            _, saved, _ = self.run_trainer(train_objects, 'left-out-objects', 2, *self.OBJECTS)
            self.assertEqual(saved['vocabulary']['assets'], ['tree.png'])
        library = data.Library(dataset)
        crops = data.Crops(library, data.split(library)[0])
        self.assertEqual({i for i, share in enumerate(crops.draw) if share == 0}, set(out))

    def test_a_map_network_from_scratch_is_scored_beside_the_installed_one(self):
        first, _, _ = self.run_trainer(train_flow, 'installed', 20, *self.FLOW)
        report, _, _ = self.run_trainer(train_flow, 'new', 5, *self.FLOW, '--compare', os.path.join(self.temp.name, 'installed.pt'))
        both = report['compared']
        self.assertEqual(both['maps'], 18)
        self.assertAlmostEqual(both['installed']['loss'], first['heldOutLoss'], places=5)
        self.assertAlmostEqual(both['installed']['perMode']['climb']['loss'], first['perMode']['climb']['loss'], places=5)
        self.assertEqual(both['now'], dict(loss=report['heldOutLoss'], perMode=report['perMode']))
        # One of another size cannot be scored, which costs the comparison and not the training.
        other, _, text = self.run_trainer(train_flow, 'wide', 2, '--width', '64', '--depth', '1', '--cells', '1024',
                                          '--compare', os.path.join(self.temp.name, 'installed.pt'))
        self.assertIsNone(other['compared'])
        self.assertIn('cannot be compared (it has another size)', text)
        # A network that trains on is compared with what it started from.
        further, _, _ = self.run_trainer(train_flow, 'further', 5, *self.FLOW, '--init', os.path.join(self.temp.name, 'installed.pt'))
        self.assertAlmostEqual(further['compared']['installed']['loss'], first['heldOutLoss'], places=5)
        self.assertLessEqual(further['compared']['now']['loss'], further['compared']['installed']['loss'])
        # One that cannot be trained on ends the run at once, instead of hours of another training.
        with self.assertRaisesRegex(SystemExit, r'map network cannot be trained on \(it has another size\)'):
            self.run_trainer(train_flow, 'other', 2, '--width', '64', '--depth', '1', '--init', os.path.join(self.temp.name, 'installed.pt'))
        self.assertFalse(os.path.exists(os.path.join(self.temp.name, 'other.pt')))

    def test_extra_lessons_draw_the_maps_of_one_mode_and_are_judged_on_its_held_out_maps(self):
        self.latents = os.path.join(self.temp.name, 'alike')
        tiny_library.write_latents(self.latents, 276, 'climb')
        self.run_trainer(train_flow, 'shared', 10, *self.FLOW)
        shared, real, drawn = os.path.join(self.temp.name, 'shared.pt'), flow.LatentBank.batch, []

        def batch(bank, canvas, ids, mirrored):
            if torch.is_grad_enabled():  # not a look at the held-out maps
                drawn.extend(bank.mode[ids].tolist())
            return real(bank, canvas, ids, mirrored)
        lessons = ('--init', shared, '--focus', 'climb', '--lr', '.02')
        with mock.patch.object(flow.LatentBank, 'batch', batch):
            report, saved, _ = self.run_trainer(train_flow, 'taught', 30, *self.FLOW, *lessons, every=10)
        climb = data.MODES.index('climb')
        self.assertGreater(sum(mode == climb for mode in drawn), .7 * len(drawn))
        self.assertGreater(len(set(drawn)), 1, 'the other modes are not forgotten')
        judged = report['lesson']
        self.assertEqual((judged['mode'], judged['maps'], set(report['perMode'])), ('climb', 6, {'climb'}))
        self.assertLess(judged['now'], .98 * judged['shared'])
        self.assertNotIn('earlier', judged)
        # Only the weights, in half precision.
        self.assertEqual(set(saved), {'config', 'model', 'report'})
        self.assertEqual({v.dtype for v in saved['model'].values()}, {torch.float16})
        self.assertLess(os.path.getsize(os.path.join(self.temp.name, 'taught.pt')), .6 * os.path.getsize(shared))
        # Another round of lessons starts from the shared network again and is judged beside the first one too.
        again, _, _ = self.run_trainer(train_flow, 'again', 2, *self.FLOW, *lessons, '--lesson', os.path.join(self.temp.name, 'taught.pt'))
        self.assertAlmostEqual(again['lesson']['shared'], judged['shared'], places=5)
        self.assertAlmostEqual(again['lesson']['earlier'], judged['now'], places=5)
        # A run that finds nothing better ends with what it started from.
        nothing, _, _ = self.run_trainer(train_flow, 'nothing', 2, *self.FLOW, *lessons, every=1000)
        self.assertAlmostEqual(nothing['lesson']['now'], nothing['lesson']['shared'], places=3)

    def lesson_from(self, name, correction, *args, count=21):
        """The report of a lesson from 40 corrected drawings, given to the network `ready`."""
        shared = os.path.join(self.temp.name, 'ready.pt')
        if not os.path.exists(shared):
            self.run_trainer(train_flow, 'ready', 20, *self.FLOW, '--lr', '.01', every=20)
        pairs = [os.path.join(self.temp.name, name + part) for part in ('-pairs', '-latents')]
        tiny_library.write_pairs(*pairs, 40, correction)
        return self.run_trainer(train_flow, name, count, *self.FLOW, '--init', shared, '--pairs', *pairs, '--lr', '.01', *args, every=10)

    def test_a_lesson_from_corrected_drawings_teaches_what_the_corrections_have_in_common(self):
        def alike(rng, k):
            return 2. * np.where(np.arange(16) % 3, 1, -1)
        with mock.patch.object(train_flow, 'FORGETS', 1.05):
            report, saved, text = self.lesson_from('alike', alike)
            judged = report['lesson']
            self.assertIn('Corrected drawings: 30 to learn from, 10 held out', text)
            self.assertEqual((judged['mode'], judged['maps'], judged['better']), ('corrections', 10, 10))
            self.assertLess(judged['now'], .97 * judged['shared'])
            self.assertEqual(set(saved), {'config', 'model', 'report'})
            self.assertEqual({v.dtype for v in saved['model'].values()}, {torch.float16})
            again, _, _ = self.lesson_from('again', alike, '--lesson', os.path.join(self.temp.name, 'alike.pt'), count=2)
            self.assertAlmostEqual(again['lesson']['earlier'], judged['now'], places=5)
            # A pair whose map was excluded while the training was interrupted is not learned from any more (forget.ts, leaveOut).
            folder, latents_of = (os.path.join(self.temp.name, 'alike' + part) for part in ('-pairs', '-latents'))
            with open(os.path.join(folder, 'maps.jsonl'), encoding='utf-8') as f:
                rows = [json.loads(line) for line in f]
            with open(os.path.join(folder, 'maps.jsonl'), 'w', encoding='utf-8', newline='\n') as f:
                f.writelines(json.dumps(dict(row, weight=0) if i // 2 in (20, 39) else row) + '\n' for i, row in enumerate(rows))
            left = preference.Pairs(folder, latents_of, 10 ** 6)
            self.assertEqual((left.count(False), left.count(True)), (28, 10))
            self.assertFalse({20, 39} & {int(k) for ids, _ in left.groups[False].values() for k in ids})
            # Corrections with nothing in common teach nothing about the next one: nine of ten would have to be better.
            other, _, _ = self.lesson_from('no-rule', lambda rng, k: 2 * np.sign(rng.normal(size=16)))
            self.assertLess(other['lesson']['better'], 9)
        # A lesson that costs the other maps something ends, and what is taken is from before that.
        with mock.patch.object(train_flow, 'FORGETS', .5):
            report, _, _ = self.lesson_from('dear', alike, count=20)
        self.assertEqual((report['steps'], report['bestStep']), (10, 0))
        self.assertAlmostEqual(report['lesson']['now'], report['lesson']['shared'], places=3)

    def test_the_preference_counts_the_corrected_cells_alone_and_is_content_once_the_difference_is_clear(self):
        torch.manual_seed(1)
        drawn, noise, t = torch.randn(2, 16, 4, 4), torch.randn(2, 16, 4, 4), torch.tensor([.3, .7])
        mask = torch.zeros(2, 1, 4, 4)
        mask[:, :, 1:3, 1:3] = 1
        corrected = drawn + mask

        def net(answer):
            return lambda x, *_: answer + 0 * x
        zero = net(torch.zeros(1))
        there = preference.both_errors(zero, drawn, corrected, mask, t, noise, (), drawn, drawn)
        elsewhere = preference.both_errors(zero, drawn + 5 * (1 - mask), corrected - 3 * (1 - mask), mask, t, noise, (), drawn, drawn)
        for a, b in zip(there, elsewhere):
            self.assertTrue(torch.allclose(a, b))
        self.assertAlmostEqual(there[0][0].item(), (drawn - noise)[0, :, 1:3, 1:3].square().mean().item(), places=5)

        before = (torch.tensor([1.]), torch.tensor([1.2]))

        def slope(a, b):
            now = [torch.tensor([v], requires_grad=True) for v in (a, b)]
            loss = preference.preference_loss(now, before)
            loss.sum().backward()
            return loss.item(), now[0].grad.item(), now[1].grad.item()
        start, up, down = slope(1., 1.2)
        self.assertAlmostEqual(start, .055 * np.log(2), places=5)
        self.assertAlmostEqual(down, .5, places=5)
        self.assertAlmostEqual(up, -.5, places=5)
        # Both errors falling alike prefers nothing, and a clear difference is not driven further.
        self.assertAlmostEqual(slope(.9, 1.1)[0], start, places=5)
        self.assertLess(slope(1., .9)[2], .01)

    def test_an_interrupted_map_network_goes_on_from_its_checkpoint(self):
        ckpt = os.path.join(self.temp.name, 'stop.ckpt')
        real, looks = steps.Checkpoint.write, []

        def write(self_, state, now=False):
            real(self_, state, True)
            looks.append(state['step'])
            if len(looks) == 3:
                raise KeyboardInterrupt
        with mock.patch.object(steps.Checkpoint, 'write', write), self.assertRaises(KeyboardInterrupt):
            self.run_trainer(train_flow, 'stop', 100, *self.FLOW, '--checkpoint', ckpt)
        report, saved, text = self.run_trainer(train_flow, 'stop', 22, *self.FLOW, '--checkpoint', ckpt)
        self.assertIn('Map network resumed at step 15 after', text)
        self.assertEqual(report['steps'], 22)
        self.assertTrue(finite(saved['model']) and report['perMode'])

    def test_the_objects_network_splits_batches_and_is_compared_on_what_both_know(self):
        real, sizes = train_objects.ObjectsNet.loss, []

        def loss(net, tokens, *args):
            if torch.is_grad_enabled():
                sizes.append(len(tokens))
                if len(tokens) > 2:
                    raise full()
                if len(sizes) == 9:
                    value, parts = real(net, tokens, *args)
                    return value * float('nan'), parts
            return real(net, tokens, *args)
        with mock.patch.object(train_objects.ObjectsNet, 'loss', loss):
            first, saved, text = self.run_trainer(train_objects, 'objects', 20, *self.OBJECTS)
        self.assertEqual(first['steps'], 19)
        self.assertTrue(finite(saved['model']))
        self.assertIn('Objects network: left out 1 batch(es)', text)
        self.assertEqual({mode: row['maps'] for mode, row in first['perMode'].items()}, dict(ctf=6, climb=6, trenchwars=6))
        self.assertRegex(text, r'18 pairs of like maps: held out [\d.]+, learned from [\d.]+')
        # The installed network calls the only picture by another name, as after a change of the library.
        # What that costs it is no fault of its network, so the score is that of the same names.
        installed = os.path.join(self.temp.name, 'objects.pt')
        same, _, _ = self.run_trainer(train_objects, 'again', 2, *self.OBJECTS, '--compare', installed)
        saved['vocabulary']['assets'] = ['another.png']
        torch.save(saved, installed)
        renamed, _, _ = self.run_trainer(train_objects, 'renamed', 2, *self.OBJECTS, '--compare', installed)
        self.assertEqual(same['compared']['maps'], 18)
        self.assertLessEqual(same['compared']['installed']['loss'], first['heldOutLoss'])
        self.assertLess(abs(renamed['compared']['installed']['loss'] - same['compared']['installed']['loss']), .1)
        self.assertGreater(renamed['compared']['now']['loss'], renamed['compared']['installed']['loss'])
        with self.assertRaisesRegex(SystemExit, r'objects network cannot be trained on \(it has another size\)'):
            self.run_trainer(train_objects, 'other', 2, '--width', '64', '--layers', '2', '--tokens', '1000', '--init', installed)

    def test_the_autoencoder_is_judged_on_maps_the_installed_one_did_not_learn_from(self):
        tiny = ('--batch', '4', '--workers', '0', '--crop', '144')
        small = mock.patch.object(train_autoencoder, 'AutoEncoder',
                                  functools.partial(train_autoencoder.AutoEncoder, encoder=(16, 16, 16), decoder=(16, 16, 16)))
        for patch in (small, mock.patch.object(train_autoencoder, 'PROBE', 12)):
            patch.start()
            self.addCleanup(patch.stop)
        self.run_trainer(train_autoencoder, 'coder', 4, *tiny, every=2)
        lineage = os.path.join(self.temp.name, 'lineage.json')
        with open(lineage, 'w', encoding='utf-8') as f:
            # It learned from every training map and from eight of the eighteen held-out ones.
            json.dump(dict(encoder=[tiny_library.row(i, False)['key'] for i in range(266)]), f)
        blocked = os.path.join(self.temp.name, 'coder.pt', 'sheet.png')
        report, saved, text = self.run_trainer(train_autoencoder, 'coder2', 4, *tiny, '--sheet', blocked,
                                               '--compare', os.path.join(self.temp.name, 'coder.pt'), '--lineage', lineage, every=2)
        both = report['compared']
        self.assertEqual(both['maps'], 10)
        self.assertEqual(set(both['installed']), set(both['now']))
        self.assertTrue(0 <= both['installed']['edge'] <= 1 and both['installed']['colour'] > 0)
        # The picture to look at cannot be written there: the network is finished all the same.
        self.assertIn('The picture of the reconstructions could not be drawn', text)
        self.assertTrue(finite(saved['model']))


if __name__ == '__main__':
    unittest.main()
