"""One GPU memory policy for every local trainer and inference worker.

Trainers run one at a time under the shared training lock, so each of them may
use the whole budget. The budget is measured, never hard-coded: it is the
memory free right now minus a reserve that keeps the desktop, the browser and
the game responsive. Set SMS_GPU_BUDGET_MIB to pin a smaller budget.
"""
import os
import sqlite3
import sys

import torch

MIB = 1024 ** 2


def resolve_device(preference='auto'):
    """Map auto, cpu or cuda to an available device. An explicit cuda request must not fall back silently."""
    if preference == 'cpu':
        return 'cpu'
    if torch.cuda.is_available():
        return 'cuda'
    if preference == 'cuda':
        raise RuntimeError('CUDA requested but unavailable')
    return 'cpu'


def training_lock(home=os.path.join('data', 'generator')):
    """The training lock of the project a tool is started in, held for as long as the result is kept. For tools
    that use the card and are started by hand, not for what a driver or the server starts: those hold it themselves."""
    if not os.path.isdir(home):
        return None
    lock = sqlite3.connect(os.path.join(home, 'training.sqlite'), timeout=3, isolation_level=None)
    try:
        lock.execute('BEGIN EXCLUSIVE')
    except sqlite3.OperationalError as error:
        lock.close()
        if error.sqlite_errorcode != sqlite3.SQLITE_BUSY:
            raise
        sys.exit('Another training, or a drawing of the Map AI, is using the graphics card. Start again when it has ended.')
    return lock


def budget_bytes(free, total, requested_mib=None):
    """Pure policy, testable without a GPU. Returns the bytes this process may reserve."""
    reserve = max(1024 * MIB, total // 10)
    available = max(256 * MIB, free - reserve)
    limit = min(available, int(total * .92))
    if requested_mib:
        limit = min(limit, max(256, int(requested_mib)) * MIB)
    return max(256 * MIB, limit)


def configure(device, threads=4):
    """Apply the shared budget and the fast-math settings. Returns a small report for the training summary."""
    torch.set_num_threads(threads)
    if device != 'cuda':
        return dict(device='cpu', budgetMiB=0, freeMiB=0, totalMiB=0)
    free, total = torch.cuda.mem_get_info()
    requested = os.environ.get('SMS_GPU_BUDGET_MIB')
    limit = budget_bytes(free, total, int(requested) if requested and requested.isdigit() else None)
    torch.cuda.set_per_process_memory_fraction(min(1., limit / total))
    # TF32 and the cuDNN autotuner change speed, not the model format.
    torch.backends.cuda.matmul.allow_tf32 = True
    torch.backends.cudnn.allow_tf32 = True
    torch.backends.cudnn.benchmark = True
    torch.set_float32_matmul_precision('high')
    torch.cuda.reset_peak_memory_stats()
    return dict(device='cuda', budgetMiB=round(limit / MIB), freeMiB=round(free / MIB), totalMiB=round(total / MIB),
                name=torch.cuda.get_device_name())


def mixed_precision(device):
    """bfloat16 autocast needs no gradient scaler and is supported on RTX 30 and newer."""
    return device == 'cuda' and torch.cuda.is_bf16_supported()


def peak_mib(device):
    return round(torch.cuda.max_memory_reserved() / MIB) if device == 'cuda' else 0


def progress(done, total, note=''):
    """One machine-readable line for the Node driver. Other output stays human-readable."""
    print('@progress', int(done), int(total), note, flush=True)
