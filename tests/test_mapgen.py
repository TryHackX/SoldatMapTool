"""Unit tests of the Map AI's Python side. They run on the CPU with tiny networks."""
import hashlib
import math
import os
import sys
import unittest

import numpy as np
import torch

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'scripts', 'ai'))
sys.path.insert(0, os.path.join(ROOT, 'scripts', 'ai', 'mapgen'))

import data  # noqa: E402
import flow  # noqa: E402
import objects  # noqa: E402
from autoencoder import AutoEncoder, decode_map, encode_map, kl_loss, reconstruction_loss, scores  # noqa: E402
import steps  # noqa: E402


def raw_map(height=64, width=96):
    """A small raster: a floor with a deadly strip, a visual wall, colour, scenery and two starts."""
    raw = np.zeros((len(data.PLANES), height, width), np.uint8)
    raw[0, 40:, :] = 1
    raw[0, 40:44, 30:50] = 6
    raw[1, 20:40, 10:20] = 1
    raw[2] = np.where(raw[0] > 0, 255, 0)
    raw[3:6, 40:] = [[[120]], [[90]], [[60]]]
    raw[6] = np.where((raw[0] > 0) | (raw[1] > 0), 255, 0)
    raw[9, 30:40, 60:80] = 200
    # A plain texture: slopes 1, 0, 0, 1.
    raw[data.SLOPE_AT:data.SLOPE_AT + 4] = np.array([176, 128, 128, 176], np.uint8)[:, None, None]
    spawns = np.array([[1, 40., 140.], [6, 300., 150.]], np.float32)
    return np.concatenate((raw, data.splat_markers(spawns, 0, 0, 0, 0, width, height)))


class DataTest(unittest.TestCase):
    def test_features_and_back(self):
        raw = torch.from_numpy(raw_map())[None]
        x = data.featurise(raw)
        self.assertEqual(x.shape, (1, data.FEATURES, 64, 96))
        self.assertTrue(torch.all(x[:, data.SLICES['kind']].sum(1) == 1))
        # Perfect logits come back as the same planes.
        logits = torch.where(x > .5, 12., -12.)
        logits[:, data.SLICES['rgba']] = torch.logit(x[:, data.SLICES['rgba']].clamp(1e-4, 1 - 1e-4))
        logits[:, data.SLICES['cover']] = torch.logit(x[:, data.SLICES['cover']].clamp(1e-4, 1 - 1e-4))
        logits[:, data.SLICES['slope']] = x[:, data.SLICES['slope']]
        logits[:, data.SLICES['picture']] = x[:, data.SLICES['picture']]
        logits[:, data.SLICES['shift']] = x[:, data.SLICES['shift']]
        planes, scenery, markers, texture = data.defeaturise(logits)
        self.assertEqual(texture.shape, (1, 12, 64, 96))
        # Plain slopes come back as their bytes, the steady displacement as a full vector at phase zero.
        self.assertEqual(texture[0, :4, 50, 40].tolist(), [176, 128, 128, 176])
        self.assertEqual(texture[0, 8:, 50, 40].tolist(), [255, 128, 255, 128])
        # Plain ground says nothing about the phase of the picture.
        self.assertEqual(texture[0, 4:8, 50, 40].tolist(), [128, 128, 128, 128])
        self.assertTrue(torch.equal(planes[0, 0], raw[0, 0]))
        self.assertTrue(torch.equal(planes[0, 1], raw[0, 1]))
        self.assertLessEqual((planes[0, 3:7].int() - raw[0, 3:7].int()).abs().max().item(), 1)
        self.assertEqual(planes[0, 7:9].abs().sum().item(), 0)
        self.assertEqual(scenery.shape, (1, 3, 64, 96))
        self.assertEqual(markers.shape, (1, len(data.MARKERS), 64, 96))

    def test_mirror_swaps_the_teams(self):
        raw = raw_map()
        raw[0, 0:4, 0:4] = 12   # Alpha players only
        raw[7, 40:, :] = 16
        raw[data.SLOPE_AT + 1, 40:, :] = 150   # the texture leans one way
        raw[data.PHASE_AT, 40:, :] = 10
        shift = data.mirror_shift(100, 128)   # a map 400 units wide: 3.125 repeats
        self.assertEqual(shift, 32)
        flipped = data.mirror(raw, shift)
        self.assertEqual(flipped[0, 0, -1], 14)   # Bravo players only
        self.assertEqual(flipped[7, 50, 0], 240)  # the texture runs the other way
        self.assertEqual(flipped[data.SLOPE_AT + 1, 50, 0], 106)   # and leans the other way
        self.assertEqual(flipped[data.SLOPE_AT, 50, 0], 176)       # but is not flipped
        self.assertEqual(flipped[data.PHASE_AT, 50, 0], (shift - 10) % 256)
        base = len(data.PLANES)
        self.assertTrue(np.array_equal(flipped[base + 1], raw[base + 2][:, ::-1]))
        self.assertTrue(np.array_equal(flipped[base + 4], raw[base + 3][:, ::-1]))
        self.assertTrue(np.array_equal(data.mirror(flipped, shift), raw))

    def test_texture_field_features(self):
        raw = raw_map()
        # The right half of the floor bends its texture and shows a chosen part of the picture.
        raw[data.SLOPE_AT + 1, 40:, 48:] = 128 + 24   # du/dy = 0.5
        raw[data.PHASE_AT, 40:, :] = 64                # a quarter turn of u
        raw[data.PHASE_AT + 1, 40:, :] = 0
        raw[7, 40:, :] = 128                           # displaced by half a repeat
        # An invisible collision polygon.
        raw[6, 40:, 0:8] = 0
        x = data.featurise(torch.from_numpy(raw)[None])
        slope = x[0, data.SLICES['slope']] / data.SLOPE_SCALE
        self.assertAlmostEqual(slope[1, 55, 80].item(), .5, places=5)
        self.assertAlmostEqual(slope[1, 55, 20].item(), 0., places=5)
        self.assertEqual(data.bent_ground(slope[None])[0, 0, 55, 80].item(), 1.)
        picture, shift = x[0, data.SLICES['picture']], x[0, data.SLICES['shift']]
        # Bent ground knows the picture phase, plain ground stays silent about it.
        self.assertTrue(torch.allclose(picture[:, 55, 80], torch.tensor([0., 1., 1., 0.]), atol=1e-5))
        self.assertEqual(picture[:, 55, 20].abs().sum().item(), 0.)
        self.assertTrue(torch.allclose(shift[:, 55, 20], torch.tensor([-1., 0., 1., 0.]), atol=1e-5))
        self.assertEqual(shift[:, 10, 10].abs().sum().item(), 0.)   # nothing painted in the sky
        hidden = x[0, data.SLICES['hidden']][0]
        self.assertEqual((hidden[50, 4].item(), hidden[50, 40].item(), hidden[10, 10].item()), (1., 0., 0.))
        # Decoded, the invisible polygon keeps its collision and loses its paint.
        logits = torch.where(x > .5, 12., -12.)
        planes, _, _, _ = data.defeaturise(logits)
        self.assertEqual(planes[0, 0, 50, 4].item(), 1)
        self.assertEqual(planes[0, 3:7, 50, 4].tolist(), [0, 0, 0, 0])
        self.assertEqual(planes[0, 6, 50, 40].item(), 255)

    def test_markers_are_blobs_at_the_spawn(self):
        marks = data.splat_markers(np.array([[8, 102., 62.]], np.float32), 0, 0, 0, 0, 64, 32)
        plane = marks[data.MARKER_OF_TEAM[8]]
        y, x = np.unravel_index(plane.argmax(), plane.shape)
        self.assertEqual((int(y), int(x)), (15, 25))
        self.assertEqual(marks.sum(), plane.sum())

    def test_taste_buckets(self):
        self.assertEqual([data.taste_bucket(s) for s in (0, .5, 2.5, 3, 3.5, 5)], [0, 1, 1, 2, 3, 3])


class ClockTest(unittest.TestCase):
    def test_a_pause_is_not_training_time(self):
        import clock
        from unittest import mock
        now = [1000.]
        with mock.patch.object(clock.time, 'monotonic', lambda: now[0]):
            watch = clock.Clock(longest=180.)
            now[0] += 2.5
            self.assertAlmostEqual(watch.read(), 2.5)
            now[0] += 90.           # a long check still counts
            self.assertAlmostEqual(watch.read(), 92.5)
            now[0] += 6 * 3600.     # frozen for the night
            self.assertAlmostEqual(watch.read(), 92.5)
            now[0] += 1.
            self.assertAlmostEqual(watch.read(), 93.5)
            # A checkpoint's seconds are taken over as of now.
            now[0] += 500.
            watch.restart(4000.)
            now[0] += 3.
            self.assertAlmostEqual(watch.read(), 4003.)
            watch.restart()
            self.assertEqual(watch.seconds, 0.)


class AutoEncoderTest(unittest.TestCase):
    def test_an_installed_autoencoder_still_reads_and_gives_back_the_same(self):
        """The coding of the planes and the architecture, on weights made by a rule."""
        advice = ('An installed autoencoder no longer fits this code. When that is intended, raise AUTOENCODER_VERSION '
                  '(scripts/ai/mapgen/lineage.ts) and store the new numbers here: the next training is a full one.')
        raw = raw_map()
        raw[data.SLOPE_AT, 40:, 48:] = 140
        raw[7, 40:] = 30
        raw[6, 50:, 80:] = 0
        x = data.featurise(torch.from_numpy(raw)[None])
        model = AutoEncoder().eval()
        shapes = '; '.join(name + ' ' + 'x'.join(map(str, value.shape)) for name, value in model.state_dict().items())
        self.assertEqual(hashlib.sha256(shapes.encode()).hexdigest(),
                         '73caee310e8be02a4e554e26e0a41e0670618afa81997984229236f91fd82264', advice)
        with torch.no_grad():
            for i, weight in enumerate(model.parameters()):
                weight.copy_(torch.sin(torch.arange(weight.numel()) * .7 + i).view(weight.shape) * .05)
            out, mean, log_var = model(x, sample=False)
            planes, scenery, markers, texture = data.defeaturise(x * 2 - 1)
        ramp = torch.sin(torch.arange(64 * 96) * .1).view(64, 96)
        for name, value, wanted in (
                ('channels', (x[0] * ramp).sum((1, 2)) @ torch.arange(1., data.FEATURES + 1), 2754.303),
                ('latent', mean.abs().mean() + log_var.std(), .0836896), ('decoder', out.std(), .0391007),
                ('planes', (planes[0] * ramp).sum((1, 2)) @ torch.arange(1., 10), 56420),
                ('texture', (texture[0] * ramp).sum((1, 2)) @ torch.arange(1., 13), 148919.1),
                ('scenery', (scenery[0] * ramp).sum(), 2.343240), ('markers', (markers[0] * ramp).sum(), 22.37662)):
            with self.subTest(name):
                self.assertLess(abs(value.item() - wanted), wanted * 2e-4, f'{value.item()} {advice}')

    def test_shapes_losses_and_tiles(self):
        torch.manual_seed(1)
        model = AutoEncoder(encoder=(16, 16, 32), decoder=(16, 16, 32)).eval()
        raw = torch.from_numpy(raw_map())[None]
        x = data.featurise(raw)
        out, mean, log_var = model(x, sample=False)
        self.assertEqual(out.shape, x.shape)
        self.assertEqual(mean.shape, (1, 16, 8, 12))
        loss, parts = reconstruction_loss(out, x, raw[:, 0].long())
        self.assertTrue(torch.isfinite(loss))
        self.assertEqual(set(parts), {'kind', 'decor', 'cover', 'colour', 'scenery', 'markers', 'slope', 'picture', 'shift',
                                      'hidden'})
        self.assertTrue(torch.isfinite(kl_loss(mean, log_var)))
        self.assertTrue(all(math.isfinite(v) for v in scores(out, x, raw[:, 0].long()).values()))
        # A map larger than one tile is coded and decoded in overlapping tiles of the same grid.
        big = data.featurise(torch.from_numpy(raw_map(128, 256))[None])[0]
        latent = encode_map(model, big, tile=96, overlap=32)
        self.assertEqual(latent.shape, (16, 16, 32))
        self.assertEqual(decode_map(model, latent, tile=16, overlap=4).shape, (data.FEATURES, 128, 256))


class PolishTest(unittest.TestCase):
    def test_colour_terms_see_a_tint_that_the_plain_error_hardly_sees(self):
        import polish_decoder
        raw = torch.from_numpy(raw_map())[None]
        x = data.featurise(raw)
        self.assertEqual(polish_decoder.chroma(torch.full((1, 3, 2, 2), .5)).abs().sum().item(), 0.)
        exact = torch.where(x > .5, 12., -12.)
        exact[:, data.SLICES['rgba']] = torch.logit(x[:, data.SLICES['rgba']].clamp(1e-4, 1 - 1e-4))
        hue, dark = polish_decoder.colour_terms(exact, x)
        self.assertLess(hue.item(), 1e-3)
        self.assertLess(dark.item(), 1e-2)
        self.assertLess(polish_decoder.colour_scores(exact, x)['tint'], 1e-3)
        # The same error spread over the channels as a tint, or as a change of brightness.
        tinted, darker = exact.clone(), exact.clone()
        rgb = x[:, data.SLICES['rgba']][:, :3]
        first = data.SLICES['rgba'].start
        tinted[:, first:first + 3] = torch.logit((rgb + torch.tensor([.03, 0., -.03]).view(1, 3, 1, 1)).clamp(1e-4, 1 - 1e-4))
        darker[:, first:first + 3] = torch.logit((rgb - .02).clamp(1e-4, 1 - 1e-4))
        self.assertGreater(polish_decoder.colour_terms(tinted, x)[0].item(), 5 * polish_decoder.colour_terms(darker, x)[0].item() + .01)
        self.assertGreater(polish_decoder.colour_scores(tinted, x)['tint'], .02)
        # Nothing painted in the sky: it does not count.
        sky = torch.zeros_like(x)
        sky[:, 0] = 1
        self.assertEqual(polish_decoder.colour_scores(exact, sky), dict(tint=0., dark=0.))


