"""What the trainers share around a step: batches made while the card works, a batch too large for the
memory, a loss that is no number, the maps they are judged on, and the checkpoint they go on from."""
import math
import os
import queue
import threading

import torch

from data import MODES


def looks_every(steps):
    """How many steps lie between two looks at the held-out maps. A rehearsal (rehearsal.ts) looks, and
    saves a checkpoint, every few steps, so that a run of seconds does what a run of hours does."""
    return int(os.environ.get('SMS_REHEARSAL') or steps)


def helpers(processes):
    """How many processes prepare maps beside the trainer. Each takes 1.4 GB of memory for a PyTorch of its own,
    which the few small maps of a rehearsal are not worth."""
    return min(processes, 1) if os.environ.get('SMS_REHEARSAL') else processes


def parameters(network):
    return sum(p.numel() for p in network.parameters())


def ahead(source, depth=3):
    """What `source` yields, made in a thread of its own, so that the card does not wait for the
    next batch. The thread ends when the loop over this ends; an error in it is raised here."""
    ready, left = queue.Queue(depth), threading.Event()

    def put(item):
        while not left.is_set():
            try:
                return ready.put(item, timeout=.1)
            except queue.Full:
                pass

    def work():
        try:
            for batch in source:
                put((batch, None))
                if left.is_set():
                    return
            put((None, None))
        except BaseException as error:
            put((None, error))

    thread = threading.Thread(target=work, daemon=True)
    thread.start()
    try:
        while True:
            batch, error = ready.get()
            if error is not None:
                raise error
            if batch is None:
                return
            yield batch
    finally:
        left.set()
        thread.join()


def pinned(tensors, device):
    """Tensors ready to be copied to the card while it works on something else."""
    return [x.pin_memory() for x in tensors] if device == 'cuda' else list(tensors)


def on_device(tensors, part, device):
    """The examples `part` (a slice) of a batch, on the device."""
    return [x[part].to(device, non_blocking=True) for x in tensors]


