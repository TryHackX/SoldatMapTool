import fs from 'node:fs';
import path from 'node:path';
import type { CarriedRecords } from '../shared/apiTypes';
import { soldatCrc32 } from '../shared/pmsParser';
import { hasRandomEnding } from '../shared/mapNames';
import { auditKey } from './climbCollections';
import type { FirstNames } from './firstNames';
import { readJsonStoreFile } from './jsonStoreFile';
import { writeFileAtomic } from './safeFileWriter';
import type { SoldatMapScanner } from './soldatScanner';
import { asideId, carryRecords, storeFile, type Fingerprint } from './trainingStore';
import type { UserDataStore } from './userDataStore';

/** What else is kept of a map beside its ratings */
export interface MapNotes {
  userData: Pick<UserDataStore, 'get' | 'move'>;
  firstNames: Pick<FirstNames, 'all' | 'add'>;
  /** The key of the map that was deleted last under an id */
  lastDeleted: (id: string) => string | undefined;
}

const fingerprint = (bytes: Uint8Array): Fingerprint => ({ crc32: soldatCrc32(bytes), fileSize: bytes.byteLength });
const onDisk = (file: string | null) => (file && fs.existsSync(file) ? fingerprint(fs.readFileSync(file)) : undefined);

type Source = Parameters<typeof carryRecords>[1];
type Replaced = Parameters<typeof carryRecords>[3];
/** The map that is being written. When the computer stops between the map and its record, the next start finds it here. */
interface Intent {
  file: string;
  source?: Source;
  replaced?: Replaced;
  /** The key of the deleted map that had this name, when a new map takes it */
  left?: string;
  /** The name the source had before a clean archive cut it */
  firstName?: string;
}
const intentFile = (generatorDir: string) => path.join(generatorDir, 'carried-map.json');
const forget = (generatorDir: string) => fs.rmSync(intentFile(generatorDir), { force: true });

/** The map is written: what a deleted map left under its name makes way, and what is known of its source goes with it. */
function follow(scanner: SoldatMapScanner, generatorDir: string, { file, source, left, firstName }: Intent, replaced: Replaced, written: Fingerprint, notes?: MapNotes) {
  const id = scanner.mapIdOf(file), key = auditKey(written);
  try {
    if (!replaced && id !== undefined && left !== key) notes?.userData.move('', id, asideId(id, left));
    if (firstName) notes?.firstNames.add({ [key]: firstName });
  } catch (err) { console.error(`[Soldat Map Studio] ${file} is saved, but its favourite mark, tags or first name could not follow:`, err); }
  return carryRecords(generatorDir, source, { ...written, id }, replaced, left);
}

/** Finishes a write that was cut off before the record of the map could follow. Call it before anything writes a map. */
export function finishCarriedMap(scanner: SoldatMapScanner, generatorDir: string, notes?: MapNotes): CarriedRecords | undefined {
  const intent = readJsonStoreFile(intentFile(generatorDir)) as Intent | null;
  if (!intent) return;
  const written = onDisk(intent.file);
  // Without the new file nothing was written; with other bytes than before it was.
  const carried = written && !(written.crc32 === intent.replaced?.crc32 && written.fileSize === intent.replaced.fileSize)
    ? follow(scanner, generatorDir, intent, intent.replaced, written, notes) : undefined;
  forget(generatorDir);
  return carried;
}

/**
 * Everything that writes a map file from a map of the library calls this right before the write, and the function it
 * returns right after it: ratings, categories, exclusions and first names are bound to the bytes of a file and would stay behind.
 * `backedUp`: the file that was replaced lies in the backups. The map is saved by then, so a failure is told and never thrown.
 */
export function followWrittenMap(scanner: SoldatMapScanner, generatorDir: string, sourceMapId: string | null | undefined, file: string, notes?: MapNotes) {
  let before: Intent | undefined, failure: unknown;
  try {
    const replaced = onDisk(file), id = replaced ? undefined : scanner.mapIdAt(file);
    const source = sourceMapId ? { id: sourceMapId, ...onDisk(scanner.getMapFilePath(sourceMapId)) } : undefined;
    before = {
      file, source,
      replaced: replaced && { ...replaced, id: scanner.mapIdOf(file) },
    };
    if (id !== undefined) before.left = notes?.lastDeleted(id);
    if (source?.crc32 !== undefined && hasRandomEnding(path.basename(file, path.extname(file)))) before.firstName = notes?.firstNames.all().get(auditKey(source as Fingerprint));
  } catch (err) { failure = err; }
  if (before && (notes || fs.existsSync(storeFile(generatorDir)))) try {
    fs.mkdirSync(generatorDir, { recursive: true });
    writeFileAtomic(intentFile(generatorDir), Buffer.from(JSON.stringify(before)));
    // The write and the call of the returned function follow at once, so by then the map is carried or was not written.
    setImmediate(() => { try { forget(generatorDir); } catch { /* The next start finishes it. */ } });
  } catch (err) { console.warn('[Soldat Map Studio] The map being written could not be noted:', err); }
  return (written: Uint8Array, backedUp: boolean): CarriedRecords | undefined => {
    try {
      if (!before) throw failure;
      const { replaced } = before;
      const gone = !backedUp && !scanner.getAllEntries().some(e =>
        e.id !== replaced?.id && e.crc32 === replaced?.crc32 && e.fileSize === replaced.fileSize);
      return follow(scanner, generatorDir, before, replaced && { ...replaced, gone }, fingerprint(written), notes);
    } catch (err) {
      console.error(`[Soldat Map Studio] ${file} is saved, but its rating and category could not follow:`, err);
      return { sameName: false, error: err instanceof Error ? err.message : String(err) };
    }
  };
}
