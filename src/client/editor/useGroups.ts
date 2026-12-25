import { useCallback, useEffect, useMemo } from 'react';
import {
  changeGroup, freeGroupName, GROUP_NAME_LENGTH, groupById, groupFormedBy, groupsAmong, joinToGroup, leaveGroups, OBJECT_LISTS, objectsOfGroup, wholeGroupsAmong, withWholeGroups,
} from '@shared/objectGroups';
import { t, tp } from '../i18n';
import { countSelectedObjects, emptySelection, isEditableProject } from './EditorDocument';
import { openPart } from './layerLocks';
import type { EditorSelection } from './types';
import type { EditorCore } from './useEditorCore';

/** Named groups of objects: making them, taking them apart, going inside, hiding and locking them */
export function useGroups({ docRef, snapshot, setSnapshot, layers, locks, notify, changeable, commitMutation }: EditorCore) {
  /** These objects with all others of their groups, except in the open one */
  const withGroups = useCallback((found: EditorSelection): EditorSelection => {
    const st = docRef.current?.getSnapshot();
    const whole = st ? withWholeGroups(st.map, found, st.openGroup) : found;
    return st && whole !== found ? openPart(st.map, whole, layers, locks) : found;
  }, [layers, locks]);

  /** The groups that are selected without their objects on hidden or locked layers: those stay behind when the rest is moved. */
  const heldBack = useMemo(() => {
    if (!snapshot || snapshot.openGroup !== null) return '';
    const { map, selection } = snapshot, whole = wholeGroupsAmong(map, selection);
    return groupsAmong(map, selection).filter((group) => {
      if (group.hidden || group.locked || whole.includes(group)) return false;
      const all = { ...emptySelection(), ...objectsOfGroup(map, group.id) }, free = openPart(map, all, layers, locks);
      return free !== all && OBJECT_LISTS.every(([kind]) => {
        const taken = new Set(selection[kind]);
        return free[kind].every((i) => taken.has(i));
      });
    }).map(({ name }) => name).join(', ');
  }, [snapshot?.map, snapshot?.selection, snapshot?.openGroup, layers, locks]);
  useEffect(() => {
    if (heldBack) notify('info', t('A part of the group lies on a hidden or locked layer and stays as it is: {groups}.', { groups: heldBack }));
  }, [heldBack, notify]);

  const join = useCallback(() => {
    const st = docRef.current?.getSnapshot();
    if (!st) return;
    const chosen = changeable(st.selection);
    if (!chosen || countSelectedObjects(chosen) < 2) {
      if (chosen || !countSelectedObjects(st.selection)) notify('info', t('Select at least two objects to make a group of them.'));
      return;
    }
    const already = groupFormedBy(st.map, chosen);
    if (already) return notify('info', t('This is one group already: {name}.', { name: already.name }));
    const { map, id } = joinToGroup(st.map, chosen, t('Group'));
    // "Edit both halves" is about the map; which objects belong together is chosen here alone
    if (!commitMutation('Make a group', map, chosen, undefined, { alone: true })) return;
    const { name } = groupById(map, id)!, count = countSelectedObjects(chosen);
    notify('success', tp(count, '{count} object is one group: {name}', '{count} objects are one group: {name}', { name }));
    if (!isEditableProject(st)) notify('info', t('Groups are kept in a project file: Ctrl+S saves the project now. The map for the game comes from File, "{export}".', { export: t('Export the map for Soldat (.pms)') }));
  }, [changeable, commitMutation, notify]);

  /** Takes the selected objects out of their groups: a whole one falls apart. */
  const takeApart = useCallback(() => {
    const st = docRef.current?.getSnapshot(), chosen = st && changeable(st.selection);
    if (!st || (!chosen && countSelectedObjects(st.selection))) return;
    if (!chosen || !groupsAmong(st.map, chosen).length) return notify('info', t('No group is selected.'));
    commitMutation('Take a group apart', leaveGroups(st.map, chosen), undefined, undefined, { alone: true });
  }, [changeable, commitMutation, notify]);

  /** Goes inside a group: from then on a click takes one of its objects. */
  const enter = useCallback((id: number, selection = emptySelection()) => {
    const doc = docRef.current;
    if (doc) setSnapshot(doc.setOpenGroup(id, selection));
  }, []);

  /** Comes out of the open group, which is selected then. */
  const leave = useCallback(() => {
    const doc = docRef.current, st = doc?.getSnapshot();
    if (!doc || !st || st.openGroup === null) return;
    setSnapshot(doc.setOpenGroup(null, openPart(st.map, { ...emptySelection(), ...objectsOfGroup(st.map, st.openGroup) }, layers, locks)));
  }, [layers, locks]);

  const rename = useCallback((id: number, typed: string) => {
    const map = docRef.current?.getSnapshot().map, name = typed.trim().slice(0, GROUP_NAME_LENGTH);
    if (!map || !name || groupById(map, id)?.name === name) return;
    commitMutation('Rename a group', changeGroup(map, id, { name: freeGroupName(map.editorGroups!.filter((group) => group.id !== id), name) }));
  }, [commitMutation]);

  /** Hides or locks a group, or takes that back. What can no longer be changed is let go of. */
  const close = useCallback((id: number, change: { hidden: boolean } | { locked: boolean }) => {
    const st = docRef.current?.getSnapshot();
    if (!st) return;
    const map = changeGroup(st.map, id, change);
    commitMutation('hidden' in change ? (change.hidden ? 'Hide a group' : 'Show a group') : change.locked ? 'Lock a group' : 'Unlock a group',
      map, openPart(map, st.selection, layers, locks));
  }, [layers, locks, commitMutation]);

  const showAll = useCallback(() => {
    const map = docRef.current?.getSnapshot().map;
    if (map) commitMutation('Show and unlock all groups', { ...map, editorGroups: map.editorGroups?.map(({ id, name }) => ({ id, name })) });
  }, [commitMutation]);

  return useMemo(() => ({ withGroups, join, takeApart, enter, leave, rename, close, showAll }),
    [withGroups, join, takeApart, enter, leave, rename, close, showAll]);
}

export type EditorGroups = ReturnType<typeof useGroups>;
