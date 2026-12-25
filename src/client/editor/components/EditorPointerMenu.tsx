import { useState } from 'react';
import { ArrowDown, ArrowDownToLine, ArrowUp, ArrowUpToLine, CircleDot, ClipboardPaste, Copy, Eye, EyeOff, Focus, Group, Images, Layers, ListOrdered, Lock, LockOpen, LogIn, LogOut, MapPin, Maximize, Shapes, Sparkles, SquareDashedMousePointer, Trash2, Ungroup, Wand2 } from 'lucide-react';
import { groupById, groupFormedBy, groupsAmong } from '@shared/objectGroups';
import { POLY_TYPES, SPAWN_TYPES } from '@shared/soldatConstants';
import { MenuGroup, MenuItem, PointerMenu, SubMenu } from '../../components/Menu';
import { PictureMaps } from '../../components/PictureMaps';
import { polyTypeName, spawnTypeName, t } from '../../i18n';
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

const ORDER: ReadonlyArray<[PropDrawOrderDirection, string, string, typeof ArrowUp]> = [
  ['front', 'Bring to front', 'Shift+PgUp', ArrowUpToLine], ['forward', 'Step forward', 'PgUp', ArrowUp],
  ['backward', 'Step backward', 'PgDn', ArrowDown], ['back', 'Send to back', 'Shift+PgDn', ArrowDownToLine],
];

const PartEntry = ({ editor }: { editor: Editor }) => (
  <MenuItem icon={<Wand2 className={ICON} />} title={t('Outline a part of the map, and the Map AI draws its ground, scenery and spawn points anew')} onSelect={editor.drawPartAgain}>{t('Draw a part again')}</MenuItem>
);

/** What the list is about, as its heading */
function nameOfSelection({ map, selection }: NonNullable<Editor['snapshot']>): string {
  const count = countSelectedObjects(selection), { polygons: [polygon], props: [prop], spawns: [spawn], colliders: [collider], waypoints: [waypoint] } = selection;
  const group = groupFormedBy(map, selection);
  if (group) return t('Group: {name}', { name: group.name });
  if (count > 1) return t('Selected: {count}', { count });
  if (polygon !== undefined) {
    const { polyType } = map.polygons[polygon], meta = POLY_TYPES[polyType];
    return t('Polygon #{n}: {type}', { n: polygon + 1, type: meta ? polyTypeName(meta) : t('Type {n}', { n: polyType }) });
  }
  if (prop !== undefined) return t('Scenery #{n}: {name}', { n: prop + 1, name: map.scenery[map.props[prop].style - 1]?.filename || t('(unnamed)') });
  if (spawn !== undefined) {
    const { team } = map.spawnpoints[spawn], meta = SPAWN_TYPES[team];
    return meta ? spawnTypeName(meta) : t('Type {n}', { n: team });
  }
  return collider !== undefined ? t('Collider #{n}', { n: collider + 1 }) : t('Bot waypoint #{n}', { n: (waypoint ?? 0) + 1 });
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
        <SubMenu icon={<Shapes className={ICON} />} label={t('Polygon type')}>
          {Object.values(POLY_TYPES).map((meta) => (
            <MenuItem key={meta.id} checked={type === meta.id} radio icon={<Dot color={meta.color} />}
              onSelect={() => editor.commitMutation('Change polygon type', setPolygonsType(map, polygons, meta.id))}>{polyTypeName(meta)}</MenuItem>
          ))}
        </SubMenu>
      )}
      {spawns.length > 0 && !others('spawns') && (
        <SubMenu icon={<MapPin className={ICON} />} label={t('Type')}>
          {Object.values(SPAWN_TYPES).map((meta) => (
            <MenuItem key={meta.team} checked={team === meta.team} radio icon={<Dot color={meta.color} />} onSelect={() => {
              const chosen = new Set(spawns);
              editor.commitMutation('Change spawn type', { ...map, spawnpoints: map.spawnpoints.map((spawn, i) => {
                if (!chosen.has(i)) return spawn;
                const { raw: _raw, ...rest } = spawn;
                return { ...rest, team: meta.team };
              }) });
            }}>{spawnTypeName(meta)}</MenuItem>
          ))}
        </SubMenu>
      )}
      {props.length > 0 && (
        <SubMenu icon={<Layers className={ICON} />} label={t('Layer')}>
          {([[2, 'Front (2)'], [1, 'Middle (1)'], [0, 'Back (0)']] as const).map(([value, name]) => (
            <MenuItem key={value} checked={level === value} radio onSelect={() => editor.commitMutation('Change scenery layer', setPropsLevel(map, props, value))}>{t(name)}</MenuItem>
          ))}
        </SubMenu>
      )}
      {props.length + polygons.length > 0 && (
        <SubMenu icon={<ListOrdered className={ICON} />} label={t('Order')}>
          {ORDER.map(([direction, name, keys, Arrow]) => (
            <MenuItem key={direction} icon={<Arrow className={ICON} />} keys={keys}
              onSelect={() => (props.length ? editor.handlePropDrawOrder : editor.handlePolygonDrawOrder)(direction)}>{t(name)}</MenuItem>
          ))}
        </SubMenu>
      )}
      {group && <>
        <MenuItem icon={<LogIn className={ICON} />} onSelect={() => groups.enter(group.id)}>{t('Go inside the group')}</MenuItem>
        <MenuItem icon={<EyeOff className={ICON} />} title={t('Only here: the game still shows it.')} onSelect={() => groups.close(group.id, { hidden: true })}>{t('Hide the group')}</MenuItem>
        <MenuItem icon={<Lock className={ICON} />} onSelect={() => groups.close(group.id, { locked: true })}>{t('Lock the group')}</MenuItem>
      </>}
      {!group && countSelectedObjects(selection) > 1 && <MenuItem icon={<Group className={ICON} />} keys="Ctrl+G" onSelect={groups.join}>{t('Make a group')}</MenuItem>}
      {groupsAmong(map, selection).length > 0 && <MenuItem icon={<Ungroup className={ICON} />} keys="Ctrl+Shift+G" onSelect={groups.takeApart}>
        {snapshot.openGroup !== null && !group ? t('Take out of the group') : t('Take the group apart')}
      </MenuItem>}
      <MenuItem icon={<Copy className={ICON} />} keys="Ctrl+D" onSelect={editor.handleDuplicateSelection}>{t('Duplicate')}</MenuItem>
      <MenuItem icon={<Trash2 className={ICON + ' text-red-400'} />} keys="Del" onSelect={editor.handleDeleteSelection}>{t('Delete')}</MenuItem>
      <MenuItem icon={<Sparkles className={ICON} />} keys="Ctrl+Shift+A" onSelect={editor.selectSimilar}>{t('Select similar objects')}</MenuItem>
      <MenuItem icon={<Lock className={ICON} />} title={t('Everything on it stays as it is until you unlock the layer again')}
        onSelect={() => editor.setLocks({ ...locks, ...Object.fromEntries(lockable.map((layer) => [layer, true])) })}>
        {t('Lock: {layers}', { layers: lockable.map((layer) => t(LAYER_NAMES[layer])).join(', ') })}
      </MenuItem>
      {polygons.length > 0 && <PartEntry editor={editor} />}
      {picture && <MenuItem icon={<Images className={ICON} />} onSelect={() => onPicture(picture)}>{t('Which maps use this picture')}</MenuItem>}
    </MenuGroup>
  );
}

