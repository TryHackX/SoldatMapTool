import type { PmsMapData } from '@shared/pmsParser';
import { SPAWN_TYPES } from '@shared/soldatConstants';
import type { RenderLayerVisibility } from '../renderer/types';
import type { SelectableFilter } from './EditorDocument';
import type { EditorLayerLocks, EditorSelection } from './types';

export type EditorLayer = keyof EditorLayerLocks;

/** The names as they stand in the left panel */
export const LAYER_NAMES: Record<EditorLayer, string> = {
  polygons: 'Polygons',
  sceneryBack: 'Back Scenery (0)',
  sceneryMid: 'Middle Scenery (1)',
  sceneryFront: 'Front Scenery (2)',
  spawns: 'Spawn points',
  flags: 'Flags',
  bonuses: 'Bonuses',
  colliders: 'Colliders',
  waypoints: 'Bot waypoints',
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
  const open = (layer: EditorLayer | undefined) => isLayerOpen(layer, layers, locks);
  return {
    polygon: () => open('polygons'),
    prop: (i) => open(sceneryLayer(map.props[i]?.level ?? -1)),
    spawn: (i) => open(spawnLayer(map.spawnpoints[i]?.team ?? -1)),
    collider: () => open('colliders'),
    waypoint: () => open('waypoints'),
  };
}

/** The selection without what lies on a locked or hidden layer; the same object when nothing drops out */
export function openPart(map: PmsMapData, selection: EditorSelection, layers: RenderLayerVisibility, locks: EditorLayerLocks): EditorSelection {
  // A damaged map can hold scenery on a level that does not exist: no lock covers it, and it must stay deletable
  const open = (layer: EditorLayer | undefined) => layer === undefined || isLayerOpen(layer, layers, locks);
  const next: EditorSelection = {
    polygons: open('polygons') ? selection.polygons : [],
    vertices: open('polygons') ? selection.vertices : [],
    props: selection.props.filter((i) => open(sceneryLayer(map.props[i]?.level ?? -1))),
    spawns: selection.spawns.filter((i) => open(spawnLayer(map.spawnpoints[i]?.team ?? -1))),
    colliders: open('colliders') ? selection.colliders : [],
    waypoints: open('waypoints') ? selection.waypoints : [],
  };
  const kinds = Object.keys(next) as Array<keyof EditorSelection>;
  return kinds.every((kind) => next[kind].length === selection[kind].length) ? selection : next;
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

export function layersOfSelection(map: PmsMapData, selection: EditorSelection): EditorLayer[] {
  return layersOf({
    polygons: selection.polygons.length ? selection.polygons : selection.vertices,
    props: selection.props.flatMap((i) => map.props[i] ?? []),
    spawns: selection.spawns.flatMap((i) => map.spawnpoints[i] ?? []),
    colliders: selection.colliders,
    waypoints: selection.waypoints,
  });
}

/** The layers on which an edit put, changed or removed something */
export function changedLayers(before: PmsMapData, after: PmsMapData): EditorLayer[] {
  const changed = <T,>(a: T[], b: T[]): T[] =>
    a === b ? [] : [...a.filter((item, i) => item !== b[i]), ...b.filter((item, i) => item !== a[i])];
  return layersOf({
    polygons: changed(before.polygons, after.polygons),
    props: changed(before.props, after.props),
    spawns: changed(before.spawnpoints, after.spawnpoints),
    colliders: changed(before.colliders, after.colliders),
    waypoints: changed(before.waypoints, after.waypoints),
  });
}