class FlowTest(unittest.TestCase):
    def test_canvas_and_frame(self):
        self.assertEqual([flow.canvas_side(n) for n in (5, 16, 17, 100, 512)], [16, 16, 24, 128, 512])
        with self.assertRaises(ValueError):
            flow.canvas_side(513)
        frame = flow.frame_planes((16, 24), torch.tensor([[8, 12]]), 'cpu')
        self.assertEqual(frame.shape, (1, 4, 16, 24))
        self.assertEqual(frame[0, 0].sum().item(), 8 * 12)
        self.assertEqual(frame[0, 0, 4:12, 6:18].sum().item(), 8 * 12)
        grid = torch.ones(16, 8, 12)
        placed = flow.place([grid], (16, 24), torch.zeros(16))
        self.assertTrue(torch.equal(placed[0, 0] > 0, frame[0, 0] > 0))

    def test_noise_shift(self):
        self.assertEqual(flow.noise_shift((32, 32)), 1.)
        self.assertEqual(flow.noise_shift((512, 128)), 3.)
        t = torch.tensor([0., .5, 1.])
        self.assertTrue(torch.allclose(flow.shifted(t, 1.), t))
        moved = flow.shifted(t, 3.)
        self.assertEqual(moved[0].item(), 0.)
        self.assertEqual(moved[2].item(), 1.)
        self.assertLess(moved[1].item(), .5)

    def test_network_trains_and_samples(self):
        torch.manual_seed(2)
        net = flow.MapNet(width=32, depth=1)
        x = torch.randn(2, 16, 16, 24)
        mode = torch.tensor([0, flow.NO_MODE])
        taste, symmetry = torch.tensor([3, 0]), torch.tensor([2, 0])
        sizes = torch.tensor([[8, 12], [16, 24]])
        frame = flow.frame_planes((16, 24), sizes, 'cpu')
        loss = flow.flow_loss(net, x, mode, taste, symmetry, sizes, frame)
        self.assertEqual(loss.shape, (2,))
        loss.mean().backward()
        net.eval()
        z = flow.sample(net, (16, 24), sizes, mode, taste, symmetry, steps=2, guidance=2.)
        self.assertEqual(z.shape, (2, 16, 16, 24))
        self.assertTrue(torch.isfinite(z).all())
        again = flow.sample(net, (16, 24), sizes, mode, taste, symmetry, steps=2, guidance=2., start=x, start_time=.6,
                            generator=torch.Generator().manual_seed(1))
        self.assertTrue(torch.isfinite(again).all())

    def test_style_is_a_label_of_the_whole_map(self):
        torch.manual_seed(5)
        grid = torch.randn(16, 6, 9) * 2 + 1
        style = flow.style_of(grid)
        self.assertEqual(style.shape, (flow.STYLE,))
        self.assertTrue(torch.allclose(style[:16], grid.flatten(1).mean(1)))
        self.assertTrue(torch.allclose(style[16:], grid.flatten(1).std(1, unbiased=False)))
        net = flow.MapNet(width=32, depth=1).eval()
        # The last layer of the network and of every block starts at zero: give them weights, or no
        # label can show in the answer.
        torch.nn.init.normal_(net.head[-1].weight, std=.1)
        for module in net.modules():
            if isinstance(module, flow.Block):
                torch.nn.init.normal_(module.conv2.weight, std=.05)
        torch.nn.init.normal_(net.no_style, std=.5)
        x = torch.randn(2, 16, 16, 24)
        labels = (torch.tensor([.3, .3]), torch.tensor([0, 0]), torch.tensor([3, 3]), torch.tensor([1, 1]),
                  torch.tensor([[8, 12], [8, 12]]))
        frame = flow.frame_planes((16, 24), labels[4], 'cpu')
        both = torch.stack((style, torch.full_like(style, math.nan)))
        with torch.no_grad():
            given = net(torch.cat((x[:1], x[:1])), *labels, frame, both)
            none = net(x[:1], *(v[:1] for v in labels), frame[:1])
        # A row of NaN is "no style", the same as leaving the style out, and differs from a given one.
        self.assertTrue(torch.allclose(given[1], none[0], atol=1e-5))
        self.assertFalse(torch.allclose(given[0], given[1], atol=1e-4))
        loss = flow.flow_loss(net, x, labels[1], labels[2], labels[3], labels[4], frame, style=both)
        self.assertTrue(torch.isfinite(loss).all())
        z = flow.sample(net, (16, 24), labels[4], labels[1], labels[2], labels[3], steps=2, guidance=2., style=both)
        self.assertTrue(torch.isfinite(z).all())


def record():
    return dict(left=-320, top=-160, width=160, height=80,
                globals=dict(texture='rock.bmp', uvScaleX=128, uvScaleY=152, uvOffsetX=.25, uvOffsetY=.5,
                             skyTop=[10, 20, 30], skyBottom=[200, 210, 220],
                             weather=1, steps=2, jet=190, grenades=5, medikits=3),
                props=[dict(file='Tree.png', x=-100.5, y=20.2, rotation=0., scaleX=1., scaleY=1., alpha=255,
                            colour=[255, 255, 255], level=0, support=0, width=64, height=96),
                       dict(file='tree.png', x=200., y=-40., rotation=math.pi / 2, scaleX=-2., scaleY=.5, alpha=128,
                            colour=[250, 30, 30], level=2, support=2, width=64, height=96),
                       dict(file='rare.png', x=0., y=0., rotation=0., scaleX=1., scaleY=1., alpha=255,
                            colour=[255, 255, 255], level=1, support=1, width=8, height=8)],
                colliders=[[10., 12., 48.]],
                # Both flags, a start of each team and one for everyone, grenades, a bonus and a team unknown to the game.
                spawns=[[1, -200., 10.], [2, 250., 12.], [5, -220., 0.], [6, 270., 0.], [0, 0., -50.], [7, 30., 40.],
                        [13, 31., 41.], [99, 0., 0.]])