function GroundEntries({ editor, at }: { editor: Editor; at: OpenMenu['at'] }) {
  const locked = Object.values(editor.locks).some(Boolean);
  const selected = editor.selectionSummary.totalObjects + editor.selectionSummary.vertexCount > 0;
  const { map, openGroup = null } = editor.snapshot ?? {}, inside = map && groupById(map, openGroup);
  return <>
    <MenuGroup title={t('This place on the map')}>
      <MenuItem icon={<ClipboardPaste className={ICON} />} keys="Ctrl+V" disabled={!hasCopiedObjects()} title={hasCopiedObjects() ? undefined : t('Nothing was copied yet')}
        onSelect={() => editor.pasteAt(at)}>{t('Paste here')}</MenuItem>
      <SubMenu icon={<MapPin className={ICON} />} label={t('New spawn, flag or bonus here')}>
        {Object.values(SPAWN_TYPES).map((meta) => (
          <MenuItem key={meta.team} icon={<Dot color={meta.color} />} onSelect={() => editor.placeAt(at, { spawn: meta.team })}>{spawnTypeName(meta)}</MenuItem>
        ))}
      </SubMenu>
      <MenuItem icon={<CircleDot className={ICON} />} onSelect={() => editor.placeAt(at, 'collider')}>{t('New collider here')}</MenuItem>
      <PartEntry editor={editor} />
      <MenuItem icon={<SquareDashedMousePointer className={ICON} />} keys="Ctrl+A" onSelect={editor.handleSelectAll}>{t('Select all')}</MenuItem>
      {locked && <MenuItem icon={<LockOpen className={ICON} />} onSelect={() => editor.setLocks(DEFAULT_EDITOR_LOCKS)}>{t('Unlock all layers')}</MenuItem>}
      {inside && <MenuItem icon={<LogOut className={ICON} />} keys="Esc" onSelect={editor.groups.leave}>{t('Leave the group {name}', { name: inside.name })}</MenuItem>}
      {map?.editorGroups?.some(({ hidden, locked: closed }) => hidden || closed) &&
        <MenuItem icon={<Eye className={ICON} />} onSelect={editor.groups.showAll}>{t('Show and unlock all groups')}</MenuItem>}
    </MenuGroup>
    <MenuGroup title={t('View')}>
      <MenuItem icon={<Maximize className={ICON} />} keys="Home" onSelect={editor.frameMap}>{t('Zoom to the whole map')}</MenuItem>
      {selected && <MenuItem icon={<Focus className={ICON} />} keys="Shift+F" onSelect={editor.frameSelection}>{t('Zoom to the selection')}</MenuItem>}
      <MenuItem keys="G" checked={editor.snap.snapToGrid} onSelect={() => editor.setSnap((now) => ({ ...now, snapToGrid: !now.snapToGrid }))}>{t('Snap to grid')}</MenuItem>
      <MenuItem keys="F4" checked={!editor.panelsHidden} onSelect={() => editor.setPanelsHidden((hidden) => !hidden)}>{t('Side panels')}</MenuItem>
    </MenuGroup>
  </>;
}

/** What can be done with the object under the pointer, or at the empty place, after a click with the right button */
export function EditorPointerMenu({ editor, onShowMaps }: { editor: Editor; onShowMaps: (search: string) => void }) {
  const [picture, setPicture] = useState<string>();
  const { pointerMenu: menu, closePointerMenu } = editor;
  return <>
    {menu && (
      <PointerMenu key={menu.clientX + '/' + menu.clientY} x={menu.clientX} y={menu.clientY} name={menu.on === 'selection' ? t('Selection') : t('This place on the map')} onClose={closePointerMenu}>
        {menu.on === 'selection' ? <SelectionEntries editor={editor} onPicture={setPicture} /> : <GroundEntries editor={editor} at={menu.at} />}
      </PointerMenu>
    )}
    {picture && <PictureMaps file={picture} onClose={() => setPicture(undefined)} onShow={(search) => { setPicture(undefined); onShowMaps(search); }} />}
  </>;
}
