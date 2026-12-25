import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';

/** Imported by every program that ends itself. `process.exit` waits for the helper threads of V8, and one that translates code may
 * be waiting for this thread to clean the memory up: neither goes on, and the program stays for ever with its work done (seen with
 * Node 26 on Linux). Cleaned up right before the end, no thread has anything to wait for. */
process.once('exit', () => {
  try {
    setFlagsFromString('--expose-gc');
    (runInNewContext('gc') as () => void)();
  } catch { /* It ends as it would without this */ }
});
