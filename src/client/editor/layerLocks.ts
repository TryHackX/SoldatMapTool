import { isClosedByGroup, withoutClosedGroups } from '@shared/objectGroups';
import type { PmsMapData } from '@shared/pmsParser';
import { SPAWN_TYPES } from '@shared/soldatConstants';
import type { RenderLayerVisibility } from '../renderer/types';
import type { SelectableFilter } from './EditorDocument';
import type { EditorLayerLocks, EditorSelection } from './types';
import type { TextKey } from '../i18n';

export type EditorLayer = keyof EditorLayerLocks;

/** The names as they stand in the left panel */
export const LAYER_NAMES: Record<EditorLayer, TextKey> = {
  polygons: 'polygons_2',
  sceneryBack: 'back_scenery_0',
  sceneryMid: 'middle_scenery_1',
  sceneryFront: 'front_scenery_2',
  spawns: 'spawn_points',
  flags: 'flags',
  bonuses: 'bonuses',
  colliders: 'colliders_2',
  waypoints: 'bot_waypoints',
};

const SWITCHES = {
  polygons: 'showPolygons',
  sceneryBack: 'showSceneryBack',
  sceneryMid: 'showSceneryMid',
  sceneryFront: 'showSceneryFront',
  spawns: 'showSpawns',
  flags: 'showFlags',
  bonuses: 'showBonuses',
  colliders: 'showColliders',
  waypoints: 'showWaypoints',
} as const satisfies Record<EditorLayer, keyof RenderLayerVisibility>;

const SCENERY_LAYERS: ReadonlyArray<EditorLayer> = ['sceneryBack', 'sceneryMid', 'sceneryFront'];

export const sceneryLayer = (level: number): EditorLayer | undefined => SCENERY_LAYERS[level];
export function spawnLayer(team: number): EditorLayer {
  const category = SPAWN_TYPES[team]?.category ?? 'spawn';
  return category === 'spawn' ? 'spawns' : category === 'flag' ? 'flags' : 'bonuses';
}

export function isLayerShown(layer: EditorLayer, layers: RenderLayerVisibility): boolean {
  return layers[SWITCHES[layer]] && (layer !== 'sceneryFront' || layers.frontSceneryOpacity > 0.01);
}

export function isLayerOpen(layer: EditorLayer | undefined, layers: RenderLayerVisibility, locks: EditorLayerLocks): boolean {
  return layer !== undefined && !locks[layer] && isLayerShown(layer, layers);
}

export function showLayer(layers: RenderLayerVisibility, layer: EditorLayer): RenderLayerVisibility {
  if (isLayerShown(layer, layers)) return layers;
  return { ...layers, [SWITCHES[layer]]: true, ...(layer === 'sceneryFront' ? { frontSceneryOpacity: 1 } : {}) };
}

/** What a bulk selection may take */
export function selectableFilter(map: PmsMapData, layers: RenderLayerVisibility, locks: EditorLayerLocks): SelectableFilter {
  const open = (layer: EditorLayer | undefined, object: { group?: number } | undefined) => isLayerOpen(layer, layers, locks) && !isClosedByGroup(map, object);
  return {
    polygon: (i) => open('polygons', map.polygons[i]),
    prop: (i) => open(sceneryLayer(map.props[i]?.level ?? -1), map.props[i]),
    spawn: (i) => open(spawnLayer(map.spawnpoints[i]?.team ?? -1), map.spawnpoints[i]),
    collider: (i) => open('colliders', map.colliders[i]),
    waypoint: (i) => open('waypoints', map.waypoints[i]),
  };
}

