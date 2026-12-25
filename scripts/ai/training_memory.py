"""Keep complete reusable representations close to the training device."""
import torch

MIB = 1024 ** 2


def memory_report(tensor, storage, free=0, total=0):
    return dict(storage=storage, rows=len(tensor),
                datasetMiB=round(tensor.numel() * tensor.element_size() / MIB, 2),
                gpuTotalMiB=round(total / MIB), gpuFreeMiB=round(free / MIB),
                peakReservedMiB=0)


def finish_memory(report, device):
    if device == 'cuda':
        report['peakReservedMiB'] = round(torch.cuda.max_memory_reserved() / MIB)


def gpu_formats(size, free, total):
    """Leave room for activations, gradients, cuDNN workspaces and the desktop."""
    reserve = max(1536 * MIB, min(3072 * MIB, total // 5))
    return [kind for kind, factor in [('cuda-f32', 4), ('cuda-u8', 1)]
            if size * factor + reserve <= free]


def normalize(batch, rgba):
    result = batch.float().div_(255.)
    if rgba:
        result[..., :3].mul_(result[..., 3:4])
    return result


class TrainingBank:
    """Input is a host uint8 tensor, either NHWC (visual) or NCHW (spatial).

    Prefer precomputed float32 targets. A larger library can instead keep
    compact bytes on the GPU, then on the host. All policies retain all rows
    and use the same normalization, splits, batch sizes and training schedule.
    """
    def __init__(self, source, device, *, rgba=False):
        if source.dtype != torch.uint8 or source.device.type != 'cpu':
            raise ValueError('Expected host byte representations')
        self.device = device
        self.rgba = rgba
        self.data = source
        free = total = 0
        storage = 'cpu-u8'
        if device == 'cuda':
            free, total = torch.cuda.mem_get_info()
            for kind in gpu_formats(source.numel(), free, total):
                try:
                    if kind == 'cuda-f32':
                        self.data = self._prepare(source)
                    else:
                        self.data = source.to(device)
                    storage = kind
                    break
                except torch.cuda.OutOfMemoryError:
                    # Free memory can change between the query and allocation.
                    # Discard only the incomplete cache and retry with fewer bytes.
                    continue
        elif not rgba and source.numel() * 4 <= 512 * MIB:
            self.data = normalize(source, False)
            storage = 'cpu-f32'
        self.report = memory_report(self.data, storage, free, total)
        print('Training representations', self.report)

    def _prepare(self, source):
        data = torch.empty(source.shape, dtype=torch.float32, device=self.device)
        # Bound staging memory, even when one cache is several GiB.
        for start in range(0, len(source), 512):
            block = source[start:start+512].to(self.device)
            data[start:start+len(block)].copy_(normalize(block, self.rgba))
        return data

    def __len__(self):
        return len(self.data)

    def release(self):
        """Only the tiny metadata record is needed after final encoding."""
        self.data = None

    def _batch(self, data):
        if data.dtype == torch.uint8:
            data = normalize(data.to(self.device), self.rgba)
        return data.permute(0, 3, 1, 2) if self.rgba else data

    def __getitem__(self, ids):
        indices = ids.to(self.data.device)
        return self._batch(self.data.index_select(0, indices))

    def batches(self, size):
        for data in self.data.split(size):
            yield self._batch(data)
