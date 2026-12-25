import { useState } from 'react';
import { ArrowDown, ArrowDownToLine, ArrowUp, ArrowUpToLine, CircleDot, ClipboardPaste, Copy, Eye, EyeOff, Focus, Group, Images, Layers, ListOrdered, Lock, LockOpen, LogIn, LogOut, MapPin, Maximize, Shapes, Sparkles, SquareDashedMousePointer, Trash2, Undo2, Ungroup, Wand2 } from 'lucide-react';
import { groupById, groupFormedBy, groupsAmong } from '@shared/objectGroups';
import { POLY_TYPES, SPAWN_TYPES } from '@shared/soldatConstants';
import { MenuGroup, MenuItem, PointerMenu, SubMenu } from '../../components/Menu';
import { PictureMaps } from '../../components/PictureMaps';
import { polyTypeName, spawnTypeName, t, type TextKey } from '../../i18n';
import { countSelectedObjects, type PropDrawOrderDirection } from '../EditorDocument';
import { LAYER_NAMES, layersOfSelection } from '../layerLocks';
import { setPolygonsType } from '../polygonTypeBrush';
import { setPropsLevel } from '../sceneryOps';
import { DEFAULT_EDITOR_LOCKS, type EditorSelection } from '../types';
import type { EditorPointerMenu as OpenMenu, useEditorController } from '../useEditorController';
import { hasCopiedObjects } from '../useSelectionCommands';

type Editor = ReturnType<typeof useEditorController>;

const ICON = 'h-3.5 w-3.5 shrink-0';
const Dot = ({ color }: { color: string }) => <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: color }} />;

const ORDER: ReadonlyArray<[PropDrawOrderDirection, TextKey, string, typeof ArrowUp]> = [
  ['front', 'bring_to_front', 'Shift+PgUp', ArrowUpToLine], ['forward', 'step_forward', 'PgUp', ArrowUp],
  ['backward', 'step_backward', 'PgDn', ArrowDown], ['back', 'send_to_back', 'Shift+PgDn', ArrowDownToLine],
];

const PartEntry = ({ editor }: { editor: Editor }) => (
  <MenuItem icon={<Wand2 className={ICON} />} title={t('outline_a_part_of_the_map_and_the_map_ai')} onSelect={editor.drawPartAgain}>{t('draw_a_part_again')}</MenuItem>
);

/** What the list is about, as its heading */
function nameOfSelection({ map, selection }: NonNullable<Editor['snapshot']>): string {
  const count = countSelectedObjects(selection), { polygons: [polygon], props: [prop], spawns: [spawn], colliders: [collider], waypoints: [waypoint] } = selection;
  const group = groupFormedBy(map, selection);
  if (group) return t('group_name', { name: group.name });
  if (count > 1) return t('selected_2', { count });
  if (polygon !== undefined) {
    const { polyType } = map.polygons[polygon], meta = POLY_TYPES[polyType];
    return t('polygon_type', { n: polygon + 1, type: meta ? polyTypeName(meta) : t('type_3', { n: polyType }) });
  }
  if (prop !== undefined) return t('scenery_name', { n: prop + 1, name: map.scenery[map.props[prop].style - 1]?.filename || t('unnamed') });
  if (spawn !== undefined) {
    const { team } = map.spawnpoints[spawn], meta = SPAWN_TYPES[team];
    return meta ? spawnTypeName(meta) : t('type_3', { n: team });
  }
  return collider !== undefined ? t('collider_2', { n: collider + 1 }) : t('bot_waypoint', { n: (waypoint ?? 0) + 1 });
}

/** The value all of them share */
const common = <T,>(values: T[]): T | undefined => (values.every((value) => value === values[0]) ? values[0] : undefined);

