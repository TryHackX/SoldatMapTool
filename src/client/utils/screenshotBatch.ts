/** Bookkeeping of a screenshot batch that can be stopped and resumed, kept apart from the modal so it can be tested. */

import { plannedPicture, type PictureSettings } from '@shared/screenshots';

type Planned = Parameters<typeof plannedPicture>[0];

/** The maps of a batch whose picture the file format can hold, and about how many bytes all of them take */
export function planBatch<T extends Planned>(maps: readonly T[], settings: PictureSettings): { fitting: T[]; bytes: number } {
  let bytes = 0;
  const fitting = maps.filter((map) => {
    const picture = plannedPicture(map, settings);
    if (picture.fits) bytes += picture.bytes;
    return picture.fits;
  });
  return { fitting, bytes };
}

/** From here on a batch asks before it starts */
const MANY_PICTURES = 200;
const MUCH_SPACE = 2 * 1024 ** 3;
export const needsQuestion = (count: number, bytes: number, freeBytes: number | null): boolean =>
  count > MANY_PICTURES || bytes > MUCH_SPACE || (freeBytes !== null && bytes > freeBytes);

export interface BatchProgress {
  /** Position in the saved batch order of the next map never tried. */
  processed: number;
  /** Maps left alone because their picture already existed. */
  skipped: number;
  /** Maps tried before `processed` that have no picture: Resume tries them again. */
  failedIds: string[];
}

/** Reads the saved progress. Older versions saved only the position, as a bare number. */
export function parseBatchProgress(raw: string | null): BatchProgress {
  const empty: BatchProgress = { processed: 0, skipped: 0, failedIds: [] };
  if (!raw) return empty;
  try {
    const value = JSON.parse(raw) as unknown;
    if (typeof value === 'number') return { ...empty, processed: Math.max(0, value) || 0 };
    if (!value || typeof value !== 'object') return empty;
    const v = value as Partial<BatchProgress>;
    return {
      processed: Math.max(0, Number(v.processed) || 0),
      skipped: Math.max(0, Number(v.skipped) || 0),
      failedIds: Array.isArray(v.failedIds) ? v.failedIds.filter((id): id is string => typeof id === 'string') : [],
    };
  } catch {
    return empty;
  }
}

/** What a resumed batch still has to do: the failed maps again, then everything never tried, in batch order. Maps
 * that worked before count as done once, so the final numbers cover every map of the batch exactly once. */
export function resumeBatch<T extends { id: string }>(ids: readonly string[], progress: BatchProgress, found: readonly T[]) {
  const order = new Map(ids.map((id, i) => [id, i]));
  const retry = new Set(progress.failedIds.filter((id) => (order.get(id) ?? Infinity) < progress.processed));
  const todo = found
    .filter((c) => order.has(c.id) && ((order.get(c.id) ?? -1) >= progress.processed || retry.has(c.id)))
    .sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
  const processed = Math.min(progress.processed, ids.length);
  return { todo, retry, doneBefore: Math.max(0, processed - retry.size), skipped: progress.skipped, order };
}

/** The progress to save after a map: failed maps not retried yet stay listed with the new failures. */
export function batchProgressAfter(cursor: number, skipped: number, retryLeft: Iterable<string>, failedNow: readonly string[]): BatchProgress {
  return { processed: cursor, skipped, failedIds: [...new Set([...retryLeft, ...failedNow])] };
}

function shortHash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(16).padStart(8, '0').slice(0, 6);
}

/** The base name each map is saved under. Two maps of one batch that would land on the same file (same name in two
 * libraries or folders) would overwrite each other: the first in batch order keeps its name, the others get a short
 * mark taken from their id, the same on every Resume. `outputKey` is the folder and file name a base name gives. */
export function distinctOutputNames<T extends { id: string; baseName: string }>(
  entries: readonly T[],
  outputKey: (entry: T, baseName: string) => string
): Map<string, string> {
  const names = new Map<string, string>();
  const taken = new Set<string>();
  for (const entry of entries) {
    let name = entry.baseName;
    if (taken.has(outputKey(entry, name).toLowerCase())) {
      const mark = shortHash(entry.id);
      name = `${entry.baseName}-${mark}`;
      for (let n = 2; taken.has(outputKey(entry, name).toLowerCase()); n++) name = `${entry.baseName}-${mark}-${n}`;
    }
    taken.add(outputKey(entry, name).toLowerCase());
    names.set(entry.id, name);
  }
  return names;
}
