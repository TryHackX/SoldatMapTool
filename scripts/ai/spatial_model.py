"""Train an image VAE for the complete playfield. No artwork or original meshes are exported."""
import base64
import json
import time

import torch
from torch import nn
import torch.nn.functional as F
from gpu_budget import progress
from recognize import train_recognizer
from training_memory import TrainingBank, finish_memory


def read_samples(source):
    """The rows, and their compact rasters in one piece of memory."""
    rows, data = [], bytearray()
    with open(source, encoding='utf-8') as file:
        for line in file:
            row = json.loads(line)
            normal = row.pop('raster')
            raster = base64.b64decode(normal, validate=True)
            if len(raster) != 3 * 40 * 64:
                raise ValueError('Invalid spatial raster length')
            data.extend(raster)
            rows.append(row)
    return rows, data


def spatial_bank(data, device):
    if device == 'cuda':
        torch.cuda.reset_peak_memory_stats()
    raw = torch.frombuffer(data, dtype=torch.uint8).view(-1, 3, 40, 64)
    return TrainingBank(raw, device)


class Arena(nn.Module):
    def __init__(self):
        super().__init__()
        self.encode = nn.Sequential(
            nn.Conv2d(3, 32, 4, 2, 1), nn.BatchNorm2d(32), nn.LeakyReLU(.1),
            nn.Conv2d(32, 64, 4, 2, 1), nn.BatchNorm2d(64), nn.LeakyReLU(.1),
            nn.Conv2d(64, 96, 4, 2, 1), nn.BatchNorm2d(96), nn.LeakyReLU(.1),
            nn.Flatten(), nn.Linear(96 * 5 * 8, 256))
        self.decode = nn.Sequential(
            nn.Linear(128, 64 * 5 * 8), nn.LeakyReLU(.1), nn.Unflatten(1, (64, 5, 8)),
            nn.ConvTranspose2d(64, 32, 4, 2, 1), nn.LeakyReLU(.1),
            nn.ConvTranspose2d(32, 16, 4, 2, 1), nn.LeakyReLU(.1),
            nn.ConvTranspose2d(16, 3, 4, 2, 1))

    def forward(self, x):
        center, logvar = self.encode(x).chunk(2, 1)
        logvar = logvar.clamp(-8, 3)
        z = center + torch.randn_like(center) * (.5 * logvar).exp()
        logits = self.decode(z)
        reconstruction = F.binary_cross_entropy_with_logits(logits, x, reduction='none')
        terrain = reconstruction[:, 0].mean((1, 2))
        points = (reconstruction[:, 1:] * (1 + x[:, 1:] * 14)).mean((1, 2, 3))
        kl = (logvar.exp() + center.square() - 1 - logvar).mean(1)
        return terrain + .32 * points + .003 * kl


def train_spatial(rows, device, x, evaluation=None):
    start = time.monotonic()
    if len(rows) < 128 or sum(r['holdout'] for r in rows) < 8:
        return None, None
    if len(x) != len(rows):
        raise ValueError('Spatial raster and label counts differ')
    weights = torch.tensor([r['weight'] for r in rows], dtype=torch.float32, device=device)
    validation = torch.tensor([r['holdout'] for r in rows], device=device)
    train = torch.where(~validation)[0]
    valid = torch.where(validation)[0]
    if len(train) < 100:
        return None, None
    weights /= weights[train].mean()
    if device == 'cuda':
        torch.backends.cudnn.allow_tf32 = True
        torch.set_float32_matmul_precision('high')
    hardware = torch.cuda.get_device_name() if device == 'cuda' else 'CPU'
    torch.manual_seed(211025)
    net = Arena().to(device)
    params = sum(p.numel() for p in net.parameters())
    print('Spatial VAE', hardware, 'parameters', params, 'examples', len(train), len(valid))
    optimizer = torch.optim.AdamW(net.parameters(), lr=.0017)
    epochs = 68 if device == 'cuda' else 16
    batch = 192 if device == 'cuda' else 64

    def epoch_train(index):
        net.train()
        for ids in index[torch.randperm(len(index), device=device)].split(batch):
            samples = x[ids]
            if torch.rand(1).item() < .5:
                samples = samples.flip(3)
            optimizer.zero_grad(set_to_none=True)
            loss = (net(samples) * weights[ids]).mean()
            loss.backward()
            nn.utils.clip_grad_norm_(net.parameters(), 3.)
            optimizer.step()

    for epoch in range(epochs):
        if epoch == int(epochs * .6):
            optimizer.param_groups[0]['lr'] = .00055
        if epoch == int(epochs * .87):
            optimizer.param_groups[0]['lr'] = .0002
        epoch_train(train)
        if epoch % 5 == 0:
            print('Spatial epoch', epoch + 1, '/', epochs, 'elapsed', round(time.monotonic() - start), 's')
            # The recogniser and the final passes take the last fifth.
            progress(16 * (epoch + 1) // epochs, 20, 'spatial')
    net.eval()
    with torch.no_grad():
        # A second materialisation of the entire training fold can be larger
        # than the compact GPU bank. Keep validation bounded by one batch.
        mean = sum(x[i][:, 0].sum(0) for i in train.split(batch)) / len(train)
        baseline = error = 0.
        for i in valid.split(batch):
            held = x[i]
            predicted = net.decode(net.encode(held)[:, :128]).sigmoid()[:, 0]
            baseline += (held[:, 0] - mean).square().mean() * len(i)
            error += (predicted - held[:, 0]).square().mean() * len(i)
        baseline, error = (baseline / len(valid)).item(), (error / len(valid)).item()
        print('Spatial validation terrain MSE', round(error, 6), 'baseline', round(baseline, 6))
        if not 0 <= error < baseline:
            raise RuntimeError('Spatial model did not beat the baseline')
        check_codes = torch.cat([net.encode(i)[:, :128] for i in x.batches(batch)])
    validation_scores = train_recognizer(rows, check_codes, weights, validation, evaluation)
    del check_codes
    # Validation is a checkpoint, before the final passes over the entire local corpus.
    optimizer.param_groups[0]['lr'] = .00035
    for _ in range(5):
        epoch_train(torch.arange(len(x), device=device))
    net.eval()
    with torch.no_grad():
        centers = torch.cat([net.encode(i)[:, :128] for i in x.batches(batch)])
        if not torch.isfinite(centers).all():
            raise RuntimeError('Invalid spatial embeddings')
    report = x.report
    x.release()
    del optimizer
    recognition = train_recognizer(rows, centers, weights)
    peak = round(torch.cuda.max_memory_allocated() / 1048576) if device == 'cuda' else 0
    finish_memory(report, device)
    seconds = round(time.monotonic() - start)
    print('Spatial final', len(rows), 'maps', seconds, 's', peak, 'MiB')
    summary = dict(version=1, hardware=hardware, params=params, peakMiB=peak, seconds=seconds,
                   train=len(train), validation=len(valid), error=error, baseline=baseline, trainingMemory=report)
    if validation_scores:
        # Too few maps of a known mode teach no recogniser. The rest of the model is good without it.
        summary['classifier'] = validation_scores
    return summary, recognition
