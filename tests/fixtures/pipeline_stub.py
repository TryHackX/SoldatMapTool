"""A stand-in trainer for tests/trainingPipeline.test.ts. No torch, no data."""
import sys
import time

mode = sys.argv[1]
print('plain line', flush=True)
print('@progress 1 4 warming up', flush=True)
if mode == 'fail':
    sys.exit(3)
if mode == 'raise':
    # A trainer that goes on after one exception and ends with another, whose message has a second line.
    import traceback
    try:
        raise KeyError('first')
    except KeyError:
        traceback.print_exc()
    print('UserWarning: something else', file=sys.stderr)
    raise eval(sys.argv[2])
if mode == 'say':
    print('UserWarning: something else', file=sys.stderr)
    print(sys.argv[2], file=sys.stderr)
    sys.exit(int(sys.argv[3]))
if mode == 'wait':
    # Long enough for the test to cancel, short enough not to linger after a crash.
    time.sleep(20)
print('@progress 4 4', flush=True)
with open(sys.argv[2], 'w', encoding='utf-8') as out:
    out.write('done')
