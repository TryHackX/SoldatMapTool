import { spawn } from 'node:child_process';
import fs from 'node:fs';
import type { PythonState } from '../shared/apiTypes';
import { PYTHON } from './platform';
import { writeFileAtomic } from './safeFileWriter';

const PROBE = `import json, sys
found = {'python': sys.version.split()[0]}
try:
    import numpy, torch
    found['torch'] = torch.__version__
    if torch.cuda.is_available():
        card = torch.cuda.get_device_properties(0)
        found['card'] = {'name': card.name, 'bytes': card.total_memory}
except Exception as error:
    print(error, file=sys.stderr)
print(json.dumps(found))
`;
/** The first start of PyTorch after a restart of the computer reads some gigabytes. */
const LONGEST_MS = 90_000;
/** So long an answer without Python counts before a training that is due asks again. */
const ASK_AGAIN_MS = 30 * 60_000;

/** Asks Python once what it has. Without Python, Windows starts a program that only points to its shop. */
export function askPython(command = PYTHON): Promise<PythonState> {
  return new Promise((resolve) => {
    const done = (answer: Omit<PythonState, 'at'>) => resolve({ ...answer, at: Date.now() });
    const child = spawn(command, ['-B', '-c', PROBE], { windowsHide: true, timeout: LONGEST_MS, stdio: ['ignore', 'pipe', 'ignore'] });
    let text = '';
    child.stdout.on('data', (part) => { text += part; });
    child.on('error', () => done({ state: 'no-python' }));
    child.on('close', (_code, signal) => {
      try {
        const { python, torch, card } = JSON.parse(text.trim().split('\n').at(-1)!);
        done({ state: torch ? 'ready' : 'no-torch', python, torch, card });
      } catch { done({ state: signal ? 'unknown' : 'no-python' }); }
    });
  });
}

/** What Python on this computer can do, for the page with the troubles, the New map window and the trainings that start by
 * themselves. A good answer is kept in a file, because asking takes seconds; any other is asked for anew after a start. */
export class PythonCheck {
  known: PythonState | undefined;
  private asking: Promise<PythonState> | undefined;

  constructor(private readonly file: string, private readonly ask: () => Promise<PythonState> = askPython) {
    try {
      const kept = JSON.parse(fs.readFileSync(file, 'utf8')) as PythonState;
      if (kept.state === 'ready' && typeof kept.torch === 'string') this.known = kept;
    } catch { /* Not asked yet. */ }
  }

  get missing(): boolean { return this.known?.state === 'no-python' || this.known?.state === 'no-torch'; }

  check(again = false): Promise<PythonState> {
    if (this.known && !again) return Promise.resolve(this.known);
    return this.asking ??= this.ask().then((answer) => {
      this.known = answer;
      try {
        if (answer.state === 'ready') writeFileAtomic(this.file, Buffer.from(JSON.stringify(answer)), false);
        else fs.rmSync(this.file, { force: true });
      } catch { /* Then it is asked for again after the next start. */ }
      return answer;
    }).finally(() => { this.asking = undefined; });
  }

  /** Whether a training may start by itself. The first time it only asks, and the next look has the answer. */
  allowsTraining(): boolean {
    if (!this.known || this.missing && Date.now() - this.known.at > ASK_AGAIN_MS) void this.check(true);
    return !!this.known && !this.missing;
  }
}
