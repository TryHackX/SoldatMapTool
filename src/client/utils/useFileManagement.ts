import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  FirstNamesResult, IndexMetaResponse, LibraryMoveResult, LibraryRestoreResult, LibrarySwapResult, LibraryUndo, MapCompactEntry, MapIndexEntry, MapManagement, RenamedMap,
} from '@shared/apiTypes';
import type { MapManageAction } from '../components/MapManageDialogs';
import { undoneText } from '../components/UndoBar';
import { locale, t, tp } from '../i18n';
import { renamedText, takenText } from './carriedRecords';
import { queryMatchingMapIds } from './mapCache';
import { deleteMaps, fetchMapManagement, fileKey, renameMap, saveMapManagement } from './mapManagement';
import type { MapPages } from './mapPages';
import type { AddedMaps } from './newMaps';
import type { useMapSelection } from './useMapSelection';
import { useUndoSteps } from './useUndoSteps';

/** Settings → Map management: renaming, deleting and putting back map files. Off unless turned on. The ticked and the open
 * map follow, and what was last done stands in the bar at the bottom edge. */
export function useFileManagement({ pages, selection, activeMapId, setActiveMapId, selectMapById, applyMetaUpdate, rating }: {
  pages: MapPages;
  selection: ReturnType<typeof useMapSelection>;
  activeMapId: string | null;
  setActiveMapId: (next: string | null | ((id: string | null) => string | null)) => void;
  selectMapById: (id: string) => void;
  applyMetaUpdate: (meta: IndexMetaResponse) => void;
  /** The ratings window is open. The library behind it is read again when it closes. */
  rating: boolean;
}) {
  const { drop } = selection;
  const [{ enabled, atOnce }, setManagement] = useState<MapManagement>({ enabled: false, atOnce: false });
  /** The one map that is being renamed or deleted */
  const [action, setAction] = useState<MapManageAction | null>(null);
  const readEnabled = useCallback(() => { fetchMapManagement().then(setManagement).catch(() => { /* Stays as it was */ }); }, []);
  useEffect(readEnabled, [readEnabled]);
  const change = useCallback(async (next: Partial<MapManagement>) => setManagement(await saveMapManagement(next)), []);

  const rename = useCallback(async (map: MapIndexEntry, name: string) => {
    const res = await renameMap(map.id, name);
    const nextId = res.mapId;
    if (nextId && nextId !== map.id) selection.rename(map.id, nextId);
    setAction(null);
    if (nextId) setActiveMapId(nextId);
    applyMetaUpdate(res.meta);
  }, [applyMetaUpdate, selection.rename]);

  // What was deleted or put back, in the bar at the bottom edge with "Undo"
  const steps = useUndoSteps(onUndone), { note, inTurn } = steps;
  const [undone, setUndone] = useState(0);
  const noteRemoval = useCallback((ids: string[], result: LibraryMoveResult) => {
    const { moved, undo } = result;
    if (undo) note({ undo, text: [ids.length === 1 ? t('Deleted {name}', { name: ids[0].split(/[/:]/).at(-1)! })
      : tp(moved, 'Deleted {n} map', 'Deleted {n} maps', { n: moved.toLocaleString(locale) }), renamedText(result)].filter(Boolean).join(' · ') });
  }, [note]);
  /** Maps that got another name stay ticked and open; `gone` are ids of maps that left */
  const followNames = useCallback((renamed: RenamedMap[] = [], gone: string[] = []) => {
    drop(gone);
    for (const { from, id } of renamed) selection.rename(from, id);
    setActiveMapId((id) => renamed.find(({ from }) => from === id)?.id ?? (id && gone.includes(id) ? null : id));
  }, [drop, selection.rename]);

  /** Maps that were deleted without a question or in the ratings window: the list has them until it is read again */
  const gone = useRef(new Set<string>());
  /** The map to go on with after this one is deleted: the next one of the list or, at its end, the previous one, as in a file manager */
  const after = (id: string): string | null => {
    const place = pages.placeOf(id);
    for (const way of place < 0 ? [] : [1, -1]) {
      for (let at = place + way, map = pages.at(at); map; map = pages.at(at += way)) if (map.id !== id && !gone.current.has(map.id)) return map.id;
    }
    return null;
  };

  const remove = async (map: MapIndexEntry) => {
    const next = after(map.id);
    const res = await deleteMaps([map.id], [], [], [[map.id, fileKey(map)]]);
    if (res.moved === 0) {
      applyMetaUpdate(res.meta);
      throw new Error(res.failed.map((f) => `${f.name}: ${f.error}`).join('\n') || `HTTP 500`);
    }
    drop([map.id]);
    setAction(null);
    setActiveMapId(next);
    applyMetaUpdate(res.meta);
    noteRemoval([map.id], res);
  };

  /** Deletions that wait or run, and the library after the last one, which the page shows when none is left */
  const running = useRef(0), latest = useRef<IndexMetaResponse>(undefined);
  /** The map to open when the open one was deleted in the ratings window and that is closed */
  const nextOpen = useRef<string | null>(null);
  const showLatest = () => {
    if (latest.current) {
      const next = nextOpen.current;
      setActiveMapId((id) => id ?? next);
      applyMetaUpdate(latest.current);
    }
    latest.current = undefined;
    nextOpen.current = null;
  };
  // With another number of maps the list has been read again: a map of that name in it is there
  useEffect(() => { if (!running.current) gone.current.clear(); }, [pages.total]);
  /** The map goes to the bin without a question, and the next one is open at once. What he deletes meanwhile waits for its turn. */
  const removeAtOnce = (map: Pick<MapCompactEntry, 'id' | 'baseName' | 'crc32' | 'fileSize'>) => {
    if (gone.current.has(map.id)) return;
    const next = after(map.id);
    gone.current.add(map.id);
    if (activeMapId === map.id) setActiveMapId(next);
    running.current++;
    void inTurn(async () => {
      try {
        const res = await deleteMaps([map.id], [], [], [[map.id, fileKey(map)]]);
        latest.current = res.meta;
        if (!res.moved) throw new Error(res.failed.map(({ error }) => error).join('\n'));
        drop([map.id]);
        noteRemoval([map.id], res);
      } catch (err) {
        gone.current.delete(map.id);
        note({ text: t('{name} was not deleted: {reason}', { name: map.baseName, reason: err instanceof Error ? err.message : String(err) }) });
      }
      if (!--running.current) showLatest();
    });
  };

  /** The ticked maps whose files are to go, after the window has listed them */
  const [bulk, setBulk] = useState<string[] | null>(null);
  const removeMany = useCallback(async (maps: MapCompactEntry[], selected: string[]) => {
    const res = await deleteMaps(maps.map((m) => m.id), [], [], maps.map((m) => [m.id, fileKey(m)]));
    // The server scans again before it answers: the selected maps still listed are the ones that stayed
    const kept = new Set(res.failed.length ? await queryMatchingMapIds({ statusFilter: 'in_pack', packMapIds: selected }) : []);
    const gone = new Set(selected.filter((id) => !kept.has(id)));
    drop(gone);
    if (activeMapId && gone.has(activeMapId)) setActiveMapId(null);
    applyMetaUpdate(res.meta);
    noteRemoval(maps.map((m) => m.id), res);
    if (!res.failed.length) setBulk(null);
    return res;
  }, [activeMapId, applyMetaUpdate, drop, noteRemoval]);

  // Clean-up tools (near copies, duplicates) move maps away from their own windows: the pack selection must lose
  // them too, or its count and batch scope keep maps the library no longer has. After a partial failure the library
  // is asked which of them are still there before any is dropped.
  const onRemoved = useCallback(async (attempted: string[], partial: boolean, result?: LibraryMoveResult) => {
    if (result) noteRemoval(attempted, result);
    const kept = new Set(partial ? await queryMatchingMapIds({ statusFilter: 'in_pack', packMapIds: attempted }) : []);
    followNames(result?.renamed, attempted.filter((id) => !kept.has(id)));
  }, [followNames, noteRemoval]);

  const onRenamed = useCallback((result: FirstNamesResult) => {
    applyMetaUpdate(result.meta);
    followNames(result.renamed);
    if (result.undo) note({ undo: result.undo, text: renamedText(result) });
  }, [applyMetaUpdate, followNames, note]);

  const onRestored = useCallback((result: LibraryRestoreResult) => {
    applyMetaUpdate(result.meta);
    note({ text: undoneText(result), undo: result.undo });
  }, [applyMetaUpdate, note]);

  const onAdded = useCallback(({ added, undo, meta }: AddedMaps) => {
    applyMetaUpdate(meta);
    if (undo) note({ undo, text: added.length === 1 ? t('Added {name}', { name: added[0].name }) : tp(added.length, 'Added {n} map', 'Added {n} maps', { n: added.length.toLocaleString(locale) }) });
  }, [applyMetaUpdate, note]);

  const onSwapped = useCallback((result: LibrarySwapResult) => {
    applyMetaUpdate(result.meta);
    const { restored, undo } = result;
    if (undo) note({ undo, text: [restored.length === 1 ? t('{name} is back, and its copy went to the backups', { name: restored[0].name })
      : tp(restored.length, '{n} map is back, and its copy went to the backups', '{n} maps are back, and their copies went to the backups', { n: restored.length.toLocaleString(locale) }),
      takenText(result, restored.length === 1 ? restored[0].name : undefined), renamedText(result)].filter(Boolean).join(' · ') });
    // The map that came back can have the name of its copy, which then stays ticked and open
    if (restored.length) void onRemoved(restored.map(({ copy }) => copy), true);
  }, [applyMetaUpdate, onRemoved, note]);

  /** The junk key of the ratings window */
  const onJunk = (map: Pick<MapIndexEntry, 'id' | 'baseName'>, result: LibraryMoveResult & { meta: IndexMetaResponse; revision: number }) => {
    latest.current = result.meta;
    gone.current.add(map.id);
    if ((activeMapId ?? nextOpen.current) === map.id) nextOpen.current = after(map.id);
    followNames([], [map.id]);
    note({ text: t('{name} excluded and deleted', { name: map.baseName }), undo: result.undo, revision: result.revision });
  };

  function onUndone(result: LibraryRestoreResult, undo: LibraryUndo) {
    for (const { id } of result.restored) gone.current.delete(id);
    latest.current = undo.folder || undo.back || undo.renamed || undo.added ? result.meta : undefined;
    if (!rating) showLatest();
    // What had come back is gone again, and its name may belong to the copy as before
    if (undo.back) void onRemoved([...result.left ?? [], ...(result.renamed ?? []).map(({ from }) => from)], true);
    else followNames(result.renamed, result.left);
    if (result.failed.length) return;
    if (result.restored.length === 1 && !rating) selectMapById(result.restored[0].id);
    setUndone((n) => n + 1);
  }

  return {
    enabled, atOnce, readEnabled, change, action, setAction, bulk, setBulk, rename, remove, removeAtOnce, removeMany,
    steps, undone, onRemoved, onRenamed, onRestored, onAdded, onSwapped, onJunk, showLatest,
  };
}