def in_pieces(count, work):
    """work(slice) for `count` examples: all at once or, when the memory does not hold that, in
    twice as many pieces, and so on. Returns the list of results, or None when not even single
    examples fit."""
    pieces = 1
    while True:
        size = -(-count // pieces)
        try:
            return [work(slice(at, min(count, at + size))) for at in range(0, count, size)]
        except torch.OutOfMemoryError:
            pass
        # Only outside the handler nothing holds the tensors of the failed attempt any more.
        torch.cuda.empty_cache()
        if size == 1:
            return None
        pieces *= 2


class Steps:
    """The steps of one network. A batch that does not fit the memory is learned from in pieces. One
    that fits in no size, or whose loss or gradient is no number, is left out: a single such step
    would turn every weight into 'not a number' for good. Many in a row mean that something else is
    wrong (another program holds the memory, the driver was reset): the trainer ends then, and the
    driver of the training starts it again from its checkpoint after a while."""

    IN_A_ROW = 20

    def __init__(self, name, network, optimizer, longest):
        self.name, self.optimizer, self.longest = name, optimizer, longest
        self.parameters = [p for p in network.parameters() if p.requires_grad]
        self.left_out = self.divided = self.row = 0

    def __call__(self, count, learn):
        """One step on `count` examples. learn(slice) returns the loss of those examples, weighted so
        that the pieces of a batch add up to its loss. Returns that sum, or None when the batch was
        left out."""
        def part_of(part):
            if part.start == 0:
                self.optimizer.zero_grad(set_to_none=True)
            loss = learn(part)
            loss.backward()
            return loss.item()

        losses = in_pieces(count, part_of)
        if losses is None:
            return self._leave_out('does not fit the memory')
        if len(losses) > 1:
            self.divided += 1
            if self.divided in (1, 10, 100, 1000, 10000):
                print('%s: %d batch(es) did not fit the memory at once, the last one was learned from in %d pieces'
                      % (self.name, self.divided, len(losses)), flush=True)
        loss, norm = sum(losses), torch.nn.utils.clip_grad_norm_(self.parameters, self.longest)
        if not (math.isfinite(loss) and math.isfinite(norm)):
            return self._leave_out('gave a loss or a gradient that is no number')
        self.optimizer.step()
        self.row = 0
        return loss

    def _leave_out(self, why):
        self.optimizer.zero_grad(set_to_none=True)
        torch.cuda.empty_cache()
        self.left_out += 1
        self.row += 1
        if self.left_out in (1, 10, 100, 1000):
            print('%s: left out %d batch(es), the last one %s' % (self.name, self.left_out, why), flush=True)
        if self.row >= self.IN_A_ROW:
            raise RuntimeError('%s: %d batches in a row could not be learned from, the last one %s'
                               % (self.name, self.row, why))


def twins(held, train, kind, rng):
    """Pairs of a held-out map and a map learned from that is of the same kind(index), for every held-out map
    that has one. How much better a network does on the second ones says whether it memorises: its loss
    depends far more on the mode, the size and the noise of a map."""
    alike = {}
    for index in train:
        alike.setdefault(kind(index), []).append(index)
    return [(int(index), int(rng.choice(alike[kind(index)]))) for index in rng.permutation(held) if kind(index) in alike]


def curve_of(history, most=60):
    """Both curves of a training for the panel, thinned evenly: [seconds, loss on the held-out maps of the pairs,
    loss on their twins]. A look has them behind its four other numbers."""
    rows = [list(row[3:]) for row in history if len(row) == 6]
    return rows[::-1][::math.ceil(len(rows) / most) or 1][::-1]


def per_mode(rows):
    """Rows of (mode, sum of losses, how many losses, maps) -> mode name -> mean loss and maps."""
    sums = {}
    for mode, loss, count, maps in rows:
        old = sums.get(int(mode), (0., 0, 0))
        sums[int(mode)] = (old[0] + loss, old[1] + count, old[2] + maps)
    return {MODES[mode]: dict(loss=loss / count, maps=maps) for mode, (loss, count, maps) in sorted(sums.items())}


def shown(modes):
    return '  ' + ' '.join('%s %.4f (%d)' % (mode, row['loss'], row['maps']) for mode, row in modes.items())


def number(score, name):
    """A held-out score, which decides what is saved. When it is no number the weights are broken."""
    if not math.isfinite(score):
        raise RuntimeError('%s: the held-out score is no number, so nothing is saved from here on' % name)
    return score


def rate(peak, step, elapsed, budget, gentle=False):
    """The learning rate: a warm-up of 300 steps, then down along a cosine to a twentieth. It follows the
    clock, because steps per second differ a lot between map sizes. `gentle` halves it, for weights that are
    already good."""
    along = min(1., elapsed / budget)
    return peak * min(1., (step + 1) / 300) * (.05 + .95 * .5 * (1 + math.cos(math.pi * along))) * (.5 if gentle else 1.)


def trained_enough(name, steps):
    """A run with no update makes no model, whatever it started from: when every batch ran out of
    memory, the installed network stays as it is."""
    if not steps:
        raise RuntimeError('The %s did not train a single step: no batch fits the memory of this graphics card' % name)


class Best:
    """The weights with the best held-out score so far, and how many looks in a row found none better."""

    def __init__(self, patience, margin):
        self.patience, self.margin = patience, margin
        self.score, self.step, self.stale, self.weights, self.modes = math.inf, 0, 0, None, None

    def take(self, network, step, score, modes=None):
        self.score, self.step, self.stale, self.modes = score, step, 0, modes
        self.weights = {k: v.detach().clone().cpu() for k, v in network.state_dict().items()}

    def look(self, network, step, score, modes=None):
        """Takes the weights when they are better by the margin. True when nothing was for too long."""
        if score < self.score - self.margin:
            self.take(network, step, score, modes)
        else:
            self.stale += 1
        return self.stale >= self.patience

    def state(self):
        return dict(score=self.score, step=self.step, stale=self.stale, weights=self.weights, modes=self.modes)

    def restore(self, state):
        vars(self).update(state)


class Checkpoint:
    """The state a trainer goes on from after a stop. It is up to a gigabyte, so it is written every
    ten minutes of training at most. When it cannot be written, the training goes on without."""

    EVERY = 0. if os.environ.get('SMS_REHEARSAL') else 600.

    def __init__(self, file):
        self.file, self.at = file, 0.

    def read(self, identity):
        """What an earlier run with this `identity` saved, or None. A damaged file only costs the progress."""
        if not self.file or not os.path.exists(self.file):
            return None
        try:
            saved = torch.load(self.file, map_location='cpu', weights_only=True)
            if saved.get('identity') != identity:
                return None
            self.at = saved['elapsed']
            return saved
        except Exception as error:
            print('The checkpoint cannot be read (%s) and is ignored.' % type(error).__name__, flush=True)

    def write(self, state, now=False):
        """Save `state` when it is time or `now`. Its 'elapsed' is the training time so far."""
        if not self.file or not (now or state['elapsed'] - self.at >= self.EVERY):
            return
        partial = self.file + '.tmp'
        try:
            torch.save(state, partial)
            os.replace(partial, self.file)
            self.at = state['elapsed']
        except Exception as error:
            print('The checkpoint could not be saved (%s: %s). The training goes on.' % (type(error).__name__, error), flush=True)
            try:
                os.remove(partial)
            except OSError:
                pass
