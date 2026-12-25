import fs from 'fs';
import path from 'path';
import { portableSegment, unusableSegment } from './diskPath';

const MARK = '.sms-extracted.json';
interface Origin { archive: string; size: number; mtimeMs: number }

function originOf(archivePath: string): Origin {
  const stat = fs.statSync(archivePath);
  return { archive: path.resolve(archivePath).toLowerCase(), size: stat.size, mtimeMs: Math.round(stat.mtimeMs) };
}

function readOrigin(dir: string): Origin | undefined {
  try {
    const seen = JSON.parse(fs.readFileSync(path.join(dir, MARK), 'utf8')) as Partial<Origin> | null;
    return seen && typeof seen.archive === 'string' && typeof seen.size === 'number' && typeof seen.mtimeMs === 'number'
      ? (seen as Origin)
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The folder an archive is extracted to when the owner did not choose one: the folder this very archive
 * (same path, size and time) was extracted to before, otherwise a new one. Two different archives that
 * are both called Pack.zip must not be poured into one folder: the files of the second replace those of
 * the first, and a map that only the first has would load the scenery of the second.
 */
export function extractionFolder(root: string, archivePath: string): string {
  const name = path.basename(archivePath, path.extname(archivePath)) || 'archive';
  const base = unusableSegment(name) ? portableSegment(name, 'archive') : name;
  const origin = originOf(archivePath);
  for (let n = 1; n < 10_000; n++) {
    const dir = path.join(root, n === 1 ? base : `${base}-${n}`);
    if (!fs.existsSync(dir)) return dir;
    const seen = readOrigin(dir);
    if (seen && seen.archive === origin.archive && seen.size === origin.size && seen.mtimeMs === origin.mtimeMs) return dir;
  }
  throw new Error('Too many folders of extracted archives with this name');
}

/** Remembers which archive a folder was extracted from, for extractionFolder */
export function markExtracted(dir: string, archivePath: string): void {
  try {
    fs.writeFileSync(path.join(dir, MARK), JSON.stringify(originOf(archivePath)));
  } catch {
    /* Without the mark the next extraction of the same archive gets a folder of its own. */
  }
}