class ObjectsTest(unittest.TestCase):
    def setUp(self):
        self.vocab = objects.Vocabulary(['tree.png', 'crate.bmp'], ['rock.bmp'],
                                        [[255, 255, 255], [255, 34, 34]] + [[255, 255, 255]] * (objects.COLOURS - 2),
                                        sizes=[[64, 96], [0, 0]], version=4)
        self.vocab = objects.Vocabulary.from_json(self.vocab.to_json())

    def test_bins(self):
        self.assertEqual(objects.scale_value(objects.scale_bin(1.)), 1.)
        self.assertEqual(objects.scale_value(objects.scale_bin(-1.)), -1.)
        self.assertEqual([objects.scale_value(objects.scale_bin(v)) for v in (2., .5, -4.)], [2., .5, -4.])
        self.assertAlmostEqual(objects.scale_value(objects.scale_bin(1.3)), 1.3, delta=.08)
        self.assertEqual(objects.uv_value(objects.uv_bin(128)), 128)
        self.assertAlmostEqual(objects.uv_value(objects.uv_bin(256)), 256, delta=1e-6)
        # Sixteen steps per doubling: no scale between 45 and 690 units is more than 2.2 % off.
        for scale in (45, 64, 100, 150, 160, 173.9, 240, 514, 690):
            self.assertLess(abs(objects.uv_value(objects.uv_bin(scale)) / scale - 1), .022, scale)
        self.assertEqual((objects.uv_bin(1), objects.uv_bin(5000)), (0, objects.UV_SCALES - 1))
        self.assertEqual([objects.count_bin(n) for n in (0, 1, 5, 6, 400, 401, 9999)], [0, 1, 1, 2, 10, 11, 11])
        self.assertEqual([objects.offset_bin(v) for v in (0, .5, .99, 1.25, -.25)], [0, 16, 0, 8, 24])

    def test_vocabulary_from_maps(self):
        rows = [record(), record()]
        rows[1]['props'] = rows[1]['props'][:2]
        for row in rows:
            for p in row['props']:
                p.update(b=[0., 0., -3., -math.pi / 2], h=[0., -96., 93., None], c=[0., -48., 45.], u=-math.pi / 2)
        vocab = objects.build_vocabulary(rows)
        # A picture that only one map uses is not learned.
        self.assertEqual(vocab.assets, ['tree.png'])
        self.assertEqual(vocab.textures, ['rock.bmp'])
        self.assertEqual(vocab.colours.shape, (objects.COLOURS, 3))
        self.assertEqual(vocab.asset_sizes, [[64, 96]])
        again = objects.Vocabulary.from_json(vocab.to_json())
        self.assertEqual((again.size, again.asset_sizes), (vocab.size, [[64, 96]]))

    def test_tokens_round_trip(self):
        row = record()
        tokens = objects.tokenise(self.vocab, row, stretch=.7)
        self.assertEqual(tokens[0], objects.BOS)
        self.assertLess(int(tokens.max()), self.vocab.size)
        back = objects.detokenise(self.vocab, tokens, row['left'], row['top'])
        self.assertEqual(back['texture'], 'rock.bmp')
        self.assertEqual((back['uvScaleX'], back['weather'], back['steps'], back['stretch']), (128, 1, 2, 2))
        self.assertAlmostEqual(back['uvScaleY'], 152, delta=4)
        self.assertEqual(back['jet'], 190)
        self.assertEqual((back['uvOffsetX'], back['uvOffsetY']), (.25, .5))
        self.assertEqual(back['skyTop'], [12, 20, 28])
        self.assertEqual(len(back['props']), 2)   # the unknown picture is left out
        first, second = back['props']
        self.assertEqual((first['file'], first['support'], first['level'], first['alpha']), ('tree.png', 0, 0, 255))
        self.assertEqual((first['width'], first['height']), (64, 96))   # the size library maps store for the picture
        self.assertAlmostEqual(first['x'], -100.5, delta=3)
        self.assertAlmostEqual(first['y'], 20.2, delta=3)
        # The tree stands: what the sequence names is the middle of its lower edge, 96 units below
        # the corner the file stores. A prop that touches nothing keeps that corner.
        self.assertAlmostEqual(first['anchor'][0], -100.5 + 32, delta=2.1)
        self.assertAlmostEqual(first['anchor'][1], 20.2 + 96, delta=2.1)
        self.assertNotIn('anchor', second)
        self.assertAlmostEqual(second['x'], 200., delta=2.1)
        self.assertAlmostEqual(second['y'], -40., delta=2.1)
        # A network of the version before names the corner for every prop.
        earlier = objects.Vocabulary(self.vocab.assets, self.vocab.textures, self.vocab.colours, self.vocab.asset_sizes, version=3)
        old = objects.detokenise(earlier, objects.tokenise(earlier, row, stretch=.7), row['left'], row['top'])['props'][0]
        self.assertNotIn('anchor', old)
        self.assertAlmostEqual(old['y'], 20.2, delta=2.1)
        self.assertEqual((second['scaleX'], second['level'], second['colour']), (-2., 2, [255, 34, 34]))
        self.assertAlmostEqual(second['scaleY'], .5, delta=.05)
        self.assertAlmostEqual(second['rotation'], math.pi / 2, delta=.03)
        self.assertEqual(second['alpha'], 159)
        self.assertEqual(len(back['colliders']), 1)
        self.assertAlmostEqual(back['colliders'][0][2], 48, delta=4)
        # Spawn points come back in the order they are written in: flags, Alpha, Bravo, everyone, kits.
        self.assertEqual([s[0] for s in back['spawns']], [5, 6, 1, 2, 0, 7, 9])
        for (team, x, y), (_, wanted_x, wanted_y) in zip(back['spawns'], [row['spawns'][i] for i in (2, 3, 0, 1, 4, 5, 6)]):
            self.assertAlmostEqual(x, wanted_x, delta=2.1)
            self.assertAlmostEqual(y, wanted_y, delta=2.1)

    def test_where_a_prop_touches_the_ground(self):
        # Upright: it stands on the middle of its lower edge and hangs from the middle of its upper one.
        low, high = objects.anchor_offsets(64, 96, 1., 1., 0.)
        self.assertEqual((low, high), ((32., 96.), (32., 0.)))
        # Scaled and flipped left to right: the picture lies to the left of the stored corner.
        low, high = objects.anchor_offsets(64, 96, -2., .5, 0.)
        self.assertEqual((low, high), ((-64., 48.), (-64., 0.)))
        # Upside down (scaleY below zero): the stored edge is the lower one.
        low, high = objects.anchor_offsets(64, 96, 1., -1., 0.)
        self.assertEqual((low, high), ((32., 0.), (32., -96.)))
        # Turned by a quarter: the edges stand upright, and the place is that of the transform of
        # the map file, pivot and all.
        for rotation in (.4, math.pi / 2, 2.5, -1.2):
            low, high = objects.anchor_offsets(40, 100, 1.5, .8, rotation)
            c, s = math.cos(-rotation), math.sin(-rotation)
            corners = [(c * 1.5 * u - s * .8 * v + s, s * 1.5 * u + c * .8 * v - c + 1) for u, v in ((0, 0), (40, 0), (40, 100), (0, 100))]
            first = ((corners[0][0] + corners[1][0]) / 2, (corners[0][1] + corners[1][1]) / 2)
            second = ((corners[3][0] + corners[2][0]) / 2, (corners[3][1] + corners[2][1]) / 2)
            self.assertGreaterEqual(low[1], high[1])
            for got, want in zip(sorted((low, high)), sorted((first, second))):
                self.assertAlmostEqual(got[0], want[0], places=9)
                self.assertAlmostEqual(got[1], want[1], places=9)
        # In a mirrored map the same tree touches the ground at the mirrored place.
        row = record()
        standing = lambda mirrored: next(p for p in objects.detokenise(
            self.vocab, objects.tokenise(self.vocab, row, 0., mirrored=mirrored), row['left'], row['top'])['props'] if p['support'] == 0)
        plain, turned = standing(False), standing(True)
        width = row['width'] * 4
        self.assertAlmostEqual(turned['anchor'][0] - row['left'], width - (plain['anchor'][0] - row['left']), delta=4.1)
        self.assertAlmostEqual(turned['anchor'][1], plain['anchor'][1], delta=.01)
        self.assertEqual(turned['scaleX'], -plain['scaleX'])

    def test_spawn_points_keep_to_what_a_map_is_written_with(self):
        row = record()
        row['spawns'] = [[1, -300. + 6 * i, 0.] for i in range(100)] + [[5, 0., 0.]] * 5
        back = objects.detokenise(self.vocab, objects.tokenise(self.vocab, row, 0.), row['left'], row['top'])
        teams = [s[0] for s in back['spawns']]
        self.assertEqual((teams.count(5), teams.count(1)), (objects.SPAWN_LIMITS[3], objects.SPAWN_LIMITS[1]))
        # Thinned evenly: the first and the last start are still there.
        xs = [s[1] for s in back['spawns'] if s[0] == 1]
        self.assertAlmostEqual(min(xs), -300, delta=2.1)
        self.assertAlmostEqual(max(xs), 294, delta=2.1)
        # A map without spawn points writes the end of the list at once.
        row['spawns'] = []
        self.assertEqual(objects.detokenise(self.vocab, objects.tokenise(self.vocab, row, 0.), row['left'], row['top'])['spawns'], [])

    def test_a_network_of_the_earlier_version_still_reads_and_writes(self):
        old = objects.Vocabulary(['tree.png', 'crate.bmp'], ['rock.bmp'], self.vocab.colours.tolist(), version=2)
        self.assertNotIn('spawn', old.sizes)
        self.assertEqual(objects.Vocabulary.from_json(old.to_json()).version, 2)
        self.assertEqual(old.size, self.vocab.size - len(data.MARKERS) - 1)
        row = record()
        back = objects.detokenise(old, objects.tokenise(old, row, 0.), row['left'], row['top'])
        self.assertEqual((len(back['props']), back['spawns']), (2, []))
        net = objects.ObjectsNet(old.sizes, d=64, layers=2, heads=2, memory_layers=1, dropout=0.).eval()
        memory, memory_mask = net.encode_map(torch.randn(1, 16, 4, 4), torch.ones(1, 4, 4, dtype=torch.bool), torch.tensor([0]), torch.tensor([3]))
        made = net.generate(memory, memory_mask, palette_end=old.palette_end, max_tokens=80, generator=torch.Generator().manual_seed(1))
        self.assertEqual(objects.detokenise(old, made, 0, 0)['spawns'], [])
        with self.assertRaises(ValueError):
            objects.Vocabulary.from_json(dict(old.to_json(), version=1))

    def test_mirrored_tokens(self):
        row = record()
        back = objects.detokenise(self.vocab, objects.tokenise(self.vocab, row, 0., mirrored=True), row['left'], row['top'])
        props = sorted(back['props'], key=lambda p: p['x'])
        # x runs from the other side, the picture is flipped and turns the other way.
        self.assertAlmostEqual(props[0]['x'], row['left'] + 640 - (200 - row['left']), delta=3)
        self.assertEqual(props[0]['scaleX'], 2.)
        # The plain mapping of the texture starts from the other side.
        self.assertEqual((back['uvOffsetX'], back['uvOffsetY']), (.75, .5))
        # Alpha and Bravo change sides with their flags. The frame is 640 units wide.
        mirrored = {team: x for team, x, _ in back['spawns']}
        self.assertEqual([s[0] for s in back['spawns']], [5, 6, 1, 2, 0, 7, 9])
        self.assertAlmostEqual(mirrored[2], row['left'] + 640 - (-200 - row['left']), delta=2.1)
        self.assertAlmostEqual(mirrored[6], row['left'] + 640 - (-220 - row['left']), delta=2.1)
        self.assertAlmostEqual(mirrored[1], row['left'] + 640 - (250 - row['left']), delta=2.1)
        self.assertAlmostEqual(props[0]['rotation'], 2 * math.pi - math.pi / 2, delta=.03)

    def test_a_cut_sequence_still_reads(self):
        row = record()
        tokens = objects.tokenise(self.vocab, row, 0.)
        back = objects.detokenise(self.vocab, tokens[:-7], row['left'], row['top'])
        self.assertEqual(len(back['props']) + len(back['colliders']), 2)
        self.assertIsNone(objects.detokenise(self.vocab, tokens[:5], row['left'], row['top']))

    def test_training_on_survives_a_changed_library(self):
        torch.manual_seed(6)
        colours = [[255, 255, 255], [255, 34, 34]] + [[255, 255, 255]] * (objects.COLOURS - 2)
        net = objects.ObjectsNet(self.vocab.sizes, d=64, layers=2, heads=2, memory_layers=1, dropout=0.)
        for head in net.heads_out.values():
            torch.nn.init.normal_(head.bias, std=.5)
        earlier = dict(config=net.config, model=net.state_dict(), vocabulary=self.vocab.to_json())
        # The library now has a new picture and a new texture, in another order, and another second colour.
        vocab = objects.Vocabulary(['crate.bmp', 'new.png', 'tree.png'], ['grass.bmp', 'rock.bmp'],
                                   [[255, 255, 255], [0, 0, 255]] + colours[2:], version=4)
        other = objects.ObjectsNet(vocab.sizes, d=64, layers=2, heads=2, memory_layers=1, dropout=0.)
        fresh = {k: v.clone() for k, v in other.state_dict().items()}
        known = objects.train_on(other, vocab, earlier)
        # Named: two textures, three pictures and two colours. Rock, crate, tree and white were known.
        self.assertAlmostEqual(known, 4 / 7)
        now, old = other.state_dict(), earlier['model']
        row = lambda words, field, value: words.offset[field] + value   # noqa: E731
        # A picture and a texture keep their weights under their new numbers. The new ones stay fresh.
        self.assertTrue(torch.equal(now['token.weight'][row(vocab, 'asset', 2)], old['token.weight'][row(self.vocab, 'asset', 0)]))
        self.assertTrue(torch.equal(now['heads_out.asset.weight'][0], old['heads_out.asset.weight'][1]))
        self.assertTrue(torch.equal(now['heads_out.asset.bias'][2], old['heads_out.asset.bias'][0]))
        self.assertTrue(torch.equal(now['token.weight'][row(vocab, 'asset', 1)], fresh['token.weight'][row(vocab, 'asset', 1)]))
        self.assertTrue(torch.equal(now['heads_out.texture.weight'][1], old['heads_out.texture.weight'][0]))
        self.assertTrue(torch.equal(now['heads_out.texture.weight'][0], fresh['heads_out.texture.weight'][0]))
        # The collider and the end of the palette come after the pictures, wherever that is now.
        self.assertTrue(torch.equal(now['heads_out.asset.weight'][vocab.palette_end], old['heads_out.asset.weight'][self.vocab.palette_end]))
        self.assertTrue(torch.equal(now['token.weight'][row(vocab, 'asset', vocab.collider)],
                                    old['token.weight'][row(self.vocab, 'asset', self.vocab.collider)]))
        # A colour is matched by its value. Everything without a name is taken as it is.
        self.assertTrue(torch.equal(now['heads_out.colour.weight'][0], old['heads_out.colour.weight'][0]))
        self.assertTrue(torch.equal(now['heads_out.colour.weight'][1], fresh['heads_out.colour.weight'][1]))
        # Rows that only fill the palette up keep their own earlier weights, not those of white.
        self.assertTrue(torch.equal(now['heads_out.colour.weight'][7], old['heads_out.colour.weight'][7]))
        self.assertFalse(torch.equal(now['heads_out.colour.weight'][7], now['heads_out.colour.weight'][0]))
        self.assertTrue(torch.equal(now['token.weight'][row(vocab, 'xc', 7)], old['token.weight'][row(self.vocab, 'xc', 7)]))
        self.assertTrue(torch.equal(now['layers.1.mlp.0.weight'], old['layers.1.mlp.0.weight']))
        self.assertTrue(torch.equal(now['position.weight'], old['position.weight']))
        # A network of another size cannot be trained on.
        wide = objects.ObjectsNet(vocab.sizes, d=128, layers=2, heads=2, memory_layers=1, dropout=0.)
        with self.assertRaises(ValueError):
            objects.train_on(wide, vocab, earlier)

    def test_network_loss_and_generation(self):
        torch.manual_seed(3)
        net = objects.ObjectsNet(self.vocab.sizes, d=64, layers=2, heads=2, memory_layers=1, dropout=0.)
        row = record()
        tokens = torch.from_numpy(objects.tokenise(self.vocab, row, 0.).astype(np.int64))[None]
        latents = torch.randn(1, 16, 6, 8)
        mask = torch.ones(1, 6, 8, dtype=torch.bool)
        mask[:, :, 6:] = False
        memory, memory_mask = net.encode_map(latents, mask, torch.tensor([0]), torch.tensor([3]))
        self.assertEqual(memory.shape, (1, 2 + 3 * 4, 64))
        loss, parts = net.loss(tokens, memory, memory_mask)
        self.assertTrue(torch.isfinite(loss))
        self.assertEqual(sum(n for _, n in parts.values()), tokens.shape[1] - 1)
        loss.backward()
        net.eval()
        made = net.generate(memory, memory_mask, palette_end=self.vocab.palette_end, max_tokens=400,
                            generator=torch.Generator().manual_seed(4), limits=dict(texture=(0, 0)))
        self.assertEqual(made[0], objects.BOS)
        back = objects.detokenise(self.vocab, made, row['left'], row['top'])
        self.assertIsNotNone(back)
        self.assertEqual(back['texture'], 'rock.bmp')
        # An untrained network writes at random, but only what the grammar allows: every spawn point
        # is whole, and no kind comes more often than a map is written with.
        self.assertGreater(len(back['spawns']), 0)
        for kind, team in enumerate(data.TEAM_OF_MARKER):
            self.assertLessEqual(sum(1 for s in back['spawns'] if s[0] == team), objects.SPAWN_LIMITS[kind])
        self.assertIn(self.vocab.token('spawn', objects.SPAWNS_END), made)
        # Told where one can stand, it writes every spawn point there and nowhere else: here a strip
        # of the map, 40 to 48 units from the top and 100 to 180 from the left, and for flags nowhere,
        # which leaves them free.
        strip = torch.zeros(len(data.MARKERS), 96, 128, dtype=torch.bool)
        strip[:, 10:12, 25:45] = True
        strip[3:6] = False
        tied = net.generate(memory, memory_mask, palette_end=self.vocab.palette_end, max_tokens=400, standing=strip,
                            generator=torch.Generator().manual_seed(4), limits=dict(texture=(0, 0)), props=False)
        self.assertEqual(tied[-1], self.vocab.token('spawn', objects.SPAWNS_END))
        spawns = objects.detokenise(self.vocab, tied, 0, 0)['spawns']
        starts = [s for s in spawns if s[0] not in (5, 6, 14)]
        self.assertGreater(len(starts), 3)
        for _, x, y in starts:
            self.assertTrue(100 <= x < 180 and 40 <= y < 48, (x, y))
        # Props that stand or hang are written where the map has floors and ceilings: here floors
        # in the same strip, and no ceiling anywhere, which leaves hanging props free.
        touch = torch.zeros(2, 96, 128, dtype=torch.bool)
        touch[0, 10:12, 25:45] = True
        standing = []
        for seed in range(9, 40):
            # An untrained network often writes no scenery at all: ask it until some stands.
            laid = net.generate(memory, memory_mask, palette_end=self.vocab.palette_end, max_tokens=900, surfaces=touch,
                                generator=torch.Generator().manual_seed(seed), limits=dict(texture=(0, 0), count=(3, 6)))
            standing += [p for p in objects.detokenise(self.vocab, laid, 0, 0)['props'] if p['support'] == 0]
            if len(standing) > 2:
                break
        self.assertGreater(len(standing), 2)
        for p in standing:
            self.assertTrue(100 <= p['anchor'][0] < 180 and 40 <= p['anchor'][1] < 48, p)
        # A mode whose maps always have both flags and never a start for everyone or a gun.
        ruled = net.generate(memory, memory_mask, palette_end=self.vocab.palette_end, max_tokens=400, always=(3, 4, 1),
                             never=(0, 9), generator=torch.Generator().manual_seed(5), limits=dict(texture=(0, 0)), props=False)
        teams = [s[0] for s in objects.detokenise(self.vocab, ruled, 0, 0)['spawns']]
        for kind in (3, 4, 1):
            self.assertIn(data.TEAM_OF_MARKER[kind], teams)
        for kind in (0, 9):
            self.assertNotIn(data.TEAM_OF_MARKER[kind], teams)
        # No more of a kind than maps of the mode have: here two starts of each team at most.
        few = net.generate(memory, memory_mask, palette_end=self.vocab.palette_end, max_tokens=400, always=(1, 2),
                           most=(2, 2, 2, 1, 1, 1, 3, 3, 3, 3), generator=torch.Generator().manual_seed(4),
                           limits=dict(texture=(0, 0)), props=False)
        teams = [s[0] for s in objects.detokenise(self.vocab, few, 0, 0)['spawns']]
        for kind, limit in enumerate((2, 2, 2, 1, 1, 1, 3, 3, 3, 3)):
            self.assertLessEqual(teams.count(data.TEAM_OF_MARKER[kind]), limit)
        self.assertGreaterEqual(teams.count(1), 1)
        # The frame alone keeps them inside the map.
        framed = net.generate(memory, memory_mask, palette_end=self.vocab.palette_end, max_tokens=400, frame=(256, 192),
                              generator=torch.Generator().manual_seed(4), limits=dict(texture=(0, 0)), props=False)
        for _, x, y in objects.detokenise(self.vocab, framed, 0, 0)['spawns']:
            self.assertTrue(0 <= x < 256 and 0 <= y < 192, (x, y))
        # Writing token by token with cached keys gives the same states as the full pass.
        full = net.forward(torch.tensor([made]), memory, memory_mask)
        caches = [dict() for _ in net.layers]
        x = None
        for i in range(len(made) - 1):
            x = net.embed(torch.tensor([[made[i]]]), torch.tensor([[i]]), net.field_of[torch.tensor([[made[i + 1]]])])
            for layer, cache in zip(net.layers, caches):
                x = layer(x, memory, memory_mask, cache=cache)
        self.assertTrue(torch.allclose(net.norm(x)[0, -1], full[0, -1], atol=1e-4))