function SelectionEntries({ editor, onPicture }: { editor: Editor; onPicture: (file: string) => void }) {
  const { snapshot, locks } = editor;
  if (!snapshot) return null;
  const { map, selection } = snapshot, { polygons, props, spawns } = selection;
  const others = (...kinds: Array<keyof EditorSelection>) => countSelectedObjects(selection) > kinds.reduce((sum, kind) => sum + selection[kind].length, 0);
  const type = common(polygons.map((i) => map.polygons[i].polyType)), level = common(props.map((i) => map.props[i].level)), team = common(spawns.map((i) => map.spawnpoints[i].team));
  const picture = props.length && !others('props') ? common(props.map((i) => map.scenery[map.props[i].style - 1]?.filename)) : undefined;
  const lockable = layersOfSelection(map, selection), group = groupFormedBy(map, selection), { groups } = editor;
  return (
    <MenuGroup title={nameOfSelection(snapshot)}>
      {polygons.length > 0 && (
        <SubMenu icon={<Shapes className={ICON} />} label={t('polygon_type_2')}>
          {Object.values(POLY_TYPES).map((meta) => (
            <MenuItem key={meta.id} checked={type === meta.id} radio icon={<Dot color={meta.color} />}
              onSelect={() => editor.commitMutation('change_polygon_type', setPolygonsType(map, polygons, meta.id))}>{polyTypeName(meta)}</MenuItem>
          ))}
        </SubMenu>
      )}
      {spawns.length > 0 && !others('spawns') && (
        <SubMenu icon={<MapPin className={ICON} />} label={t('type')}>
          {Object.values(SPAWN_TYPES).map((meta) => (
            <MenuItem key={meta.team} checked={team === meta.team} radio icon={<Dot color={meta.color} />} onSelect={() => {
              const chosen = new Set(spawns);
              editor.commitMutation('change_spawn_type', { ...map, spawnpoints: map.spawnpoints.map((spawn, i) => {
                if (!chosen.has(i)) return spawn;
                const { raw: _raw, ...rest } = spawn;
                return { ...rest, team: meta.team };
              }) });
            }}>{spawnTypeName(meta)}</MenuItem>
          ))}
        </SubMenu>
      )}
      {props.length > 0 && (
        <SubMenu icon={<Layers className={ICON} />} label={t('layer')}>
          {([[2, 'front_2'], [1, 'middle_1'], [0, 'back_0']] as const satisfies ReadonlyArray<readonly [number, TextKey]>).map(([value, name]) => (
            <MenuItem key={value} checked={level === value} radio onSelect={() => editor.commitMutation('change_scenery_layer', setPropsLevel(map, props, value))}>{t(name)}</MenuItem>
          ))}
        </SubMenu>
      )}
      {props.length + polygons.length > 0 && (
        <SubMenu icon={<ListOrdered className={ICON} />} label={t('order')}>
          {ORDER.map(([direction, name, keys, Arrow]) => (
            <MenuItem key={direction} icon={<Arrow className={ICON} />} keys={keys}
              onSelect={() => (props.length ? editor.handlePropDrawOrder : editor.handlePolygonDrawOrder)(direction)}>{t(name)}</MenuItem>
          ))}
        </SubMenu>
      )}
      {group && <>
        <MenuItem icon={<LogIn className={ICON} />} onSelect={() => groups.enter(group.id)}>{t('go_inside_the_group')}</MenuItem>
        <MenuItem icon={<EyeOff className={ICON} />} title={t('only_here_the_game_still_shows_it')} onSelect={() => groups.close(group.id, { hidden: true })}>{t('hide_the_group')}</MenuItem>
        <MenuItem icon={<Lock className={ICON} />} onSelect={() => groups.close(group.id, { locked: true })}>{t('lock_the_group')}</MenuItem>
      </>}
      {!group && countSelectedObjects(selection) > 1 && <MenuItem icon={<Group className={ICON} />} keys="Ctrl+G" onSelect={groups.join}>{t('make_a_group')}</MenuItem>}
      {groupsAmong(map, selection).length > 0 && <MenuItem icon={<Ungroup className={ICON} />} keys="Ctrl+Shift+G" onSelect={groups.takeApart}>
        {snapshot.openGroup !== null && !group ? t('take_out_of_the_group') : t('take_the_group_apart')}
      </MenuItem>}
      <MenuItem icon={<Copy className={ICON} />} keys="Ctrl+D" onSelect={editor.handleDuplicateSelection}>{t('duplicate')}</MenuItem>
      <MenuItem icon={<Trash2 className={ICON + ' text-red-400'} />} keys="Del" onSelect={editor.handleDeleteSelection}>{t('delete')}</MenuItem>
      <MenuItem icon={<Sparkles className={ICON} />} keys="Ctrl+Shift+A" onSelect={editor.selectSimilar}>{t('select_similar_objects')}</MenuItem>
      <MenuItem icon={<Lock className={ICON} />} title={t('everything_on_it_stays_as_it_is_until')}
        onSelect={() => editor.setLocks({ ...locks, ...Object.fromEntries(lockable.map((layer) => [layer, true])) })}>
        {t('lock_layers', { layers: lockable.map((layer) => t(LAYER_NAMES[layer])).join(', ') })}
      </MenuItem>
      {polygons.length > 0 && <PartEntry editor={editor} />}
      {picture && <MenuItem icon={<Images className={ICON} />} onSelect={() => onPicture(picture)}>{t('which_maps_use_this_picture')}</MenuItem>}
    </MenuGroup>
  );
}

