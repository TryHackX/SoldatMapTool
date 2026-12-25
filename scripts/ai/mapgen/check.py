"""Whether the trainers can start at all: Python, PyTorch, NumPy and the device asked for.

  python -B -u scripts/ai/mapgen/check.py [auto|cpu|cuda] [FLOW.pt [OBJECTS.pt]]

The drivers run this first. A trainer that dies later is started again after a while, which would
only hide for half an hour that something is not installed. With the networks a training goes on from,
it also says whether they still fit this program: the second one is only read after hours.
"""
import os
import sys

import numpy  # noqa: F401
import torch  # noqa: F401

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from gpu_budget import resolve_device  # noqa: E402

if __name__ == '__main__':
    device, *files = sys.argv[1:] or ['auto']
    try:
        resolve_device(device)
    except RuntimeError:
        sys.exit('PyTorch finds no graphics card it can use. Choose another device, or install PyTorch with CUDA.')
    if files:
        sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
        import train_flow
        train_flow.start_from(train_flow.MapNet(train_flow.WIDTH, train_flow.DEPTH), files[0])
    if len(files) > 1:
        import train_objects
        vocab = train_objects.Vocabulary.from_json(torch.load(files[1], map_location='cpu', weights_only=True)['vocabulary'])
        train_objects.start_from(train_objects.network(vocab.sizes, train_objects.WIDTH, train_objects.LAYERS), vocab, files[1])
