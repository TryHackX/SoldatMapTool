import type { CopyDecision } from '../shared/nearCopyTypes';
import { readJsonStoreFile } from './jsonStoreFile';
import { writeFileAtomic } from './safeFileWriter';

const FILE_KEY = /^[0-9a-f]{1,8}\/\d{1,12}$/;
const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

/**
 * What the owner decided about two copies, in `data/copy-decisions.json`: `both` stay, the copy does not get the `stars` of
 * the deleted one, the `deleted` one stays deleted, or the copy of an excluded map stays in the training (`trains`). A map is known by its content (auditKey), so a decision holds under
 * every name, also for a deleted map, and no longer once one of the two files changes.
 */
export class CopyDecisions {
  constructor(private readonly file: string) {}

  /** The pairs with this decision, as a question about two maps */
  public made(kind: CopyDecision): (a: string, b: string) => boolean {
    const pairs = new Set(this.read()[kind]);
    return (a, b) => pairs.has(pairKey(a, b));
  }

  /** Notes the same decision about each of these pairs or takes it back. False when one of them is no pair of maps. */
  public decide(kind: CopyDecision, decided: ReadonlyArray<readonly [string, string]>, made: boolean): boolean {
    if (!decided.length || !decided.every((pair) => pair.length === 2 && pair.every((key) => FILE_KEY.test(key)))) return false;
    const all = this.read(), pairs = new Set(all[kind]);
    for (const [a, b] of decided) {
      if (made) pairs.add(pairKey(a, b));
      else pairs.delete(pairKey(a, b));
    }
    writeFileAtomic(this.file, Buffer.from(JSON.stringify({ version: 1, ...all, [kind]: [...pairs] })));
    return true;
  }

  private read(): Record<CopyDecision, string[]> {
    const stored = readJsonStoreFile(this.file) as Partial<Record<CopyDecision, unknown>> | null;
    const list = (value: unknown) => (Array.isArray(value) ? value.filter((pair) => typeof pair === 'string') : []);
    return { both: list(stored?.both), stars: list(stored?.stars), deleted: list(stored?.deleted), trains: list(stored?.trains) };
  }
}