function GroundEntries({ editor, at }: { editor: Editor; at: OpenMenu['at'] }) {
  const locked = Object.values(editor.locks).some(Boolean);
  const selected = editor.selectionSummary.totalObjects + editor.selectionSummary.vertexCount > 0;
  const { map, openGroup = null } = editor.snapshot ?? {}, inside = map && groupById(map, openGroup);
  return <>
    <MenuGroup title={t('this_place_on_the_map')}>
      <MenuItem icon={<ClipboardPaste className={ICON} />} keys="Ctrl+V" disabled={!hasCopiedObjects()} title={hasCopiedObjects() ? undefined : t('nothing_was_copied_yet')}
        onSelect={() => editor.pasteAt(at)}>{t('paste_here')}</MenuItem>
      <SubMenu icon={<MapPin className={ICON} />} label={t('new_spawn_flag_or_bonus_here')}>
        {Object.values(SPAWN_TYPES).map((meta) => (
          <MenuItem key={meta.team} icon={<Dot color={meta.color} />} onSelect={() => editor.placeAt(at, { spawn: meta.team })}>{spawnTypeName(meta)}</MenuItem>
        ))}
      </SubMenu>
      <MenuItem icon={<CircleDot className={ICON} />} onSelect={() => editor.placeAt(at, 'collider')}>{t('new_collider_here')}</MenuItem>
      <PartEntry editor={editor} />
      <MenuItem icon={<SquareDashedMousePointer className={ICON} />} keys="Ctrl+A" onSelect={editor.handleSelectAll}>{t('select_all')}</MenuItem>
      {locked && <MenuItem icon={<LockOpen className={ICON} />} onSelect={() => editor.setLocks(DEFAULT_EDITOR_LOCKS)}>{t('unlock_all_layers')}</MenuItem>}
      {inside && <MenuItem icon={<LogOut className={ICON} />} keys="Esc" onSelect={editor.groups.leave}>{t('leave_the_group_name', { name: inside.name })}</MenuItem>}
      {map?.editorGroups?.some(({ hidden, locked: closed }) => hidden || closed) &&
        <MenuItem icon={<Eye className={ICON} />} onSelect={editor.groups.showAll}>{t('show_and_unlock_all_groups')}</MenuItem>}
    </MenuGroup>
    <MenuGroup title={t('view')}>
      <MenuItem icon={<Maximize className={ICON} />} keys="Home" onSelect={editor.frameMap}>{t('zoom_to_the_whole_map')}</MenuItem>
      {selected && <MenuItem icon={<Focus className={ICON} />} keys="Shift+F" onSelect={editor.frameSelection}>{t('zoom_to_the_selection')}</MenuItem>}
      <MenuItem keys="G" checked={editor.snap.snapToGrid} onSelect={() => editor.setSnap((now) => ({ ...now, snapToGrid: !now.snapToGrid }))}>{t('snap_to_grid')}</MenuItem>
      {map?.editorOverlay && <MenuItem keys="F2" checked={editor.mapOverlay.shown} onSelect={() => editor.mapOverlay.setShown((shown) => !shown)}>{t('overlay')}</MenuItem>}
      <MenuItem keys="F4" checked={!editor.panelsHidden} onSelect={() => editor.setPanelsHidden((hidden) => !hidden)}>{t('side_panels')}</MenuItem>
    </MenuGroup>
  </>;
}

function OverlayEntries({ editor }: { editor: Editor }) {
  const { overlay, home, remove, setShown } = editor.mapOverlay;
  return overlay && (
    <MenuGroup title={t('overlay')}>
      <MenuItem icon={<Lock className={ICON} />} title={t('lock_it_so_that_clicks_go_through')} onSelect={() => editor.changeOverlay({ locked: true })}>{t('lock_the_overlay')}</MenuItem>
      <MenuItem icon={<EyeOff className={ICON} />} keys="F2" onSelect={() => setShown(false)}>{t('hide_the_overlay')}</MenuItem>
      <MenuItem checked={!overlay.behind} radio onSelect={() => editor.changeOverlay({ behind: false })}>{t('over_the_map')}</MenuItem>
      <MenuItem checked={overlay.behind} radio onSelect={() => editor.changeOverlay({ behind: true })}>{t('behind_the_map')}</MenuItem>
      <MenuItem icon={<Undo2 className={ICON} />} onSelect={home}>{t('back_to_its_first_place_and_size')}</MenuItem>
      <MenuItem icon={<Trash2 className={ICON + ' text-red-400'} />} onSelect={remove}>{t('remove_the_overlay')}</MenuItem>
    </MenuGroup>
  );
}

/** What can be done with the object under the pointer, or at the empty place, after a click with the right button */
export function EditorPointerMenu({ editor, onShowMaps }: { editor: Editor; onShowMaps: (search: string) => void }) {
  const [picture, setPicture] = useState<string>();
  const { pointerMenu: menu, closePointerMenu } = editor;
  return <>
    {menu && (
      <PointerMenu key={menu.clientX + '/' + menu.clientY} x={menu.clientX} y={menu.clientY} name={menu.on === 'selection' ? t('selection') : menu.on === 'overlay' ? t('overlay') : t('this_place_on_the_map')} onClose={closePointerMenu}>
        {menu.on === 'selection' ? <SelectionEntries editor={editor} onPicture={setPicture} /> : menu.on === 'overlay' ? <OverlayEntries editor={editor} /> : <GroundEntries editor={editor} at={menu.at} />}
      </PointerMenu>
    )}
    {picture && <PictureMaps file={picture} onClose={() => setPicture(undefined)} onShow={(search) => { setPicture(undefined); onShowMaps(search); }} />}
  </>;
}