/** The selection without what lies on a locked or hidden layer or in such a group; the same object when nothing drops out */
export function openPart(map: PmsMapData, chosen: EditorSelection, layers: RenderLayerVisibility, locks: EditorLayerLocks): EditorSelection {
  const selection = withoutClosedGroups(map, chosen);
  // A damaged map can hold scenery on a level that does not exist: no lock covers it, and it must stay deletable
  const open = (layer: EditorLayer | undefined) => layer === undefined || isLayerOpen(layer, layers, locks);
  const next: EditorSelection = {
    polygons: open('polygons') ? selection.polygons : [],
    vertices: open('polygons') ? selection.vertices.filter((v) => !isClosedByGroup(map, map.polygons[v.polyIndex])) : [],
    props: selection.props.filter((i) => open(sceneryLayer(map.props[i]?.level ?? -1))),
    spawns: selection.spawns.filter((i) => open(spawnLayer(map.spawnpoints[i]?.team ?? -1))),
    colliders: open('colliders') ? selection.colliders : [],
    waypoints: open('waypoints') ? selection.waypoints : [],
  };
  const kinds = Object.keys(next) as Array<keyof EditorSelection>;
  return kinds.every((kind) => next[kind].length === chosen[kind].length) ? chosen : next;
}

type Contents = {
  polygons?: ReadonlyArray<unknown>;
  props?: ReadonlyArray<{ level: number }>;
  spawns?: ReadonlyArray<{ team: number }>;
  colliders?: ReadonlyArray<unknown>;
  waypoints?: ReadonlyArray<unknown>;
};

/** The layers these objects lie on */
export function layersOf({ polygons, props, spawns, colliders, waypoints }: Contents): EditorLayer[] {
  const found = new Set<EditorLayer | undefined>([
    ...(polygons?.length ? ['polygons' as const] : []),
    ...(props ?? []).map((p) => sceneryLayer(p.level)),
    ...(spawns ?? []).map((s) => spawnLayer(s.team)),
    ...(colliders?.length ? ['colliders' as const] : []),
    ...(waypoints?.length ? ['waypoints' as const] : []),
  ]);
  return [...found].filter((layer) => layer !== undefined);
}

/** The layer an object of one of the lists of a map lies on */
export const layerOf = (list: 'polygons' | 'props' | 'spawnpoints' | 'colliders' | 'waypoints', object: object): EditorLayer | undefined =>
  layersOf({ [list === 'spawnpoints' ? 'spawns' : list]: [object] })[0];

export function layersOfSelection(map: PmsMapData, selection: EditorSelection): EditorLayer[] {
  return layersOf({
    polygons: selection.polygons.length ? selection.polygons : selection.vertices,
    props: selection.props.flatMap((i) => map.props[i] ?? []),
    spawns: selection.spawns.flatMap((i) => map.spawnpoints[i] ?? []),
    colliders: selection.colliders,
    waypoints: selection.waypoints,
  });
}

/** The same record, whatever its place in the list */
const sameRecord = (a: object, b: object | undefined): boolean => {
  if (a === b) return true;
  const one = Object.entries({ ...a, index: 0 }), other: Record<string, unknown> = { ...b, index: 0 };
  return one.length === Object.keys(other).length && one.every(([key, value]) => value === other[key]);
};

/**
 * The layers on which an edit put, changed or removed something, or put something into another order. Several layers share
 * one list, so the objects of a layer get other places there when only another layer was edited.
 */
export function changedLayers(before: PmsMapData, after: PmsMapData): EditorLayer[] {
  const changed = <T extends object>(a: T[], b: T[], layer: (item: T) => EditorLayer | undefined): T[] => {
    if (a === b) return [];
    return [...new Set([...a, ...b].map(layer))].flatMap((one) => {
      const was = a.filter((item) => layer(item) === one), now = b.filter((item) => layer(item) === one);
      return was.length === now.length && was.every((item, i) => sameRecord(item, now[i])) ? [] : (was[0] ?? now[0]);
    });
  };
  return layersOf({
    polygons: changed(before.polygons, after.polygons, () => 'polygons'),
    props: changed(before.props, after.props, (p) => sceneryLayer(p.level)),
    spawns: changed(before.spawnpoints, after.spawnpoints, (s) => spawnLayer(s.team)),
    colliders: changed(before.colliders, after.colliders, () => 'colliders'),
    waypoints: changed(before.waypoints, after.waypoints, () => 'waypoints'),
  });
}
