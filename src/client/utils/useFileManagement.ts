import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  FirstNamesResult, IndexMetaResponse, LibraryMoveResult, LibraryRestoreResult, LibrarySwapResult, LibraryUndo, MapCompactEntry, MapIndexEntry, RenamedMap,
} from '@shared/apiTypes';
import type { MapManageAction } from '../components/MapManageDialogs';
import { undoneText, type LibraryNote } from '../components/UndoBar';
import { locale, t, tp } from '../i18n';
import { renamedText, takenText } from './carriedRecords';
import { queryMatchingMapIds } from './mapCache';
import { deleteMaps, fetchMapManagement, fileKey, renameMap, saveMapManagement } from './mapManagement';
import type { MapPages } from './mapPages';
import type { useMapSelection } from './useMapSelection';

/** Settings → Map management: renaming, deleting and putting back map files. Off unless turned on. The ticked and the open
 * map follow, and what was last done stands in the bar at the bottom edge. */
export function useFileManagement({ pages, selection, activeMapId, setActiveMapId, selectMapById, applyMetaUpdate }: {
  pages: MapPages;
  selection: ReturnType<typeof useMapSelection>;
  activeMapId: string | null;
  setActiveMapId: (next: string | null | ((id: string | null) => string | null)) => void;
  selectMapById: (id: string) => void;
  applyMetaUpdate: (meta: IndexMetaResponse) => void;
}) {
  const { drop } = selection;
  const [enabled, setEnabled] = useState(false);
  /** The one map that is being renamed or deleted */
  const [action, setAction] = useState<MapManageAction | null>(null);
  const readEnabled = useCallback(() => { fetchMapManagement().then(setEnabled).catch(() => { /* Stays as it was */ }); }, []);
  useEffect(readEnabled, [readEnabled]);
  const changeEnabled = useCallback(async (on: boolean) => setEnabled(await saveMapManagement(on)), []);

  const rename = useCallback(async (map: MapIndexEntry, name: string) => {
    const res = await renameMap(map.id, name);
    const nextId = res.mapId;
    if (nextId && nextId !== map.id) selection.rename(map.id, nextId);
    setAction(null);
    if (nextId) setActiveMapId(nextId);
    applyMetaUpdate(res.meta);
  }, [applyMetaUpdate, selection.rename]);

  // What was last deleted or put back, in the bar at the bottom edge with "Undo"
  const [note, setNote] = useState<LibraryNote | null>(null);
  const [undone, setUndone] = useState(0);
  const undoLast = useRef<(() => void) | undefined>(undefined);
  const noteRemoval = useCallback((ids: string[], result: LibraryMoveResult) => {
    const { moved, undo } = result;
    if (undo) setNote({ undo, text: [ids.length === 1 ? t('Deleted {name}', { name: ids[0].split(/[/:]/).at(-1)! })
      : tp(moved, 'Deleted {n} map', 'Deleted {n} maps', { n: moved.toLocaleString(locale) }), renamedText(result)].filter(Boolean).join(' · ') });
  }, []);
  /** Maps that got another name stay ticked and open; `gone` are ids of maps that left */
  const followNames = useCallback((renamed: RenamedMap[] = [], gone: string[] = []) => {
    drop(gone);
    for (const { from, id } of renamed) selection.rename(from, id);
    setActiveMapId((id) => renamed.find(({ from }) => from === id)?.id ?? (id && gone.includes(id) ? null : id));
  }, [drop, selection.rename]);
  const closeNote = useCallback(() => setNote(null), []);

  const remove = useCallback(async (map: MapIndexEntry) => {
    // Continue with the next map of the list (or the previous one at its end), like a file manager
    const neighbour = activeMapId === map.id && pages.activeIndex >= 0
      ? pages.at(pages.activeIndex + 1) ?? pages.at(pages.activeIndex - 1)
      : undefined;
    const res = await deleteMaps([map.id], [], [], [[map.id, fileKey(map)]]);
    if (res.moved === 0) {
      applyMetaUpdate(res.meta);
      throw new Error(res.failed.map((f) => `${f.name}: ${f.error}`).join('\n') || `HTTP 500`);
    }
    drop([map.id]);
    setAction(null);
    setActiveMapId(neighbour && neighbour.id !== map.id ? neighbour.id : null);
    applyMetaUpdate(res.meta);
    noteRemoval([map.id], res);
  }, [pages, activeMapId, applyMetaUpdate, drop, noteRemoval]);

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
    if (result.undo) setNote({ undo: result.undo, text: renamedText(result) });
  }, [applyMetaUpdate, followNames]);

  const onRestored = useCallback((result: LibraryRestoreResult) => {
    applyMetaUpdate(result.meta);
    setNote({ text: undoneText(result), undo: result.undo });
  }, [applyMetaUpdate]);

  const onSwapped = useCallback((result: LibrarySwapResult) => {
    applyMetaUpdate(result.meta);
    const { restored, undo } = result;
    if (undo) setNote({ undo, text: [restored.length === 1 ? t('{name} is back, and its copy went to the backups', { name: restored[0].name })
      : tp(restored.length, '{n} map is back, and its copy went to the backups', '{n} maps are back, and their copies went to the backups', { n: restored.length.toLocaleString(locale) }),
      takenText(result, restored.length === 1 ? restored[0].name : undefined), renamedText(result)].filter(Boolean).join(' · ') });
    // The map that came back can have the name of its copy, which then stays ticked and open
    if (restored.length) void onRemoved(restored.map(({ copy }) => copy), true);
  }, [applyMetaUpdate, onRemoved]);

  const onUndone = useCallback((result: LibraryRestoreResult, undo: LibraryUndo) => {
    if (undo.folder || undo.back || undo.renamed) applyMetaUpdate(result.meta);
    // What had come back is gone again, and its name may belong to the copy as before
    if (undo.back) void onRemoved([...result.left ?? [], ...(result.renamed ?? []).map(({ from }) => from)], true);
    else followNames(result.renamed);
    // Until every map is back the bar stays, says what is wrong and can be tried again
    if (result.failed.length) return;
    if (result.restored.length === 1) selectMapById(result.restored[0].id);
    setUndone((n) => n + 1);
    setNote({ text: undoneText(result, undo) });
  }, [applyMetaUpdate, followNames, onRemoved, selectMapById]);

  return {
    enabled, readEnabled, changeEnabled, action, setAction, bulk, setBulk, rename, remove, removeMany,
    note, setNote, closeNote, undoLast, undone, onRemoved, onRenamed, onRestored, onSwapped, onUndone,
  };
}
