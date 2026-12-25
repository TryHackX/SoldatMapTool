"""Training time that does not count a pause."""
import time


class Clock:
    """The seconds a trainer has really worked.

    Trainers run by the clock, not by steps: their budget, the learning rate and the checkpoint all
    read it. When the owner freezes a training to have a quiet night, or the computer sleeps, the
    wall clock runs on while nothing is learned, and the stage would end hours early. So a gap
    between two readings that no step and no check can take (`longest` seconds) counts as no time
    at all.
    """

    def __init__(self, longest=180.):
        self.seconds, self.longest, self._last = 0., longest, time.monotonic()

    def read(self):
        now = time.monotonic()
        gap, self._last = now - self._last, now
        if gap <= self.longest:
            self.seconds += gap
        return self.seconds

    def restart(self, seconds=None):
        """Go on from `seconds` (those of a checkpoint; by default from zero) as of this moment:
        what happened since the last reading was not training."""
        self.seconds, self._last = float(seconds or 0.), time.monotonic()