def measured(support, x=10., turn=0., tilt=0.):
    p = record()['props'][0]
    facing = (-math.pi / 2, math.pi / 2, None, 0., math.pi / 2, math.pi, None, None)[support]
    face = None if facing is None else facing + tilt
    head = support in (1, 5)
    up = (-math.pi / 2 if face is None else face - (math.pi if head else 0)) + turn
    p.update(b=[x, 50., -3., None if head else face], h=[x, -46., 2., face if head else None],
             c=[x, 2., {6: -1., 7: 47.}.get(support, 80.)], u=up)
    return p


class VisiblePropsTest(unittest.TestCase):
    def setUp(self):
        self.vocab = objects.Vocabulary(['tree.png'], ['rock.bmp'], [[255, 255, 255], [255, 34, 34]]
                                        + [[255, 255, 255]] * 510, sizes=[[64, 96]])

    def test_support_uses_the_closer_end_with_a_two_unit_tie(self):
        self.assertEqual([objects.classify(measured(i)) for i in range(8)], list(range(8)))
        p = measured(0)
        p['h'][2:] = [1., math.pi / 2]
        self.assertEqual(objects.classify(p), 0)
        p['h'][2] = .9
        self.assertEqual(objects.classify(p), 1)
        p = measured(1)
        p['h'][3], p['u'] = -math.pi / 2, math.pi / 2
        self.assertEqual(objects.classify(p), 2)  # a head on the floor is free
        with self.assertRaisesRegex(ValueError, 'export again'):
            objects.tokenise(self.vocab, record(), 0.)

    def test_visible_places_frames_tints_and_mirrored_colliders(self):
        row = record()
        row['props'] = [dict(measured(i, x=10. + i * 8, turn=.2), scaleX=2., scaleY=-.5,
                             colour=[250, 30, 30], k=[.19, -.36, .51]) for i in range(8)]
        for mirrored in (False, True):
            tokens = objects.tokenise(self.vocab, row, .1, mirrored)
            self.assertNotIn(self.vocab.token('asset', self.vocab.collider), tokens)
            back = objects.detokenise(self.vocab, tokens, row['left'], row['top'])
            self.assertEqual(back['colliders'], [])
            self.assertEqual(len(back['props']), 8)
            for p in back['props']:
                i = p['support']
                self.assertEqual(p['at'], [(-1 if mirrored else 1) * (10 + 8 * i),
                                           2 if i in objects.FREE else -46 if i in objects.HEAD else 50])
                self.assertEqual(p['frame'], 'surface' if i in (3, 4, 5) else 'world')
                self.assertAlmostEqual(math.remainder(p['turn'], math.tau), -.2 if mirrored else .2, delta=.025)
                self.assertEqual((p['scaleX'], p['scaleY']), (2 if mirrored else -2, .5))
                self.assertEqual(p['colour'], [255, 34, 34])
                # Counted along the picture's own axes, which mirror with the picture.
                self.assertEqual(p['collider'], [.2, -.4, .5])
                self.assertFalse({'x', 'y', 'rotation'} & p.keys())
        row['props'] = []
        empty = objects.tokenise(self.vocab, row, 0.)
        self.assertEqual(empty[-2], self.vocab.token('colour', objects.COLOURS))

    def test_sixteen_tints_and_the_budget(self):
        colours = [[i * 10, 0, 0] for i in range(17)]
        vocab = objects.Vocabulary(['tree.png'], ['rock.bmp'], colours + [colours[0]] * 495)
        row = dict(record(), props=[dict(measured(2), colour=c) for c in colours])
        tokens = objects.tokenise(vocab, row, 0.)
        back = objects.detokenise(vocab, tokens, 0, 0)
        self.assertEqual([p['colour'] for p in back['props']], colours[:16] + [colours[15]])
        row['props'] *= 40
        tokens = objects.tokenise(vocab, row, 0.)
        self.assertTrue(objects.MAX_TOKENS - 12 < len(tokens) <= objects.MAX_TOKENS)
        self.assertEqual(tokens[-1], vocab.token('slot', objects.MAX_PALETTE))

    def test_habits_and_boxes_survive_the_vocabulary_file(self):
        props = [measured(0, tilt=.4) for _ in range(3)] + [measured(1, tilt=.4, turn=-.4) for _ in range(2)]
        shape = [.1, .9, .2, 1., .7]
        rows = [dict(record(), props=props), dict(record(), props=[measured(0)] * 35)]
        vocab = objects.build_vocabulary(rows, {'tree': shape})
        self.assertEqual(objects.Vocabulary.from_json(vocab.to_json()).to_json(), vocab.to_json())
        self.assertEqual(vocab.boxes, [shape])
        self.assertEqual(vocab.follows, [True])
        self.assertEqual(vocab.classes, [[True, True] + [False] * 6])
        self.assertEqual(vocab.colliders, [False])
        self.assertEqual(objects.rotation_bin(measured(0), 0, vocab.follows[0], False), 0)
        self.assertEqual(objects.rotation_bin(props[3], 1, True, False), 128)
        props.pop()
        self.assertEqual(objects.build_vocabulary(rows).follows, [False])

    def test_v4_to_v5_by_meaning_and_v5_to_v5(self):
        v = self.vocab
        old = objects.Vocabulary(v.assets, v.textures, v.colours, version=4)
        tiny = lambda vocab: objects.ObjectsNet(vocab.sizes, d=32, layers=1, heads=2, memory_layers=1)
        for previous in (old, v):
            source, dest = tiny(previous), tiny(v)
            state = source.state_dict()
            fresh = {k: t.clone() for k, t in dest.state_dict().items()}
            saved = dict(config=source.config, model=state, vocabulary=previous.to_json())
            self.assertEqual(objects.train_on(dest, v, saved), 1.)
            now = dest.state_dict()
            for name in state:
                if not name.startswith(('token.', 'heads_out.', 'next_field.')):
                    self.assertTrue(torch.equal(now[name], state[name]), name)
            for field in v.fields:
                index = v.fields.index(field) + 1
                wanted = state['next_field.weight'][previous.fields.index(field) + 1] if field in previous.fields else fresh['next_field.weight'][index]
                self.assertTrue(torch.equal(now['next_field.weight'][index], wanted))
                if field == 'texture':
                    rows = [0, objects.TEXTURES]  # unused texture names have no match
                else:
                    rows = range(v.sizes[field])
                for i in rows:
                    # The old value is the stored rotation: the world turn of the same pose is its negative.
                    j = ((128 - i) % 128 if i >= 128 else -1) if field == 'rot' and previous.version == 4 else i
                    carry = 0 <= j < previous.sizes.get(field, 0)
                    for key in ('token.weight', 'heads_out.' + field + '.weight', 'heads_out.' + field + '.bias'):
                        a = v.token(field, i) if key == 'token.weight' else i
                        b = previous.token(field, j) if carry and key == 'token.weight' else j
                        self.assertTrue(torch.equal(now[key][a], state[key][b] if carry else fresh[key][a]), (key, field, i))

    def test_a_network_carried_into_new_fields_never_publishes_its_start(self):
        import train_objects
        v = self.vocab
        old = objects.Vocabulary(v.assets, v.textures, v.colours, version=4)
        tiny = lambda vocab: objects.ObjectsNet(vocab.sizes, d=32, layers=1, heads=2, memory_layers=1)
        four = dict(config=tiny(old).config, model=tiny(old).state_dict(), vocabulary=old.to_json())
        five = dict(config=tiny(v).config, model=tiny(v).state_dict(), vocabulary=v.to_json())
        # From version 4 the tint, the collider and most support classes start untrained.
        self.assertTrue(train_objects.adds_fields(four, v))
        self.assertFalse(train_objects.adds_fields(five, v))
        self.assertFalse(train_objects.adds_fields(four, old))
        # Only a network of the same vocabulary may keep the weights it started from.
        self.assertTrue(train_objects.start_may_win(True, False))
        self.assertFalse(train_objects.start_may_win(True, True))
        self.assertFalse(train_objects.start_may_win(False, False))
        # Every backward ran out of memory: no model, continued or not.
        with self.assertRaisesRegex(RuntimeError, 'did not train a single step'):
            steps.trained_enough('objects network', 0)
        steps.trained_enough('objects network', 1)

    def test_a_saved_version_four_network_still_writes_anchors(self):
        v = objects.Vocabulary(['tree.png'], ['rock.bmp'], self.vocab.colours, version=4)
        writer = objects.ObjectsNet(v.sizes, d=32, layers=1, heads=2, memory_layers=1)
        loaded = objects.ObjectsNet(**writer.config).eval()
        loaded.load_state_dict(writer.state_dict())
        v = objects.Vocabulary.from_json(v.to_json())
        memory, mask = loaded.encode_map(torch.randn(1, 16, 4, 4), torch.ones(1, 4, 4, dtype=torch.bool),
                                         torch.tensor([0]), torch.tensor([3]))
        # One picture, then end the palette. Once the only picture is used, only the end
        # and the old reserved collider picture remain.
        with torch.no_grad():
            loaded.heads_out['asset'].bias[:] = torch.tensor([30., -30., 0.])
        tokens = loaded.generate(memory, mask, palette_end=v.palette_end, max_tokens=33,
                                 forced=dict(spawn=objects.SPAWNS_END, slot=0, support=0))
        prop, = objects.detokenise(v, tokens, 0, 0)['props']
        self.assertIn('anchor', prop)
        self.assertNotIn('at', prop)
        self.assertTrue({'x', 'y', 'rotation'} <= prop.keys())

    def test_a_layout_spot_across_a_wall_does_not_split_the_flags(self):
        import worker
        torch.manual_seed(5)
        v = self.vocab
        net = objects.ObjectsNet(v.sizes, d=32, layers=1, heads=2, memory_layers=1, dropout=0.).eval()
        memory, mask = net.encode_map(torch.randn(1, 16, 8, 16), torch.ones(1, 8, 16, dtype=torch.bool),
                                      torch.tensor([0]), torch.tensor([3]))
        # Two rooms of the same size, a wall from the sky to the floor between them.
        kind = torch.zeros(64, 128, dtype=torch.uint8)
        kind[48:] = 1
        kind[:48, 62:66] = 1
        regions = worker.regions_of(kind)
        left, right = int(regions[40, 20]), int(regions[40, 100])
        self.assertNotEqual(left, right)
        standing = worker.standing_room(kind)
        for alpha_x, bravo_x in ((82., 430.), (430., 82.)):
            # The layout map has the Alpha flag on one side and the Bravo flag on the other, each
            # within one block of 128 units of its own side only.
            plan = worker.plan_of(dict(left=0, top=0, spawns=[[5, alpha_x, 170.], [6, bravo_x, 170.]]), 64, 128, 32)
            self.assertFalse(bool((plan[3][0] & plan[4][0]).any()))
            self.assertFalse(bool(plan[4][0][:, :64].any() if bravo_x > 256 else plan[4][0][:, 64:].any()))
            tokens = net.generate(memory, mask, vocab=v, regions=regions, standing=standing, layout=plan, always=(3, 4),
                                  max_tokens=60, props=False, forced=dict(spawn=objects.SPAWNS_END))
            flags = {team: (x / 4, y / 4) for team, x, y in objects.detokenise(v, tokens, 0, 0)['spawns']}
            self.assertEqual(sorted(flags), [5, 6])
            sides = {team: int(regions[int(y), int(x)]) for team, (x, y) in flags.items()}
            # Both in one air space: the first one's, on the side of its own spot.
            self.assertEqual(sides[5], sides[6])
            self.assertEqual(sides[5], left if alpha_x < 256 else right)

    def test_generation_obeys_the_drawing_picture_and_first_region(self):
        import worker
        torch.manual_seed(4)
        v = self.vocab
        net = objects.ObjectsNet(v.sizes, d=32, layers=1, heads=2, memory_layers=1, dropout=0.).eval()
        memory, mask = net.encode_map(torch.randn(1, 16, 4, 8), torch.ones(1, 4, 8, dtype=torch.bool),
                                      torch.tensor([0]), torch.tensor([3]))
        kind = torch.zeros(32, 64, dtype=torch.uint8)
        kind[24:] = 1
        kind[:, 10:12] = 1
        regions = worker.regions_of(kind)
        self.assertNotEqual(int(regions[17, 4]), int(regions[17, 40]))
        self.assertEqual(int(regions[17, 9]), int(regions[17, 4]))
        places = worker.places_of(kind)
        self.assertTrue(places[0, 24, 40] and places[3, 10, 11] and places[2, 2, 44])
        self.assertFalse(places[4].any())
        scenery = torch.zeros(3, 32, 64)
        scenery[1, 6, 40] = .4
        v.colliders = [False]
        for support in (2, 3, 6):
            v.classes = [[i in (support, 4) for i in range(8)]]
            tokens = net.generate(memory, mask, vocab=v, places=places, scenery=scenery, regions=regions,
                                  standing=worker.standing_room(kind), always=(3, 4, 1), max_tokens=110,
                                  forced=dict(spawn=objects.SPAWNS_END, asset=0, colour=0, slot=0, la=8))
            back = objects.detokenise(v, tokens, 0, 0)
            self.assertEqual(len(back['spawns']), 3)
            for _, x, y in back['spawns']:
                self.assertEqual(regions[y // 4, x // 4], regions[17, 40])
            # The layout map gives the least number of each kind and the place of each: two Alpha
            # starts, each within the reach of its own, although the list was told to end at once.
            # Its flag is marked in the middle of the sky, where nothing can stand: the flag is
            # written all the same, somewhere a flag can stand. A kind the mode never has is not
            # taken from the layout map, and no more of a kind than the mode has at most.
            plan = worker.plan_of(dict(left=-40, top=20, spawns=[[1, 160., 88.], [1, 100., 88.], [5, 160., 28.], [8, 100., 88.],
                                                                 [9, 8., 28.]]), 32, 64, 3)
            self.assertEqual([len(p) for p in plan], [0, 2, 0, 1, 0, 0, 0, 1, 1, 0])
            self.assertTrue(plan[1][0, 17, 50] and plan[1][0, 17, 52] and not plan[1][0, 17, 53] and not plan[1][0, 21, 50])
            self.assertTrue(plan[1][1, 17, 35] and plan[3][0, 2, 50] and plan[8][0, 2, 12])
            for most, starts in ((None, 2), ([1] * 10, 1)):
                tokens = net.generate(memory, mask, vocab=v, places=places, scenery=scenery, regions=regions, layout=plan,
                                      standing=worker.standing_room(kind), always=(3, 4, 1), never=(7,), most=most, max_tokens=110,
                                      forced=dict(spawn=objects.SPAWNS_END, asset=0, colour=0, slot=0, la=8))
                guided = objects.detokenise(v, tokens, 0, 0)['spawns']
                self.assertEqual(sorted(team for team, _, _ in guided), [1] * starts + [5, 6, 9])
                alpha = [(x / 4, y / 4) for team, x, y in guided if team == 1]
                for (x, y), column in zip(alpha, (50, 35)):
                    self.assertTrue((x - column) ** 2 + (y - 17) ** 2 <= 9)
            self.assertTrue(back['props'])
            for p in back['props']:
                self.assertEqual(p['support'], support)
                self.assertNotIn('collider', p)
                self.assertEqual(p['frame'], 'surface' if support == 3 else 'world')
                x, y = [z // 4 for z in p['at']]
                self.assertTrue(places[support, y, x])
                if support == 2:
                    self.assertTrue(abs(x - 40) <= 2 and abs(y - 6) <= 2)
        # The layer is one in which the drawing shows scenery where the class may lie: told to write
        # the back layer, a prop in the open air takes the middle one, the only one painted there.
        # Scenery fainter than PAINTED is none, and the choice is then left alone.
        v.classes = [[i == 2 for i in range(8)]]
        for strength, layer in ((.4, 1), (objects.PAINTED - .01, 0)):
            scenery[1, 6, 40] = strength
            tokens = net.generate(memory, mask, vocab=v, places=places, scenery=scenery, max_tokens=110,
                                  forced=dict(spawn=objects.SPAWNS_END, asset=0, colour=0, slot=0, la=0))
            written = objects.detokenise(v, tokens, 0, 0)['props']
            self.assertTrue(written)
            self.assertEqual({p['level'] for p in written}, {layer})
        # A map that lists pictures lists a tint, even when told to close the list at once: without
        # one it could place nothing. A map without pictures lists none and writes no prop.
        tinted = net.generate(memory, mask, vocab=v, max_tokens=400,
                              forced=dict(spawn=objects.SPAWNS_END, asset=0, colour=512, slot=0))
        closed = tinted.index(v.token('asset', v.palette_end))
        self.assertTrue(v.offset['colour'] <= tinted[closed + 1] < v.offset['colour'] + objects.COLOURS)
        empty = net.generate(memory, mask, vocab=v, forced=dict(spawn=objects.SPAWNS_END, asset=v.palette_end, slot=0))
        self.assertEqual(empty[-2:], [v.token('colour', objects.COLOURS), v.token('slot', objects.MAX_PALETTE)])
        self.assertFalse(objects.detokenise(v, empty, 0, 0)['props'])
        # A picture used only in the open air is not listed where the open air is no place for it.
        nowhere = places.clone()
        nowhere[2] = False
        tokens = net.generate(memory, mask, vocab=v, places=nowhere, max_tokens=110,
                              forced=dict(spawn=objects.SPAWNS_END, asset=0, colour=0, slot=0))
        self.assertFalse(objects.detokenise(v, tokens, 0, 0)['props'])
        # The list keeps pace: the third prop and any later one lie right of the first 128 units, and it ends after the sixth.
        tokens = net.generate(memory, mask, vocab=v, places=places, pace=[2] * (objects.ORIGIN + 2) + [6] * (objects.CELLS - objects.ORIGIN - 2),
                              forced=dict(spawn=objects.SPAWNS_END, asset=0, colour=0, slot=0, xc=objects.ORIGIN + 1))
        written = objects.detokenise(v, tokens, 0, 0)['props']
        self.assertEqual([p['at'][0] >= 128 for p in written], [False] * 2 + [True] * 4)
        # The palette is not closed before it has the least number of pictures, when there are so many.
        for least, listed in ((0, 0), (1, 1), (2, 1)):
            tokens = net.generate(memory, mask, vocab=v, places=places, max_tokens=110, pictures=least,
                                  forced=dict(spawn=objects.SPAWNS_END, asset=v.palette_end, colour=0, slot=0))
            self.assertEqual(sum(v.offset['asset'] <= t < v.offset['asset'] + len(v.assets) for t in tokens), listed)
        batch = torch.tensor([objects.tokenise(v, dict(record(), props=[measured(0)]), 0.).tolist()])
        loss, parts = net.loss(batch, memory, mask)
        self.assertTrue(torch.isfinite(loss) and 'collider' in parts and 'tint' in parts)
        loss.backward()


class WorkerTest(unittest.TestCase):
    def test_region_ground_matches_soldier_collision_types(self):
        import re
        import worker
        with open(os.path.join(ROOT, 'src', 'shared', 'soldatConstants.ts'), encoding='utf-8') as f:
            types = re.search(r'SOLDIER_COLLIDABLE_TYPES\s*=\s*new Set\(\[([\d,\s]+)\]', f.read())
        self.assertIsNotNone(types)
        conditional = {11, 13, 15, 17, 21, 22}
        self.assertEqual(set(worker.REGION_GROUND) | conditional, set(map(int, re.findall(r'\d+', types[1]))))
        self.assertFalse(conditional.intersection(worker.REGION_GROUND))
        kind = torch.zeros(11, 17, dtype=torch.uint8)
        for polygon in range(26):
            kind[:, 8] = polygon + 1
            labels = worker.regions_of(kind)
            self.assertEqual(int(labels[5, 3]) != int(labels[5, 13]), polygon in worker.REGION_GROUND, polygon)

    def test_regions_use_clear_windows_then_the_nearest_centre_within_three_pixels(self):
        import worker
        kind = torch.zeros(15, 21, dtype=torch.uint8)
        kind[:, 10] = 1
        kind[6:8, 10] = 0
        labels = worker.regions_of(kind)
        self.assertNotEqual(int(labels[6, 4]), int(labels[6, 16]))
        self.assertEqual(int(labels[6, 10]), int(labels[6, 4]))  # tie goes left
        self.assertEqual(int(labels[6, 11]), int(labels[6, 16]))
        kind[8, 10] = 0
        labels = worker.regions_of(kind)
        self.assertEqual(int(labels[6, 4]), int(labels[6, 16]))
        # A single roomy centre. Neither a square search nor repeated growth of the
        # assigned labels may reach (3, 1) from it.
        kind.fill_(1)
        kind[6:9, 9:12] = 0
        labels = worker.regions_of(kind)
        self.assertGreater(int(labels[7, 10]), 0)
        self.assertEqual(int(labels[7, 13]), int(labels[7, 10]))
        self.assertEqual(int(labels[9, 12]), int(labels[7, 10]))
        self.assertEqual(int(labels[8, 13]), 0)
        self.assertEqual(int(labels[7, 14]), 0)
        # Only modes whose library maps keep their spawn points in one air space are held to it.
        self.assertIn('ctf', worker.ONE_REGION)
        self.assertFalse({'climb', 'db', 'inf'} & set(worker.ONE_REGION))

    def test_peaks_find_spawns(self):
        import worker
        markers = torch.from_numpy(data.splat_markers(np.array([[1, 42., 22.], [1, 202., 62.], [6, 122., 42.]], np.float32),
                                                      0, 0, 0, 0, 64, 32)).float() / 255
        # A blob at full strength has a flat top. It is still one start point.
        markers = markers.clamp(max=.6) / .6
        found = sorted(worker.peaks(markers, 0, 0))
        self.assertEqual([p[0] for p in found], [1, 1, 6])
        for got, want in zip(found, [(42, 22), (202, 62), (122, 42)]):
            self.assertAlmostEqual(got[1], want[0], delta=2.5)
            self.assertAlmostEqual(got[2], want[1], delta=2.5)

    def test_polygon_types_are_settled_and_ground_stays_where_it_was_drawn(self):
        import worker
        x = torch.zeros(data.FEATURES, 48, 64)
        kinds = x[data.SLICES['kind']]
        kinds[0] = 8.                       # air everywhere,
        kinds[0, 8:40, 8:56] = -8.          # except one block of ground,
        kinds[1, 8:40, 8:56] = 8.           # which is plain ground the decoder is sure of
        kinds[1, 12:20, 12:20] = -8.        # with a pool of lava it is just as sure of,
        kinds[10, 12:20, 12:20] = 8.
        kinds[1, 26:29, 30:33] = 1.         # a few pixels where ice was about as likely as plain,
        kinds[5, 26:29, 30:33] = 1.2
        kinds[1, 24:36, 40:52] = 1.         # and a patch of a team door it is nowhere sure of
        kinds[12, 24:36, 40:52] = 1.5
        decor = x[data.SLICES['decor']]
        decor[:] = -8.
        decor[0, 2:6, 20:44] = 8.           # a strip of polygons in front of the players
        decor[0, 44, 10] = 8.               # and a stray pixel of them
        before = kinds.argmax(0)
        out = worker.tidy(x.clone())
        kind = out[data.SLICES['kind']].argmax(0)
        self.assertTrue(torch.equal(kind > 0, before > 0))
        self.assertTrue((kind[12:20, 12:20] == 10).all())
        self.assertTrue((kind[26:29, 30:33] == 1).all())
        self.assertTrue((kind[24:36, 40:52] == 1).all())
        self.assertEqual(sorted(torch.unique(kind).tolist()), [0, 1, 10])
        front = out[data.SLICES['decor']][0] > 0
        self.assertTrue(front[3:5, 22:42].all())
        self.assertFalse(bool(front[44, 10]))
        # A drawing with no ground at all stays empty.
        empty = torch.zeros(data.FEATURES, 16, 16)
        empty[0] = 8.
        self.assertEqual(int(worker.tidy(empty)[data.SLICES['kind']].argmax(0).sum()), 0)

    def test_ground_that_is_neither_ground_nor_air_is_settled_before_anything_is_placed(self):
        import worker
        height, width = 56, 96
        y, x = torch.meshgrid(torch.arange(height), torch.arange(width), indexing='ij')
        # Ground below that fades into the air above over 24 rows, in a pattern of eight columns.
        cover = ((y - 12) * 255 / 24 + 45 * torch.sin(x * torch.pi / 4)).clamp(0, 255)
        cover[y >= 36], cover[y < 12] = 255, 0
        cover[(x < 8) | (x >= 88) | (y >= 48)] = 0
        # A platform of one pixel, crisp but thin.
        thin = (y == 5) & (x >= 20) & (x < 70)
        cover[thin] = 150
        planes = torch.zeros(9, height, width, dtype=torch.uint8)
        planes[2] = cover.to(torch.uint8)
        ground = planes[2] >= 128
        planes[0, ground], planes[3, ground], planes[6, ground] = 1, 90, 255
        before = ground.clone()
        worker.decide(planes)
        ground = planes[0] > 0
        self.assertTrue(torch.equal(ground, planes[2] >= 128))
        self.assertTrue(ground[thin].all())
        # The surface was a comb of nine rows. It is one line, and the new ground looks like the old.
        surface = (ground & ~thin).int().argmax(0)[15:81]
        self.assertGreater(int((before & ~thin).int().argmax(0)[15:81].max() - (before & ~thin).int().argmax(0)[15:81].min()), 6)
        self.assertLessEqual(int(surface.max() - surface.min()), 3)
        self.assertTrue((ground & ~before).any())
        for plane, value in ((planes[3], 90), (planes[6], 255)):
            self.assertTrue((plane[ground] == value).all())

    def test_the_trainer_counts_what_maps_of_a_mode_have(self):
        import train_flow

        class Maps:
            # Twenty Capture the Flag maps with both flags and one to twenty starts of Alpha, three
            # deathmatch maps of which one has a start of Bravo.
            records = [dict(mode=data.MODES.index('ctf'), spawns=np.array([[5, 0, 0], [6, 0, 0]] + [[1, 0, 0]] * (i + 1), np.float32))
                       for i in range(20)]
            records += [dict(mode=data.MODES.index('symmetric'), spawns=np.array([[0, 0, 0]] * 4 + [[2, 0, 0]] * (i == 0), np.float32))
                        for i in range(3)]
        shares = train_flow.marker_shares(Maps, range(23))
        alpha, bravo, flag = (data.MARKERS.index(name) for name in ('alpha', 'bravo', 'flag_alpha'))
        self.assertEqual((shares['ctf'][alpha], shares['ctf'][flag], shares['ctf'][bravo]), (1., 1., 0.))
        self.assertAlmostEqual(shares['symmetric'][bravo], 1 / 3, places=3)
        most = train_flow.marker_most(Maps, range(23))
        # Nineteen of twenty maps have at most twenty starts of Alpha, the 95th percentile rounds up
        # to that; a kind no map of the mode has still counts as one.
        self.assertEqual((most['ctf'][alpha], most['ctf'][flag], most['ctf'][bravo]), (20, 1, 1))
        self.assertEqual((most['symmetric'][data.MARKERS.index('neutral')], most['symmetric'][bravo]), (4, 1))

    def test_what_every_map_of_a_mode_has_is_read_off_the_library(self):
        import worker

        class Models:
            sizes = {'ctf': [0] * 80, 'kb': [0] * 4}
            markers = {'ctf': [.25, 1., 1., .999, .999, .16, .68, .69, .51, .02],
                       'kb': [1., 1., 1., 1., 1., 1., 0., 0., 0., 0.]}
        self.assertEqual(worker.habits(Models, 'ctf'), ((1, 2, 3, 4), (9,), None))
        Models.most = {'ctf': [6, 9, 9, 1, 1, 1, 12, 12, 6, 3]}
        self.assertEqual(worker.habits(Models, 'ctf')[2], [6, 9, 9, 1, 1, 1, 12, 12, 6, 3])
        # Four maps say too little, and so does a network that was trained before this was kept.
        self.assertEqual(worker.habits(Models, 'kb'), ((), (), None))
        self.assertEqual(worker.habits(Models, 'climb'), ((), (), None))
        Models.markers = None
        self.assertEqual(worker.habits(Models, 'ctf'), ((), (), None))

    def test_props_touch_floors_and_ceilings(self):
        import worker
        kind = torch.zeros(60, 20, dtype=torch.uint8)
        kind[40:50] = 1                 # a slab: its top is a floor, its underside a ceiling
        floors, ceilings = worker.surfaces_of(kind)
        # Up to sixteen units above or below the line, and nowhere else.
        self.assertEqual(torch.nonzero(floors[:, 5]).flatten().tolist(), list(range(36, 44)))
        self.assertEqual(torch.nonzero(ceilings[:, 5]).flatten().tolist(), list(range(46, 54)))
        self.assertFalse(bool(worker.surfaces_of(torch.zeros(8, 8, dtype=torch.uint8)).any()))

    def test_spawn_points_have_room_above_and_a_safe_floor_below(self):
        import worker
        kind = torch.zeros(60, 40, dtype=torch.uint8)
        kind[50:, :] = 1                # a floor,
        kind[50:, 20:30] = 10           # part of it lava,
        kind[30:33, 0:10] = 1           # a ledge above its left end,
        kind[46:48, 32:40] = 1          # and a low roof over its right end
        room = worker.standing_room(kind)
        self.assertEqual(room.shape, (len(data.MARKERS), 60, 40))
        start, flag, kit = (room[data.MARKERS.index(name)] for name in ('alpha', 'flag_alpha', 'medikit'))
        # Above the floor as library maps have it: a start 10 to 46 units up, a flag or a kit 6 to 30.
        self.assertEqual(torch.nonzero(start[:, 15]).flatten().tolist(), list(range(38, 48)))
        self.assertEqual(torch.nonzero(flag[:, 15]).flatten().tolist(), list(range(42, 49)))
        self.assertTrue(torch.equal(flag, kit))
        # Not in the ground, not above lava, not under the low roof, not right under the ledge.
        self.assertFalse(bool(start[52, 15]) or bool(start[45, 25]) or bool(flag[48, 35]) or bool(start[35, 5]))
        self.assertTrue(bool(start[45, 5]))
        # On the ledge and on the roof one can stand as well.
        self.assertTrue(bool(start[27, 5]) and bool(start[43, 35]))
        # A map with no safe floor at all: any floor will do.
        lava = torch.zeros(20, 8, dtype=torch.uint8)
        lava[12:] = 10
        self.assertTrue(bool(worker.standing_room(lava)[0, 9, 3]))
        self.assertFalse(bool(worker.standing_room(torch.zeros(20, 8, dtype=torch.uint8)).any()))

    def test_the_floor_of_a_spawn_point_is_what_stops_the_soldier(self):
        import re
        import worker
        # The rule follows doesPolyCollideSoldier: what stops someone is SOLDIER_COLLIDABLE_TYPES,
        # what stops everyone who carries no flag is REGION_GROUND and the doors that only flag
        # carriers pass.
        with open(os.path.join(ROOT, 'src', 'shared', 'soldatConstants.ts'), encoding='utf-8') as f:
            types = re.search(r'SOLDIER_COLLIDABLE_TYPES\s*=\s*new Set\(\[([\d,\s]+)\]', f.read())
        anyone = {t for t in range(26) if any(worker.collides_soldier(t, team, flag) for team in (1, 2, 3, 4) for flag in (False, True))}
        self.assertEqual(anyone, set(map(int, re.findall(r'\d+', types[1]))))
        everyone = worker.soldier_floors()
        self.assertEqual({k - 1 for k in range(256) if everyone[k]}, set(worker.REGION_GROUND) | {22})
        self.assertEqual({k - 1 for k in range(256) if worker.soldier_floors(1)[k]} - set(worker.REGION_GROUND), {11, 22})
        self.assertFalse(bool(everyone[0]))
        # Normal ground on the left, lava on the right, and a bullet-only ledge over the lava.
        kind = torch.zeros(64, 128, dtype=torch.uint8)
        kind[48:, :64] = 1
        kind[48:, 64:] = 10
        kind[44:46, 64:] = 2
        room = worker.standing_room(kind)
        alpha, neutral, flag, kit = (room[data.MARKERS.index(name)] for name in ('alpha', 'neutral', 'flag_alpha', 'medikit'))
        # Four pixels over the ledge is lava for a soldier: he falls through to it.
        for mask in (alpha, neutral, flag, kit):
            self.assertFalse(bool(mask[40, 96]))
            self.assertFalse(bool(mask[:, 64:].any()))
            self.assertTrue(bool(mask[:, :60].any()))
        self.assertTrue(bool(alpha[40, 20]))
        # A team's door is a floor for that team only; the other team falls to the lava under it.
        door = torch.zeros(64, 128, dtype=torch.uint8)
        door[48:] = 10
        door[44:46, :64] = 12               # Alpha players' polygon over lava on the left
        door[44:46, 64:] = 1                # normal ground on the right
        room = worker.standing_room(door)
        alpha, bravo, neutral = (room[data.MARKERS.index(name)] for name in ('alpha', 'bravo', 'neutral'))
        self.assertTrue(bool(alpha[40, 20]))
        self.assertFalse(bool(bravo[:, :60].any()) or bool(neutral[:, :60].any()))
        self.assertTrue(bool(bravo[40, 96]) and bool(neutral[40, 96]))

    def test_the_objects_network_judges_the_scenery_bytes_the_assembler_reads(self):
        import re
        import worker
        with open(os.path.join(ROOT, 'src', 'shared', 'mapgen', 'assemble.ts'), encoding='utf-8') as f:
            painted = float(re.search(r'export const PAINTED\s*=\s*([\d.]+)', f.read())[1])
        self.assertEqual(painted, objects.PAINTED)
        # Either side of the rounding: 0.0402 is byte 10, 0.0412 is byte 11.
        scenery = torch.zeros(3, 4, 4)
        scenery[0, 1, 1], scenery[0, 2, 2], scenery[1, 0, 0], scenery[2, 3, 3] = .0402, .0412, 1.2, -.1
        stored = worker.scenery_bytes(scenery)
        self.assertEqual(stored.dtype, torch.uint8)
        self.assertEqual([int(stored[0, 1, 1]), int(stored[0, 2, 2]), int(stored[1, 0, 0]), int(stored[2, 3, 3])], [10, 11, 255, 0])
        offered = stored.float() / 255
        self.assertFalse(bool(offered[0, 1, 1] >= objects.PAINTED))
        self.assertTrue(bool(offered[0, 2, 2] >= objects.PAINTED))
        # Every byte is judged alike by both: assemble.ts asks for byte >= PAINTED * 255.
        every = torch.arange(256, dtype=torch.uint8)
        self.assertTrue(torch.equal(every.float() / 255 >= objects.PAINTED, every.double() >= painted * 255))

    def test_numbers_written_in_both_languages_are_the_same(self):
        import re
        import worker

        def constant(file, name):
            with open(os.path.join(ROOT, 'src', 'shared', 'mapgen', file), encoding='utf-8') as f:
                found = re.search(r'\b%s(?::[^=]+)?\s*=\s*(\[[^\]]*\]|[\w.]+)' % name, f.read())
            self.assertIsNotNone(found, f'{name} in {file}')
            return found[1]

        def numbers(text):
            return [float(n) for n in re.findall(r'\.?\d[\d.]*', text)]

        self.assertEqual(numbers(constant('api.ts', 'MAP_AI_SIDES')), list(flow.SIDES))
        self.assertEqual(numbers(constant('api.ts', 'MAP_AI_NEAR_COPY')), [worker.NEAR_COPY])
        self.assertEqual(numbers(constant('texturePlanes.ts', 'TEXTURE_ZERO')), [data.TEXTURE_ZERO])
        self.assertEqual(numbers(constant('texturePlanes.ts', 'TEXTURE_LEVELS')), [data.TEXTURE_LEVELS])
        # A prop is looked up as far as the network's position cell reaches.
        self.assertEqual(numbers(constant('assemble.ts', 'SNAP_REACH')), [objects.COARSE])
        # The class numbers of a prop: a side of the outline for every attached one, none for a free one.
        with open(os.path.join(ROOT, 'src', 'shared', 'mapgen', 'assemble.ts'), encoding='utf-8') as f:
            text = f.read()
        sides = dict(re.findall(r"(\d):'(\w+)'", re.search(r'const SUPPORT_SIDE[^{]*\{([^}]*)\}', text)[1]))
        self.assertEqual({int(k) for k in sides} | set(objects.FREE), set(range(8)))
        self.assertFalse({int(k) for k in sides} & set(objects.FREE))
        heads = re.search(r'const free=([^;]+),head=([^;]+);', text)
        self.assertEqual(tuple(map(int, re.findall(r'===(\d)', heads[1]))), objects.FREE)
        self.assertEqual(tuple(map(int, re.findall(r'===(\d)', heads[2]))), objects.HEAD)
        # The line of 45 degrees between floor, wall and ceiling.
        self.assertEqual(constant('surface.ts', 'SIDE_LIMIT'), 'Math.SQRT1_2')
        for steep, side in ((44, 0), (46, 3)):
            p = measured(0, tilt=math.radians(steep))
            self.assertEqual(objects.classify(p), side)
        rows, columns = torch.meshgrid(torch.arange(64.), torch.arange(64.), indexing='ij')
        for steep, channel in ((38, 0), (52, 3)):
            below = rows - 32 > (columns - 32) * math.tan(math.radians(steep))
            seen = worker.places_of(below.to(torch.uint8))[:, 32, 32]
            self.assertEqual([bool(seen[0]), bool(seen[3])], [channel == 0, channel == 3])

    def test_the_measuring_tool_puts_a_prop_into_the_class_the_network_learns(self):
        import json
        import random
        import subprocess
        draw = random.Random(5)
        rows = []
        for _ in range(4000):
            up, length = round(draw.uniform(-3.14, 3.14), 2), draw.choice((8, 30, 90, 200))
            facing = [None if draw.random() < .15 else round(draw.choice((up, up + math.pi, draw.uniform(-3.14, 3.14))) + draw.gauss(0, .5), 2)
                      for _ in range(2)]
            base = [round(draw.uniform(-200, 200), 1) for _ in range(2)]
            head = [round(base[0] + length * math.cos(up), 1), round(base[1] + length * math.sin(up), 1)]
            rows.append(dict(b=[*base, round(draw.gauss(0, 16), 1), facing[0]], h=[*head, round(draw.gauss(0, 16), 1), facing[1]],
                             c=[0, 0, round(draw.uniform(-60, 90), 1)], u=up))
        made = subprocess.run(['node', '--import', 'tsx', '--input-type=module', '-e', """
            import fs from 'node:fs';
            import {classifyProp} from './scripts/ai/mapgen/export-map.ts';
            console.log(JSON.stringify(JSON.parse(fs.readFileSync(0,'utf8')).map(classifyProp)));
        """], input=json.dumps(rows), text=True, cwd=ROOT, check=True, capture_output=True).stdout
        expected = [objects.classify(row) for row in rows]
        self.assertEqual(json.loads(made), expected)
        self.assertEqual(set(expected), set(range(8)))

    def test_a_flag_on_a_start_stays_and_a_faint_twin_goes(self):
        import worker
        # An Alpha start with the Alpha flag on it, and a Bravo start.
        spawns = np.array([[1, 42., 22.], [5, 42., 22.], [2, 202., 62.]], np.float32)
        markers = torch.from_numpy(data.splat_markers(spawns, 0, 0, 0, 0, 64, 32)).float() / 255
        # The decoder was less sure of the kind of the Bravo start: a faint copy among the neutral starts.
        markers[0] = markers[2] * .62
        found = sorted(worker.peaks(markers, 0, 0))
        self.assertEqual([p[0] for p in found], [1, 2, 5])

    def test_variants_have_their_own_seed_size_and_style(self):
        import worker

        class Models:
            sizes = {'ctf': [[20 + i, 40 + i, 3 if i % 2 else 0, 1 + i % 2, i] for i in range(60)]}
            styles = torch.arange(60.)[:, None].repeat(1, flow.STYLE)
            # Map 1 has hardly anything in it, the others are fuller the later they come.
            fullness = torch.cat((torch.tensor([5., 0.]), torch.arange(2., 60.)))
        picks = [worker.choose(Models, 'ctf', 'auto', 3, 0, np.random.default_rng(seed)) for seed in (7, 7, 8)]
        self.assertEqual(picks[0][:2], picks[1][:2])
        self.assertTrue(torch.equal(picks[0][2], picks[1][2]))
        self.assertNotEqual((picks[0][:2], picks[0][2][0].item()), (picks[2][:2], picks[2][2][0].item()))
        # Liked maps only, and the style is that of a liked map too: the map named with it.
        for h, w, style, donor in picks:
            self.assertEqual((h - 20) % 2, 1)
            self.assertEqual(int(style[0].item()) % 2, 1)
            self.assertEqual(int(style[0].item()), donor)
        # The emptiest tenth of the candidates never gives the style. Their sizes are still used.
        donors = {worker.choose(Models, 'ctf', 'auto', 3, 0, np.random.default_rng(seed))[3] for seed in range(400)}
        self.assertNotIn(1, donors)
        self.assertGreater(len(donors), 20)
        # A custom size keeps its size and still gets a style. A model without styles gives none.
        h, w, style, donor = worker.choose(Models, 'ctf', [3200, 1600], 0, 0, np.random.default_rng(1))
        self.assertEqual((h, w), (55, 105))
        self.assertEqual(style.shape, (flow.STYLE,))
        Models.styles = None
        self.assertEqual(worker.choose(Models, 'ctf', 'auto', 0, 0, np.random.default_rng(1))[2:], (None, None))

    def redrawn(self, worker, models, vocab, raw, folder):
        """A part of a finished map is drawn anew: the list outside it stays, and what is written lies in the part."""
        path = os.path.join(folder, 'part.planes')
        raw.tofile(path)
        inside, outside = [[1, -20., 44.], [7, 0., 44.]], [[1, -120., 44.], [5, 9000., 40.]]
        mine = dict(planes=path, left=-160, top=-96, width=96, height=64, spawns=outside + inside, inside=inside,
                    globals=record()['globals'], props=[dict(file=name, colour=[255, 255, 255]) for name in vocab.assets[:2] + ['unknown.png']])
        part = [[-64., -80.], [64., -80.], [64., 140.], [-64., 140.]]
        request = dict(id='part', out=folder, mode='ctf', seed=3, count=2, wanted=4, steps=8, part=part, map=mine)
        written, sampled = [], models.objects.generate
        models.objects.generate = lambda *args, **how: written.append((how, sampled(*args, **how))) or written[-1][1]
        try:
            two = worker.redraw(models, request)
            alone = worker.redraw(models, dict(request, seed=4, count=1, id='alone'))[0]
            worker.redraw(models, dict(request, map=dict(mine, props=[]), count=1, id='bare'))
            bare = written[-1][0]
            full = raw.copy()
            full[0] = 1
            full.tofile(path)
            solid = worker.redraw(models, dict(request, count=1, id='solid', part=[[-8., -80.], [8., -80.], [8., -70.]]))[0]
        finally:
            del models.objects.generate
        # Each drawing is the one its seed makes alone, and the planes cover the whole frame.
        with open(two[1]['planes'], 'rb') as a, open(alone['planes'], 'rb') as b:
            first, second = a.read(), b.read()
        self.assertEqual((len(first), first == second, two[1]['props']), (24 * 64 * 96, True, alone['props']))
        how, tokens = written[0]
        own = objects.tokenise(vocab, dict(mine, props=[], colliders=[]), 0.).tolist()
        end = own.index(vocab.token('spawn', objects.SPAWNS_END))
        count = 1 + objects.GLOBAL_FIELDS.index('count')
        self.assertEqual(tokens[count], vocab.token('count', objects.count_bin(4)))
        # Spawn points: the same kinds in the same order, those outside at their own places.
        same = [a == b for a, b in zip(tokens[count + 1:end], own[count + 1:end])]
        kinds = len(objects.SPAWN_FIELDS)
        self.assertTrue(all(same[::kinds]))
        self.assertEqual(sum(all(same[i:i + kinds]) for i in range(0, len(same), kinds)) >= 2, True)
        self.assertEqual([team for team, _, _ in two[0]['spawns']], [1, 7])
        for _, x, y in two[0]['spawns']:
            self.assertTrue(-64 <= x <= 64 and -80 <= y <= 140, (x, y))
        # Pictures and tints are those of the map, places lie in the part.
        palette = tokens[end + 1:tokens.index(vocab.token('asset', vocab.palette_end))]
        self.assertEqual(palette, [vocab.token('asset', 0), vocab.token('asset', 1)])
        self.assertLessEqual(len(two[0]['props']), 4)
        self.assertTrue(how['places'].any())
        self.assertFalse(how['places'][:, :, :24].any() or how['places'][:, :, 56:].any())
        self.assertEqual((bare['props'], bare['places']), (False, None))
        # A part without any air: nothing can stand there.
        self.assertEqual(solid['spawns'][0][0], 1)

        # The sampler: outside the part the map itself, inside it something else.
        canvas = (16, 16)
        known, free = torch.randn((1, flow.LATENT, *canvas)), torch.zeros((1, 1, *canvas))
        free[..., 4:9, 6:11] = 1
        free[..., 4, 6:11] = .5
        z = flow.sample(models.flow, canvas, torch.tensor([[12, 12]]), torch.zeros(1, dtype=torch.long), torch.zeros(1, dtype=torch.long),
                        torch.zeros(1, dtype=torch.long), steps=8, guidance=1., generator=torch.Generator().manual_seed(5), known=known, free=free)
        off = (z - known).abs().amax(1)[0]
        self.assertLess(off[free[0, 0] == 0].max().item(), 1e-5)
        self.assertGreater(off[free[0, 0] == 1].min().item(), .05)

    def test_how_deep_a_place_lies_in_a_part(self):
        import worker
        part = [(0., 0.), (32., 0.), (32., 16.), (0., 32.)]
        depth = worker.depth_in(part, -8, -8, 8, 6, 6, 'cpu')
        self.assertEqual((depth > 0).int().tolist(), [[0] * 6, [0, 1, 1, 1, 1, 0], [0, 1, 1, 1, 1, 0], [0, 1, 1, 1, 0, 0], [0, 1, 0, 0, 0, 0], [0] * 6])
        self.assertEqual([round(v, 3) for v in depth[1].tolist()], [-4., 4., 4., 4., 4., -4.])
        self.assertEqual(round(depth[0, 0].item(), 3), -5.657)

    def decorated(self, worker, models, vocab, raw, folder):
        """Scenery for a finished map: its planes are only read, and its own beginning of the list is kept."""
        path = os.path.join(folder, 'mine.planes')
        raw = raw.copy()
        raw[9:12] = 0
        written = []
        sampled = models.objects.generate

        def run(mode='ctf', planes=raw, spawns=(), **more):
            planes.tofile(path)
            mine = dict(planes=path, left=-160, top=-96, width=96, height=64, spawns=[[1, -120., 44.], [5, 9000., 40.], *spawns],
                        globals=record()['globals'])
            models.objects.generate = lambda *args, **how: written.append((how, sampled(*args, **how))) or written[-1][1]
            try:
                made = worker.decorate(models, dict(dict(mode=mode, seed=5), map=mine, **more))
            finally:
                del models.objects.generate
            with open(path, 'rb') as f:
                self.assertEqual(f.read(), planes.tobytes())
            return made, written[-1][1], mine

        count = lambda tokens: tokens[1 + objects.GLOBAL_FIELDS.index('count')] - vocab.offset['count']
        made, tokens, mine = run()
        again = run()
        self.assertEqual((made, tokens), again[:2])
        self.assertEqual(len(made['props']), 1)
        # The list begins as the one of the map itself does, spawn points outside the frame included, but for the amount.
        own = objects.tokenise(vocab, dict(mine, props=[], colliders=[]), 0.).tolist()
        end = own.index(vocab.token('spawn', objects.SPAWNS_END))
        at = 1 + objects.GLOBAL_FIELDS.index('count')
        self.assertEqual(tokens[:at] + tokens[at + 1:end], own[:at] + own[at + 1:end])
        # 384 units of floor: 7 pieces in Capture the Flag, more in RSCS and with "much", fewer where the game has room for few.
        self.assertEqual(count(tokens), objects.count_bin(384 / 1000 * 19))
        self.assertGreater(count(run(mode='rscs', amount='much')[1]), count(tokens))
        self.assertEqual(count(run(room=5)[1]), 1)
        pace = written[-1][0]['pace']
        self.assertEqual((len(pace), pace[-1], sorted(pace)), (objects.CELLS, 5, pace))
        self.assertEqual(run(room=0)[0]['props'], [])
        # Kits of the kinds the map has none of, on every quarter of the floors where one can stand, and nobody's start or flag.
        room = worker.standing_room(torch.from_numpy(raw[0]))
        for spawns, teams in (((), {7, 8}), ([[7, 0., 44.]], {8}), ([[7, 0., 44.], [8, 20., 44.]], set())):
            kits = run(spawns=spawns)[0]['kits']
            self.assertEqual({team for team, _, _ in kits}, teams)
            for team in teams:
                self.assertEqual({int((x + 160) // 96) for t, x, _ in kits if t == team}, {0, 1, 2, 3})
            for team, x, y in kits:
                self.assertTrue(bool(room[data.MARKER_OF_TEAM[team], int((y + 96) // 4), int((x + 160) // 4)]))
        # Only where the maps of the mode have them, and no more than they have.
        models.markers, models.most = dict(ctf=[1.] * 6 + [.6, .4] + [1.] * 2), dict(ctf=[2] * 10)
        try:
            kits = run()[0]['kits']
        finally:
            models.markers = models.most = None
        self.assertEqual([team for team, _, _ in kits], [7, 7])
        # Scenery the map has keeps its place, and the floor under it does not count. A backdrop does not stand in the way.
        half, behind = raw.copy(), raw.copy()
        half[10, 30:44, :60] = 200
        behind[9] = 200
        places = lambda planes: run(planes=planes)[0] and written[-1][0]['places']
        self.assertFalse(bool(places(half)[:, 22:52, :68].any()))
        self.assertTrue(bool(places(half)[0, 40, 68:].all()))
        self.assertEqual(count(written[-1][1]), objects.count_bin((96 - 68) * 4 / 1000 * 19))
        self.assertTrue(torch.equal(places(behind), places(raw)))
        # Something hangs under a platform, but nothing under the map itself.
        thin = raw.copy()
        thin[0, 48:] = thin[0, :, 88:] = 0
        self.assertFalse(bool(places(thin)[1].any()))
        thin[0, 58:, 50:] = 1
        self.assertEqual([bool(places(thin)[1, 48, x]) for x in (20, 80)], [False, True])
        half[10, 30:44] = 200
        self.assertEqual(run(planes=half)[0]['props'], [])

    def test_a_whole_request_goes_through_all_three_networks(self):
        import tempfile
        import worker
        torch.manual_seed(6)
        count = 12
        with tempfile.TemporaryDirectory() as folder:
            # Three untrained networks, saved the way the trainers save them.
            coder = AutoEncoder(encoder=(16, 16, 16), decoder=(16, 16, 16))
            torch.save(dict(config=coder.config, model=coder.state_dict()), os.path.join(folder, 'autoencoder.pt'))
            net = flow.MapNet(width=32, depth=1)
            painted = torch.zeros((count, 9, 8, 8), dtype=torch.uint8)
            painted[:, 3:6] = torch.randint(0, 256, (count, 3, 8, 8), dtype=torch.uint8)
            painted[:, 6] = 255
            # Cells, taste and symmetry of each library map and its place in the lists.
            sizes = {'ctf': [[12 + i % 3, 16 + i % 4, 3, 1, i] for i in range(count)]}
            torch.save(dict(config=net.config, model=net.state_dict(), mean=torch.zeros(16), std=torch.ones(16),
                            empty=torch.zeros(16), sizes=sizes, styles=torch.randn(count, flow.STYLE),
                            palettes=torch.stack([worker.palette_of(p) for p in painted]), report=dict(steps=1)),
                       os.path.join(folder, 'flow.pt'))
            vocab = objects.Vocabulary(['tree.png', 'crate.bmp'], ['rock.bmp'],
                                       [[255, 255, 255], [255, 34, 34]] + [[255, 255, 255]] * (objects.COLOURS - 2))
            writer = objects.ObjectsNet(vocab.sizes, d=32, layers=1, heads=2, memory_layers=1, dropout=0.)
            # Make the tiny writer give us a real row to inspect, even with random weights.
            # The first slot follows the tint terminator, subsequent ones follow a collider.
            with torch.no_grad():
                writer.heads_out['asset'].bias[vocab.palette_end] = -30
                writer.heads_out['colour'].bias[objects.COLOURS] = -30
                slot = writer.heads_out['slot']
                slot.weight.zero_()
                slot.bias.zero_()
                slot.weight[0, 0], slot.weight[objects.MAX_PALETTE, 0] = 10., -10.
                writer.token.weight[vocab.token('colour', objects.COLOURS), 0] = 1000.
                writer.token.weight[vocab.offset['collider']:, 0] = -1000.
            torch.save(dict(config=writer.config, model=writer.state_dict(), vocabulary=vocab.to_json(), report={}),
                       os.path.join(folder, 'objects.pt'))

            models = worker.Models(folder, 'cpu')
            stages = []
            request = dict(mode='ctf', seed=3, count=2, steps=8, scenery='light', out=folder, id='whole')
            maps = worker.generate(models, request, lambda done, total, stage: stages.append(stage))
            self.assertEqual([m['seed'] for m in maps], [3, 4])
            self.assertEqual(stages[0], 'drawing_the_layout')
            self.assertIn('placing_scenery', stages)
            self.assertEqual(stages[-1], 'done')
            for m in maps:
                # Nine planes of the map, three of scenery, twelve of the texture field.
                self.assertEqual(os.path.getsize(m['planes']), 24 * m['width'] * m['height'])
                self.assertEqual(m['globals']['texture'], 'rock.bmp')
                self.assertEqual(len(m['props']), 1)
                self.assertEqual(m['colliders'], [])
                prop = m['props'][0]
                self.assertEqual((len(prop['at']), len(prop['box'])), (2, 4))
                self.assertGreater(prop['scaleY'], 0)
                self.assertIn(prop['frame'], ('surface', 'world'))
                self.assertNotIn('rotation', prop)
                self.assertTrue(math.isfinite(prop['turn']))
                kind = torch.from_numpy(np.fromfile(m['planes'], np.uint8).reshape(24, m['height'], m['width'])[0].copy())
                room = worker.standing_room(kind)
                for team, x, y in m['spawns']:
                    self.assertIn(team, data.TEAM_OF_MARKER)
                    self.assertTrue(m['left'] <= x <= m['left'] + 4 * m['width'] and m['top'] <= y <= m['top'] + 4 * m['height'])
                    # Even a network that knows nothing writes its spawn points where one can stand.
                    # (When it writes none, the list is that of the blobs in the drawing.)
                    marker = data.TEAM_OF_MARKER.index(team)
                    if 'drawnSpawns' in m and room[marker].any():
                        self.assertTrue(bool(room[marker, int((y - m['top']) // 4), int((x - m['left']) // 4)]), (team, x, y))
            # Read the actual binary planes and worker JSON with the same assembler as the server.
            import json
            import subprocess
            subprocess.run(['node', '--import', 'tsx', '--input-type=module', '-e', """
                import fs from 'node:fs';
                import assert from 'node:assert/strict';
                import {assembleMap} from './src/shared/mapgen/assemble.ts';
                for(const m of JSON.parse(fs.readFileSync(0,'utf8'))){
                  m.planes=fs.readFileSync(m.planes);
                  const {map,report}=assembleMap(m,{pictureSize:()=>({width:64,height:64})});
                  assert.equal(map.props.length+report.coveringProps+report.unsupportedProps+report.undrawnProps,1);
                  for(const p of map.props)assert.ok([p.x,p.y,p.rotation].every(Number.isFinite));
                }
            """], input=json.dumps(maps), text=True, cwd=ROOT, check=True)
            # The second variant is the map its seed draws alone.
            alone = worker.generate(models, dict(request, seed=4, count=1, id='alone'))[0]
            with open(maps[1]['planes'], 'rb') as a, open(alone['planes'], 'rb') as b:
                self.assertEqual(a.read(), b.read())
            self.assertEqual(alone['spawns'], maps[1]['spawns'])
            self.assertEqual(alone['props'], maps[1]['props'])
            # After extra lessons in a mode the maps of that mode, and no others, are drawn with their weights.
            torch.save(dict(model={k: (v + .05 * torch.randn_like(v)).half() for k, v in net.state_dict().items()}), os.path.join(folder, 'flow-ctf.pt'))
            with open(os.path.join(folder, 'model.json'), 'w', encoding='utf-8') as f:
                json.dump(dict(lessons=dict(ctf=dict(maps=25))), f)
            taught = worker.Models(folder, 'cpu')

            def planes_of(models, mode):
                with open(worker.generate(models, dict(request, seed=4, count=1, id='mode', mode=mode))[0]['planes'], 'rb') as f:
                    return f.read()
            for mode in ('climb', 'ctf', 'climb'):
                self.assertEqual(planes_of(taught, mode) == planes_of(models, mode), mode != 'ctf', mode)
            # A lesson from corrected drawings is for every mode without lessons of its own.
            os.link(os.path.join(folder, 'flow-ctf.pt'), os.path.join(folder, 'flow-corrections.pt'))
            with open(os.path.join(folder, 'model.json'), 'w', encoding='utf-8') as f:
                json.dump(dict(lessons=dict(ctf=dict(maps=25), corrections=dict(maps=10))), f)
            corrected = worker.Models(folder, 'cpu')
            corrected.load()
            for mode, file in (('climb', 'flow-corrections.pt'), ('ctf', 'flow-ctf.pt'), ('db', 'flow-corrections.pt')):
                corrected.map_network(mode)
                self.assertEqual(corrected.weights, file)
            # Without scenery it is the map the seed draws with as much scenery as the network
            # likes, less the scenery: texture, sky and spawn points are the same.
            free = worker.generate(models, dict(request, seed=4, count=1, scenery='auto', id='free'))[0]
            bare = worker.generate(models, dict(request, seed=4, count=1, scenery='none', id='bare'))[0]
            self.assertEqual(bare['props'], [])
            self.assertEqual(bare['colliders'], [])
            self.assertEqual(bare['spawns'], free['spawns'])
            self.assertEqual(bare['globals'], free['globals'])
            # "Stay close to": a library map as the example. The drawing has its size and takes its
            # style from it (this path once failed on the shape of that style).
            example = raw_map()[:len(data.PLANES)]
            path = os.path.join(folder, 'example.planes')
            example.tofile(path)
            close = worker.generate(models, dict(request, seed=9, count=1, id='close', like=dict(
                planes=path, left=-160, top=-96, width=96, height=64, spawns=[[1, -120., 44.]], strength=.5)))[0]
            self.assertEqual((close['width'], close['height'], close['redrawn']), (96, 64, 0))
            self.assertEqual(os.path.getsize(close['planes']), 24 * 96 * 64)
            # An example longer than the largest canvas is refused in plain words.
            long = os.path.join(folder, 'long.planes')
            cells = flow.SIDES[-1] + 8
            np.zeros((len(data.PLANES), 64, 8 * cells), np.uint8).tofile(long)
            with self.assertRaisesRegex(ValueError, 'too large'):
                worker.generate(models, dict(request, seed=9, count=1, id='long', like=dict(
                    planes=long, left=0, top=0, width=8 * cells, height=64, spawns=[], strength=.5)))
            # A layout map: the first variant has its size and names it, and holds its ground where the
            # layout has ground at the scale of the blocks. The second variant has no layout map and
            # is the map its seed draws alone. A layout map too long for a canvas is not followed.
            plan = dict(planes=path, left=-160, top=-96, width=96, height=64, spawns=[[1, -120., 44.]], name='ctf_Plan', coarse=2)
            led, loose = worker.generate(models, dict(request, seed=11, count=2, id='led', layout=[plan, None]))
            self.assertEqual((led['width'], led['height'], led['layout'], led['redrawn']), (96, 64, 'ctf_Plan', 0))
            self.assertNotIn('layout', loose)
            own = worker.generate(models, dict(request, seed=12, count=1, id='own'))[0]
            with open(loose['planes'], 'rb') as a, open(own['planes'], 'rb') as b:
                self.assertEqual(a.read(), b.read())
            # "More like this": the followed map gives its style and its colours as well. Another library
            # map of the request (its taste) then changes nothing of the style.
            seen, sampled = [], worker.sample
            try:
                worker.sample = lambda *args, **more: seen.append(more['style']) or sampled(*args, **more)
                for way in (False, True):
                    worker.generate(models, dict(request, seed=11, count=1, id='styled', layout=[dict(plan, style=way)]))
            finally:
                worker.sample = sampled
            raw = np.fromfile(path, np.uint8).reshape(len(data.PLANES), 64, 96)
            marks = data.splat_markers(np.asarray(plan['spawns'], np.float32), -160, -96, 0, 0, 96, 64)
            latent = encode_map(models.autoencoder, data.featurise(torch.from_numpy(np.concatenate((raw, marks)))[None])[0])
            own = flow.style_of(((latent[None] - models.mean) / models.std)[0])
            self.assertFalse(torch.allclose(seen[0][0], own, atol=1e-4))
            self.assertTrue(torch.allclose(seen[-1][0], own, atol=1e-4))
            refused = worker.generate(models, dict(request, seed=11, count=1, id='wide', layout=[dict(
                plan, planes=long, left=0, top=0, width=8 * cells, height=64, spawns=[])]))[0]
            self.assertNotIn('layout', refused)
            self.decorated(worker, models, vocab, raw, folder)
            self.redrawn(worker, models, vocab, raw, folder)
            # The sampler itself: the broad average of the drawing is the layout's until the last stretch.
            canvas = (16, 16)
            guide = torch.randn((1, flow.LATENT, *canvas))
            args = (models.flow, canvas, torch.tensor([[12, 12]]), torch.zeros(1, dtype=torch.long), torch.zeros(1, dtype=torch.long),
                    torch.zeros(1, dtype=torch.long))
            broad = lambda v: torch.nn.functional.avg_pool2d(v, 4)
            kept = flow.sample(*args, steps=8, guidance=1., generator=torch.Generator().manual_seed(5), layout=guide, coarse=4,
                               layout_until=1.)
            free_ = flow.sample(*args, steps=8, guidance=1., generator=torch.Generator().manual_seed(5))
            self.assertLess((broad(kept) - broad(guide)).abs().mean().item(), .35 * (broad(free_) - broad(guide)).abs().mean().item())
            self.assertTrue(models.loaded and models.objects)
            self.assertEqual({mode: len(rows) for mode, rows in models.sizes.items()}, {'ctf': count})

    def test_colours_are_brought_to_the_palette_of_a_library_map(self):
        import worker
        torch.manual_seed(4)
        # A library map in shades of brown: the colours vary along one line.
        shade = torch.rand(40, 60)
        brown = torch.stack((.2 + .5 * shade, .15 + .35 * shade, .1 + .2 * shade))
        library = torch.zeros((9, 40, 60), dtype=torch.uint8)
        library[3:6] = (brown * 255).round().to(torch.uint8)
        library[6] = 255
        palette = worker.palette_of(library)
        self.assertEqual(palette.shape, (9,))
        # A drawing of every hue, darker towards the bottom, half transparent at its right edge.
        drawing = torch.zeros((9, 40, 60), dtype=torch.uint8)
        fade = torch.linspace(1., .3, 40)[:, None]
        drawing[3:6] = (torch.rand(3, 40, 60) * fade * 255).to(torch.uint8)
        drawing[6] = 255
        drawing[6, :, -4:] = 128
        drawing[3:6, :, -4:] //= 2
        before = drawing.clone()
        worker.repaint(drawing, palette)
        after = worker.palette_of(drawing)
        self.assertTrue(torch.allclose(after[:3], palette[:3], atol=.02))
        self.assertTrue(torch.allclose(after[3:], palette[3:], atol=.004))
        # What was darker is still darker, and nothing but the colours changed.
        light = lambda planes: planes[3:6, :, :50].float().mean((0, 2))   # noqa: E731
        self.assertGreater(light(drawing)[:10].mean().item(), light(drawing)[-10:].mean().item() + 3)
        self.assertTrue(torch.equal(drawing[[0, 1, 2, 6, 7, 8]], before[[0, 1, 2, 6, 7, 8]]))
        # Colours stay premultiplied: never brighter than the opacity allows.
        self.assertLessEqual(int(drawing[3:6, :, -4:].max()), 129)
        # Colours are only ever drawn together. A drawing with less colour than the library map
        # keeps its own spread and takes the mean alone: its grain must not become speckles.
        pale = torch.zeros((9, 40, 60), dtype=torch.uint8)
        pale[3:6] = (200 + 6 * torch.rand(3, 40, 60)).to(torch.uint8)
        pale[6] = 255
        spread = worker.palette_of(pale)[3:]
        worker.repaint(pale, palette)
        self.assertTrue(torch.allclose(worker.palette_of(pale)[:3], palette[:3], atol=.02))
        self.assertTrue((worker.palette_of(pale)[[3, 6, 8]] <= spread[[0, 3, 5]] + 1e-5).all())
        # A map without colours, or no palette at all, leaves the drawing alone.
        empty = torch.zeros((9, 8, 8), dtype=torch.uint8)
        self.assertTrue(torch.isnan(worker.palette_of(empty)).all())
        untouched = before.clone()
        worker.repaint(untouched, worker.palette_of(empty))
        worker.repaint(untouched, None)
        self.assertTrue(torch.equal(untouched, before))


class SourceTest(unittest.TestCase):
    def test_no_script_reads_a_name_that_nothing_defines(self):
        """A file compiles with a constant missing and only fails when the line runs: the worker once
        lost one in an edit, and no test drew scenery. Every name a script reads is defined somewhere
        in it, imported or built in."""
        import ast
        import builtins
        import glob
        known = set(dir(builtins)) | {'__file__', '__name__', '__doc__', '__spec__'}
        checked = 0
        for path in sorted(glob.glob(os.path.join(ROOT, 'scripts', 'ai', '*.py')) + glob.glob(os.path.join(ROOT, 'scripts', 'ai', 'mapgen', '*.py'))):
            with open(path, encoding='utf-8') as f:
                tree = ast.parse(f.read())
            defined = set(known)
            for node in ast.walk(tree):
                if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                    defined.add(node.name)
                if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda)):
                    a = node.args
                    defined.update(arg.arg for arg in a.posonlyargs + a.args + a.kwonlyargs + [x for x in (a.vararg, a.kwarg) if x])
                elif isinstance(node, (ast.Import, ast.ImportFrom)):
                    defined.update((alias.asname or alias.name).split('.')[0] for alias in node.names)
                elif isinstance(node, ast.Name) and isinstance(node.ctx, (ast.Store, ast.Del)):
                    defined.add(node.id)
                elif isinstance(node, ast.ExceptHandler) and node.name:
                    defined.add(node.name)
                elif isinstance(node, (ast.Global, ast.Nonlocal)):
                    defined.update(node.names)
            missing = sorted({(node.id, node.lineno) for node in ast.walk(tree)
                              if isinstance(node, ast.Name) and isinstance(node.ctx, ast.Load) and node.id not in defined})
            self.assertEqual(missing, [], os.path.basename(path))
            checked += 1
        self.assertGreater(checked, 20)


if __name__ == '__main__':
    unittest.main()
