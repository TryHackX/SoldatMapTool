import { useCallback } from 'react';
import { OBJECT_LISTS } from '@shared/objectGroups';
import { t, tp } from '../i18n';
import type { CursorStore } from './cursorStore';
import {
  countSelectedObjects, deleteSelection, duplicateSelection, emptySelection, extractSelectionBundle, insertElementBundle, invertSelection,
  isSelectionEmpty, reorderSelectedPolygons, reorderSelectedProps, selectSimilarObjects, type PropDrawOrderDirection,
} from './EditorDocument';
import { layersOf, selectableFilter } from './layerLocks';
import type { EditorSpatialIndex } from './spatialIndex';
import type { EditorSelection, EditorToolId, SelectionFilterMode } from './types';
import type { EditorCore } from './useEditorCore';

const CLIPBOARD_STORAGE_KEY = 'soldat-map-studio.editor.clipboard.v1';

export function hasCopiedObjects(): boolean {
  try {
    return window.localStorage.getItem(CLIPBOARD_STORAGE_KEY) !== null;
  } catch {
    return false;
  }
}

/** What the keys, the palette and the panels do with the whole selection: delete, copy, paste, order and select more */
export function useSelectionCommands({
  docRef, setSnapshot, layers, locks, notify, changeable, openLayers, commitMutation, updateSelection,
}: EditorCore, { activeTool, selectionFilter, spatialIndex, gridSize, cursor, getViewCenter }: {
  activeTool: EditorToolId;
  selectionFilter: SelectionFilterMode;
  spatialIndex: EditorSpatialIndex | null;
  gridSize: number;
  cursor: CursorStore;
  getViewCenter: () => { x: number; y: number } | null;
}) {
  const handleDeleteSelection = useCallback(() => {
    const doc = docRef.current;
    if (!doc) return;
    const st = doc.getSnapshot();
    const chosen = changeable(st.selection);
    if (!chosen) return;
    commitMutation('Delete selection', deleteSelection(st.map, chosen), emptySelection());
  }, [changeable, commitMutation]);

  const handleDuplicateSelection = useCallback(() => {
    const doc = docRef.current;
    if (!doc) return;
    const st = doc.getSnapshot();
    const chosen = changeable(st.selection);
    const res = chosen && duplicateSelection(st.map, chosen, gridSize || 16, gridSize || 16);
    if (res) commitMutation('Duplicate selection', res.nextMap, res.nextSelection);
  }, [gridSize, changeable, commitMutation]);

  const handleCopySelection = useCallback(() => {
    const doc = docRef.current;
    if (!doc) return false;
    const st = doc.getSnapshot();
    const extracted = extractSelectionBundle(st.map, st.selection);
    if (!extracted) return false;
    const json = JSON.stringify({ kind: 'soldat-map-studio-clipboard-v1', ...extracted });
    try {
      window.localStorage.setItem(CLIPBOARD_STORAGE_KEY, json);
    } catch {
      notify('error', t('Nothing was copied: the browser has no room for this many objects. Copy fewer at once.'));
      return false;
    }
    notify('info', tp(countSelectedObjects(st.selection), 'Copied {count} object', 'Copied {count} objects'));
    return true;
  }, [notify]);

  const handlePasteClipboard = useCallback((at?: { x: number; y: number }) => {
    const doc = docRef.current;
    if (!doc) return false;
    let raw: string | null = null;
    try {
      raw = window.localStorage.getItem(CLIPBOARD_STORAGE_KEY);
    } catch {
      raw = null;
    }
    if (!raw) return false;
    try {
      const parsed = JSON.parse(raw);
      if (parsed?.kind !== 'soldat-map-studio-clipboard-v1' || !parsed.bundle || !parsed.bounds) {
        return false;
      }
      if (!openLayers(layersOf(parsed.bundle))) return true;
      const st = doc.getSnapshot();
      // At the cursor when it is on the map, otherwise in the middle of the view (e.g. pasting from another map)
      const place = at ?? cursor.get() ?? getViewCenter();
      const targetX = place?.x ?? (parsed.bounds.left + parsed.bounds.right) * 0.5 + 24;
      const targetY = place?.y ?? (parsed.bounds.top + parsed.bounds.bottom) * 0.5 + 24;
      const { nextMap, nextSelection } = insertElementBundle(
        st.map,
        parsed.bundle,
        parsed.bounds,
        targetX,
        targetY
      );
      if (commitMutation('Paste elements', nextMap, nextSelection)) {
        notify('info', tp(countSelectedObjects(nextSelection), 'Pasted {count} object', 'Pasted {count} objects'));
      }
      return true;
    } catch {
      return false;
    }
  }, [cursor, notify, openLayers, commitMutation, getViewCenter]);

  const handleSelectAll = useCallback(() => {
    const doc = docRef.current;
    if (!doc || !spatialIndex) return;
    const st = doc.getSnapshot(), inside = ({ group }: { group?: number }) => st.openGroup === null || group === st.openGroup;
    if (activeTool === 'vertex') {
      const vertices: EditorSelection['vertices'] = [], can = selectableFilter(st.map, layers, locks);
      for (let pi = 0; pi < st.map.polygons.length; pi++) {
        if (!can.polygon(pi) || !inside(st.map.polygons[pi])) continue;
        vertices.push(
          { polyIndex: pi, vertexIndex: 0 },
          { polyIndex: pi, vertexIndex: 1 },
          { polyIndex: pi, vertexIndex: 2 }
        );
      }
      updateSelection({ ...emptySelection(), vertices });
      return;
    }
    const sel = spatialIndex.selectInBox(-1e6, -1e6, 1e6, 1e6, layers, locks, false, selectionFilter);
    for (const [kind, list] of OBJECT_LISTS) sel[kind] = sel[kind].filter((i) => inside(st.map[list][i]));
    updateSelection(sel);
  }, [activeTool, layers, locks, selectionFilter, spatialIndex, updateSelection]);

  const handlePropDrawOrder = useCallback(
    (direction: PropDrawOrderDirection) => {
      const doc = docRef.current;
      if (!doc) return;
      const st = doc.getSnapshot();
      const chosen = changeable({ ...emptySelection(), props: st.selection.props });
      if (!chosen) return;
      const { nextMap, nextSelectedProps } = reorderSelectedProps(st.map, chosen.props, direction);
      commitMutation(`Scenery order: ${direction}`, nextMap, { ...st.selection, props: nextSelectedProps });
    },
    [changeable, commitMutation]
  );

  const selectSimilar = useCallback(() => {
    const doc = docRef.current;
    if (!doc) return;
    const st = doc.getSnapshot();
    if (isSelectionEmpty(st.selection)) return;
    const next = selectSimilarObjects(st.map, st.selection, selectableFilter(st.map, layers, locks));
    setSnapshot(doc.setSelection(next));
    notify('info', tp(countSelectedObjects(next), 'Selected {count} similar object', 'Selected {count} similar objects'));
  }, [notify, layers, locks]);

  const invertCurrentSelection = useCallback(() => {
    const doc = docRef.current;
    if (!doc) return;
    const st = doc.getSnapshot();
    setSnapshot(doc.setSelection(invertSelection(st.map, st.selection, selectableFilter(st.map, layers, locks))));
  }, [layers, locks]);

  const handlePolygonDrawOrder = useCallback((direction: PropDrawOrderDirection) => {
    const doc = docRef.current;
    if (!doc) return;
    const st = doc.getSnapshot();
    const chosen = changeable({ ...emptySelection(), polygons: st.selection.polygons });
    if (!chosen) return;
    const { nextMap, nextSelected } = reorderSelectedPolygons(st.map, chosen.polygons, direction);
    commitMutation('Polygon draw order', nextMap, { ...st.selection, polygons: nextSelected, vertices: [] });
  }, [changeable, commitMutation]);

  return {
    handleDeleteSelection, handleDuplicateSelection, handleCopySelection, handlePasteClipboard, handleSelectAll,
    handlePropDrawOrder, handlePolygonDrawOrder, selectSimilar, invertCurrentSelection,
  };
}
