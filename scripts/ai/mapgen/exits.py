"""How a trainer ends when it crashes.

After a failed CUDA call (the card ran out of memory, the driver was reset) the normal way out of a
Python process can hang for good: what PyTorch and the graphics driver unload at exit waits for a
card that no longer answers. On Windows such a process spins in one thread, keeps all its memory on
the card, cannot be stopped from outside, and the driver of the training waits for it for hours.
So a crashed trainer prints why and ends at once, without unloading anything. The driver then
starts it again, and it goes on from its checkpoint. Only where another start would end the same way
(too few maps, files that do not belong together) does the trainer raise SystemExit with the reason.
"""
import os
import signal
import sys
import traceback


REFUSED = 5  # The exit status of a trainer that gave such a reason (pipeline.ts knows it).


def leave(code=1):
    """End the process at once, without asking any library to clean up."""
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.flush()
        except (OSError, ValueError):
            pass  # The driver that read it is gone.
    if os.name == 'nt':
        # TerminateProcess. The exit status is the number of the signal, which is not zero.
        os.kill(os.getpid(), signal.SIGTERM)
    os._exit(code)


def broken_card(error):
    """Whether an exception says that a CUDA call failed. The context of the card cannot be used
    after that. Running out of the memory PyTorch manages itself is not such a failure: the
    process can free some and go on."""
    import torch
    return not isinstance(error, torch.OutOfMemoryError) and 'CUDA' in '%s %s' % (type(error).__name__, error)


def run(main):
    """Run a trainer's main(). SystemExit with a reason leaves the usual way."""
    try:
        main()
    except SystemExit as reason:
        if not isinstance(reason.code, str):
            raise
        print(reason.code, file=sys.stderr)
        sys.exit(REFUSED)
    except Exception:
        try:
            traceback.print_exc()
        finally:
            leave(1)
