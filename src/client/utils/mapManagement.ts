import type {
  DeletedMap, DeletedMapReview, DeletedMapsReview, FirstNamesResult, FoundMap, IndexMetaResponse, LibraryMoveResult, LibraryRestoreResult, LibrarySwap, LibrarySwapResult, LibraryUndo, MapIndexEntry, MapManagement, OwnedMap,
  PurgeResult, RandomName,
} from '@shared/apiTypes';
import type { CopyDecision } from '@shared/nearCopyTypes';
import { locale } from '../i18n';
import { jobRequest, postJob } from './jobRequest';

// Renaming and deleting map files (Settings → Map management). The server refuses both while it is off.
export function fetchMapManagement(): Promise<MapManagement> {
  return jobRequest('/api/library/manage');
}

export function saveMapManagement(next: Partial<MapManagement>): Promise<MapManagement> {
  return jobRequest('/api/library/manage', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(next) });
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

/** The junk key: the map is excluded from training and goes to the bin in one step. `revision` is that of the ratings on the screen. */
export function deleteJunk(map: Pick<MapIndexEntry, 'id' | 'crc32' | 'fileSize'>, revision: number, signal?: AbortSignal) {
  return postJob<LibraryMoveResult & { meta: IndexMetaResponse; revision: number }>('/api/library/delete', { mapIds: [map.id], files: [[map.id, fileKey(map)]], junk: { revision } }, signal);
}

/** Notes what the owner decided about pairs of copies, or takes it back. The keys stand for the content of the maps. */
export function decideCopies(kind: CopyDecision, pairs: Array<[string, string]>, made: boolean) {
  return postJob<{ ok: true }>('/api/library/near-copies/decide', { kind, pairs, made });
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

/** When a map was deleted: the server says it as in the name of the backup folder */
export function deletionTime(deleted: string): Date {
  const [year, month, day, hour, minute] = deleted.split(/[-_]/).map(Number);
  return new Date(year, month - 1, day, hour, minute);
}
export function deletedAt(deleted: string): string {
  return deletionTime(deleted).toLocaleString(locale, { dateStyle: 'short', timeStyle: 'short' });
}

/** `files`: deleted maps by their path in the backups. `both`: the keys of the one map and of its copy, both of which are to stay. */
export function restoreMaps(files: string[], both?: [string, string]) {
  return postJob<LibraryRestoreResult>('/api/library/restore', { files, both });
}

/** The files of deleted maps go for good */
export function purgeMaps(files: string[]) {
  return postJob<PurgeResult>('/api/library/removed/purge', { files });
}

/** Maps he had renamed outside the program that have their ratings again, until he has read of it */
export async function fetchFoundMaps(): Promise<FoundMap[]> {
  return (await jobRequest<{ maps: FoundMap[] }>('/api/library/found-again')).maps;
}
export function forgetFoundMaps() {
  return postJob<{ ok: true }>('/api/library/found-again', {});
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
