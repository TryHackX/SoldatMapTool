import type {
  DeletedMap, DeletedMapReview, DeletedMapsReview, FirstNamesResult, IndexMetaResponse, LibraryMoveResult, LibraryRestoreResult, LibrarySwap, LibrarySwapResult, LibraryUndo, MapIndexEntry, OwnedMap, RandomName,
} from '@shared/apiTypes';
import type { CopyDecision } from '@shared/nearCopyTypes';
import { locale } from '../i18n';
import { jobRequest, postJob } from './jobRequest';

// Renaming and deleting map files (Settings → Map management). The server refuses both while it is off.
export async function fetchMapManagement(): Promise<boolean> {
  return (await jobRequest<{ enabled: boolean }>('/api/library/manage')).enabled;
}

export async function saveMapManagement(enabled: boolean): Promise<boolean> {
  return (await jobRequest<{ enabled: boolean }>('/api/library/manage', {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled }),
  })).enabled;
}

export function renameMap(mapId: string, name: string) {
  return postJob<{ mapId: string; to: string; meta: IndexMetaResponse }>(
    '/api/library/rename', { mapId, name });
}

/** The pack selection without maps that left the library (the same object when none of them was selected) */
export function withoutRemovedMaps(selection: Set<string>, removed: Iterable<string>): Set<string> {
  let next: Set<string> | undefined;
  for (const id of removed) {
    if (!selection.has(id)) continue;
    next ??= new Set(selection);
    next.delete(id);
  }
  return next ?? selection;
}

/** Stands for the content of a map file, as auditKey does on the server */
export const fileKey = ({ crc32, fileSize }: Pick<MapIndexEntry, 'crc32' | 'fileSize'>) => (crc32 >>> 0).toString(16) + '/' + fileSize;

/** `kept`: the copy that stays for a deleted map. It takes over the stars and the category it has none of its own for, and
 * with `names` it gets another name in the same step. `files`: maps with their keys; when one is another file by now, nothing is deleted. */
export function deleteMaps(mapIds: string[], kept: Array<[deleted: string, stays: string]> = [], names: Array<[stays: string, name: string]> = [], files: Array<[id: string, key: string]> = []) {
  return postJob<LibraryMoveResult & { meta: IndexMetaResponse }>('/api/library/delete', { mapIds, kept, names, files });
}

/** Notes what the owner decided about two copies, or takes it back. `keys` stand for the content of the two maps. */
export function decideCopies(kind: CopyDecision, keys: [string, string], made: boolean) {
  return postJob<{ ok: true }>('/api/library/near-copies/decide', { kind, keys, made });
}

/** Deleted maps that can be put back, the newest first */
export async function fetchDeletedMaps(): Promise<DeletedMap[]> {
  return (await jobRequest<{ maps: DeletedMap[] }>('/api/library/removed')).maps;
}

/** The deleted maps worth another look. The first search takes a while and says how far it is. */
export async function fetchDeletedReview(onProgress: (done: number, total: number) => void, signal: AbortSignal): Promise<DeletedMapReview[]> {
  for (;;) {
    const answer = await jobRequest<DeletedMapsReview>('/api/library/removed/review', { signal });
    if (answer.maps) return answer.maps;
    onProgress(answer.done, answer.total);
  }
}

/** Deleted maps come back, and their copies in the library go to the backups */
export function swapMaps(maps: LibrarySwap[]) {
  return postJob<LibrarySwapResult>('/api/library/removed/swap', { maps });
}

/** Maps with a random ending whose first name is known */
export async function fetchRandomNames(): Promise<RandomName[]> {
  return (await jobRequest<{ maps: RandomName[] }>('/api/library/first-names')).maps;
}

/** These maps get their first names back. One that cannot have it keeps its own, and the answer says why. */
export function giveFirstNames(maps: Array<Pick<RandomName, 'id' | 'key'>>) {
  return postJob<FirstNamesResult>('/api/library/first-names', { maps: maps.map(({ id, key }) => [id, key]) });
}

/** The day and time of a deletion, which the server gives as in the name of the backup folder */
export function deletedAt(deleted: string): string {
  const [year, month, day, hour, minute] = deleted.split(/[-_]/).map(Number);
  return new Date(year, month - 1, day, hour, minute).toLocaleString(locale, { dateStyle: 'short', timeStyle: 'short' });
}

/** `files`: deleted maps by their path in the backups. `both`: the keys of the one map and of its copy, both of which are to stay. */
export function restoreMaps(files: string[], both?: [string, string]) {
  return postJob<LibraryRestoreResult>('/api/library/restore', { files, both });
}

export function undoRemoval(undo: LibraryUndo) {
  return postJob<LibraryRestoreResult>('/api/library/undo', undo);
}

/** Stars, category and exclusion of those of these maps that have any */
export async function fetchRecords(ids: string[]): Promise<OwnedMap[]> {
  return (await postJob<{ records: OwnedMap[] }>('/api/library/records', { ids })).records;
}

/** Stars and categories of deleted maps go to their copies in the library */
export async function handOverRatings(pairs: Array<{ from: string; to: string }>): Promise<OwnedMap[]> {
  return (await postJob<{ taken: OwnedMap[] }>('/api/library/near-copies/hand-over', { pairs })).taken;
}
