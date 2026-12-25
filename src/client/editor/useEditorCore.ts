import { useCallback, useEffect, useRef, useState } from 'react';
import { groupsAmong } from '@shared/objectGroups';
import { limitsPassedBy } from '@shared/pmsCompiler';
import type { PmsMapData } from '@shared/pmsParser';
import { t } from '../i18n';
import type { RenderLayerVisibility } from '../renderer/types';
import type { EditorToast } from './components/EditorToasts';
import { isSelectionEmpty, lockedGroupsHit, type EditorDocument, type EditorDocumentSnapshot } from './EditorDocument';
import { changedLayers, isLayerShown, LAYER_NAMES, layerOf, layersOfSelection, openPart, showLayer, type EditorLayer } from './layerLocks';
import { DEFAULT_EDITOR_LOCKS, type EditorLayerLocks, type EditorSelection } from './types';

/** What an edit says to "Edit both halves": the place that was edited, that it takes care of both halves itself, or that
 * it is a drag computed from the map it started with */
export type BothHalvesHint = Pick<Parameters<EditorDocument['commit']>[0], 'near' | 'alone' | 'fromStart'>;

/**
 * The open document and what every edit of it has to pass: the layers and their locks, and the limits of the game.
 * All parts of the editor work with it.
 */
export function useEditorCore(layers: RenderLayerVisibility, onChangeLayers: (next: RenderLayerVisibility) => void) {
  const docRef = useRef<EditorDocument | null>(null);
  const [snapshot, setSnapshot] = useState<EditorDocumentSnapshot | null>(null);
  const [locks, setLocks] = useState<EditorLayerLocks>(DEFAULT_EDITOR_LOCKS);

  const [toasts, setToasts] = useState<EditorToast[]>([]);
  const toastIdRef = useRef(0);
  const dismissToast = useCallback((id: number) => setToasts((list) => list.filter((x) => x.id !== id)), []);
  const notify = useCallback(
    (kind: EditorToast['kind'], message: string, action?: EditorToast['action']) => {
      const id = ++toastIdRef.current;
      // A drag can be refused on every frame: what is already the last word is not said twice
      setToasts((list) => (list.at(-1)?.message === message ? list : [...list.slice(-3), { id, kind, message, action }]));
      window.setTimeout(() => dismissToast(id), action ? 15000 : kind === 'error' ? 7000 : 3200);
    },
    [dismissToast]
  );

  /** Asked before an edit is taken: false, and a message, when the game would refuse the map after it. */
  const fitsGame = useCallback((next: PmsMapData) => {
    const doc = docRef.current;
    const over = doc ? limitsPassedBy(doc.getSnapshot().map, next) : [];
    if (!over.length) return true;
    notify('error', t('Nothing was changed, because the game would refuse this map. {limits}', {
      limits: over.map((v) => t('{label}: {value}, at most {limit}.', { label: t(v.label), value: v.value, limit: v.limit })).join(' '),
    }));
    return false;
  }, [notify]);

  /** Asked before an edit is taken: false, and a message, when it would change a locked group. */
  const keepsLockedGroups = useCallback((next: PmsMapData) => {
    const now = docRef.current?.getSnapshot().map, hit = now ? lockedGroupsHit(now, next) : [];
    if (hit.length) notify('info', t('Unlock the group first: {groups}.', { groups: hit.map(({ name }) => name).join(', ') }));
    return !hit.length;
  }, [notify]);

  /** False when one of these layers is locked, and says which. */
  const unlocked = useCallback(
    (wanted: EditorLayer[]): boolean => {
      const locked = wanted.filter((layer) => locks[layer]);
      if (locked.length) notify('info', t('Unlock the layer first: {layers}.', { layers: locked.map((layer) => t(LAYER_NAMES[layer])).join(', ') }));
      return !locked.length;
    },
    [locks, notify]
  );

  /** Before something is put on these layers: a locked one refuses it, a hidden one is switched on. */
  const openLayers = useCallback(
    (wanted: EditorLayer[]): boolean => {
      if (!unlocked(wanted)) return false;
      const next = wanted.reduce(showLayer, layers);
      if (next !== layers) onChangeLayers(next);
      return true;
    },
    [unlocked, layers, onChangeLayers]
  );

  /** Says which locked or hidden layer or group keeps the selection from being changed. */
  const refuseClosed = useCallback(
    (selection: EditorSelection) => {
      const current = docRef.current?.getSnapshot().map;
      const all = current ? layersOfSelection(current, selection) : [];
      const hidden = all.filter((layer) => !isLayerShown(layer, layers));
      if (unlocked(all) && hidden.length) {
        notify('info', t('Show the layer first: {layers}.', { layers: hidden.map((layer) => t(LAYER_NAMES[layer])).join(', ') }));
      }
      const groups = current ? groupsAmong(current, selection) : [];
      const names = (state: 'locked' | 'hidden') => groups.filter((group) => group[state]).map(({ name }) => name).join(', ');
      if (names('locked')) notify('info', t('Unlock the group first: {groups}.', { groups: names('locked') }));
      else if (names('hidden')) notify('info', t('Show the group first: {groups}.', { groups: names('hidden') }));
    },
    [layers, unlocked, notify]
  );

  /** The part of the selection that may be changed; when all of it is locked or hidden, null and a word about the layer. */
  const changeable = useCallback(
    (selection: EditorSelection): EditorSelection | null => {
      const current = docRef.current?.getSnapshot().map;
      if (!current || isSelectionEmpty(selection)) return null;
      const open = openPart(current, selection, layers, locks);
      if (!isSelectionEmpty(open)) return open;
      refuseClosed(selection);
      return null;
    },
    [layers, locks, refuseClosed]
  );

  // Locking or hiding a layer lets go of what is selected on it
  useEffect(() => {
    const doc = docRef.current;
    if (!doc) return;
    const { map: current, selection } = doc.getSnapshot();
    const open = openPart(current, selection, layers, locks);
    if (open !== selection) setSnapshot(doc.setSelection(open));
  }, [layers, locks]);

  /** The new snapshot, or undefined when the map would become too large for the game or a locked group would change. */
  const commitMutation = useCallback(
    (label: string, nextMap: PmsMapData, nextSelection?: EditorSelection, transactionId?: string, halves?: BothHalvesHint) => {
      const doc = docRef.current;
      if (!doc) return undefined;
      let taken = true;
      const before = doc.getSnapshot(), kept = new Set<EditorLayer>();
      const next = doc.commit({
        label, nextMap, nextSelection, transactionId, ...halves, fits: (map) => (taken = keepsLockedGroups(map) && fitsGame(map)),
        // The other half can hold the same picture on another layer
        closed: (list, object) => {
          const layer = layerOf(list, object), locked = !!layer && locks[layer];
          if (locked) kept.add(layer);
          return locked;
        },
      });
      setSnapshot(next);
      // Once for a whole drag
      if (kept.size && next.undoStack.length > before.undoStack.length) notify('info', t('The other half lies on a locked layer and stays as it is: {layers}.', {
        layers: [...kept].map((layer) => t(LAYER_NAMES[layer])).join(', ') }));
      return taken ? next : undefined;
    },
    [fitsGame, keepsLockedGroups, locks, notify]
  );

  /** An edit made in a panel or a window: it must not reach a locked layer. */
  const commitPanelEdit: typeof commitMutation = useCallback(
    (label, nextMap, nextSelection, transactionId, halves) => {
      const doc = docRef.current;
      if (!doc || !unlocked(changedLayers(doc.getSnapshot().map, nextMap))) return undefined;
      return commitMutation(label, nextMap, nextSelection, transactionId, halves);
    },
    [commitMutation, unlocked]
  );

  const updateSelection = useCallback((nextSelection: EditorSelection) => {
    const doc = docRef.current;
    if (!doc) return;
    setSnapshot(doc.setSelection(nextSelection));
  }, []);

  return {
    docRef, snapshot, setSnapshot, layers, onChangeLayers, locks, setLocks, toasts, notify, dismissToast,
    fitsGame, unlocked, openLayers, refuseClosed, changeable, commitMutation, commitPanelEdit, updateSelection,
  };
}

export type EditorCore = ReturnType<typeof useEditorCore>;
