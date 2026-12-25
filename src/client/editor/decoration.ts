/** "Decorate the map": what the Map AI proposes for the open map, and what of it is wanted. */
import type { EditorPrefabElementBundle } from '@shared/apiTypes';
import { editBothHalves } from '@shared/bothHalves';
import type { Decorated } from '@shared/mapgen/api';
import { imagePoint, type HalvesMirror } from '@shared/mirrorAxis';
import { computePropCorners, SOLDAT_MAP_LIMITS, type PmsMapData } from '@shared/pmsParser';
import { isSceneryEmptyAt } from '../renderer/seeThrough';
import type { RenderLayerVisibility } from '../renderer/types';
import { insertElementBundle } from './EditorDocument';
import { EditorSpatialIndex } from './spatialIndex';
import { DEFAULT_EDITOR_LOCKS } from './types';

export type PieceList = 'props' | 'colliders' | 'spawns';
export interface Proposal extends Decorated {
  seed: number;
  /** "Edit both halves" when it was made: it then holds what belongs on the left half. */
  mirror: HalvesMirror | null;
  /** `terrainKey` of the ground it was made for */
  terrain: string;
  /** The pieces that are not wanted, by `pieceKey` */
  out: ReadonlySet<string>;
}
/** A line of the list: all pieces with one picture, all colliders, or all kits */
export interface ProposalLine {
  key: string;
  list: PieceList;
  /** Name of the picture */
  file?: string;
  pieces: number[];
  /** How many of them can be taken, and how many are. A collider goes with its scenery. */
  there: number;
  taken: number;
}

const pieceKey = (list: PieceList, index: number) => list + index;
const samePicture = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
/** A collider without its scenery would stop bullets in the open air. */
const propIsOut = (p: Proposal, collider: number) => p.owners[collider] >= 0 && p.out.has(pieceKey('props', p.owners[collider]));
const isTaken = (p: Proposal, list: PieceList, index: number) => !p.out.has(pieceKey(list, index)) && !(list === 'colliders' && propIsOut(p, index));

export function linesOf(p: Proposal): ProposalLine[] {
  const line = (key: string, list: PieceList, pieces: number[], file?: string): ProposalLine[] => {
    const there = list === 'colliders' ? pieces.filter((i) => !propIsOut(p, i)) : pieces;
    return there.length ? [{ key, list, file, pieces, there: there.length, taken: there.filter((i) => isTaken(p, list, i)).length }] : [];
  };
  const pictures = new Map<string, number[]>();
  p.bundle.props.forEach(({ sceneryName }, i) => pictures.set(sceneryName, [...(pictures.get(sceneryName) ?? []), i]));
  return [
    ...[...pictures].sort(([, a], [, b]) => b.length - a.length).flatMap(([file, pieces]) => line(file, 'props', pieces, file)),
    ...line('colliders', 'colliders', p.bundle.colliders.map((_, i) => i)),
    ...line('kits', 'spawns', p.bundle.spawns.map((_, i) => i)),
  ];
}

const withPieces = (p: Proposal, list: PieceList, pieces: number[], wanted: boolean): Proposal => {
  const out = new Set(p.out);
  for (const i of pieces) if (wanted) out.delete(pieceKey(list, i)); else out.add(pieceKey(list, i));
  return { ...p, out };
};
/** The tick of a line: takes all of it out, or brings all of it back when something of it is missing. */
export const toggleLine = (p: Proposal, { list, pieces, there, taken }: ProposalLine) => withPieces(p, list, pieces, taken < there);
export const setPicture = (p: Proposal, file: string, wanted: boolean) =>
  withPieces(p, 'props', p.bundle.props.flatMap(({ sceneryName }, i) => (samePicture(sceneryName, file) ? [i] : [])), wanted);
export const togglePiece = (p: Proposal, { list, index }: { list: PieceList; index: number }) =>
  withPieces(p, list, [index], p.out.has(pieceKey(list, index)));

/** What is wanted of a proposal */
export function takenOf(p: Proposal): EditorPrefabElementBundle {
  const { props, colliders, spawns } = p.bundle;
  return {
    polygons: [], waypoints: [],
    props: props.filter((_, i) => isTaken(p, 'props', i)),
    colliders: colliders.filter((_, i) => isTaken(p, 'colliders', i)),
    spawns: spawns.filter((_, i) => isTaken(p, 'spawns', i)),
  };
}
export const piecesIn = ({ props, colliders, spawns }: Pick<EditorPrefabElementBundle, PieceList>) => props.length + colliders.length + spawns.length;

const NOWHERE = { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 };
/** Puts pieces where they say they belong. */
export const putOnMap = (map: PmsMapData, bundle: EditorPrefabElementBundle) => insertElementBundle(map, bundle, NOWHERE, 0, 0);

/** Whether the editor makes the other half when the proposal is taken: "Edit both halves" is still what it was. */
export const makesBothHalves = (p: Proposal, now: HalvesMirror | null) =>
  !!p.mirror && !!now && p.mirror.kind === now.kind && p.mirror.x === now.x && p.mirror.y === now.y;

/** The map as it will be when what is wanted is taken */
export function decorated(map: PmsMapData, p: Proposal, mirror: HalvesMirror | null): PmsMapData {
  const { nextMap } = putOnMap(map, takenOf(p));
  return (makesBothHalves(p, mirror) && editBothHalves(map, nextMap, mirror!)?.map) || nextMap;
}

/** The piece of a proposal a click means: what is seen there, then what was taken out. Colliders lie on their scenery and are
 * only looked for with `colliders`. */
export function pieceAt(p: Proposal, map: PmsMapData, at: { x: number; y: number }, zoom: number, layers: RenderLayerVisibility, colliders: boolean) {
  const alone = putOnMap({ ...map, polygons: [], props: [], spawnpoints: [], colliders: [], waypoints: [] }, { polygons: [], waypoints: [], ...p.bundle }).nextMap;
  const hits = new EditorSpatialIndex(alone).pickObjectsAtPoint(at.x, at.y, zoom, layers, DEFAULT_EDITOR_LOCKS).flatMap(({ kind, index }) => {
    const list = ({ prop: 'props', collider: 'colliders', spawn: 'spawns' } as Record<string, PieceList | undefined>)[kind];
    return list && (list === 'colliders') === colliders ? [{ list, index }] : [];
  });
  return hits.find(({ list, index }) => isTaken(p, list, index) && !(list === 'props' && isSceneryEmptyAt(alone, index, at.x, at.y, zoom, layers.preferClassicBmp)))
    ?? hits.find(({ list, index }) => p.out.has(pieceKey(list, index)));
}

type Corner = { x: number; y: number };
/** What is painted over the pieces, so that they can be told from what is on the map already */
export interface DecorationOutlines { frames: { corners: Corner[]; taken: boolean }[]; rings: (Corner & { radius?: number; taken: boolean })[] }
export function outlinesOf(p: Proposal, mirror: HalvesMirror | null): DecorationOutlines {
  const { props, colliders, spawns } = p.bundle, axis = makesBothHalves(p, mirror) ? mirror : null;
  const both = <T,>(shape: T, image: (axis: HalvesMirror) => T): T[] => (axis ? [shape, image(axis)] : [shape]);
  return {
    frames: props.flatMap((q, i) => {
      const c = computePropCorners(q.x, q.y, q.width, q.height, q.scaleX, q.scaleY, q.rotation), taken = isTaken(p, 'props', i);
      const corners = [0, 2, 4, 6].map((k) => ({ x: c[k], y: c[k + 1] }));
      return both(corners, (axis) => corners.map((corner) => imagePoint(axis, corner))).map((corners) => ({ corners, taken }));
    }),
    rings: [
      ...spawns.map((s, i): DecorationOutlines['rings'][number] => ({ x: s.x, y: s.y, taken: isTaken(p, 'spawns', i) })),
      ...colliders.flatMap((c, i) => (isTaken(p, 'colliders', i) || propIsOut(p, i) ? [] : [{ ...c, taken: false }])),
    ].flatMap((ring) => both(ring, (axis) => ({ ...ring, ...imagePoint(axis, ring) }))),
  };
}

/** How much more a map can take. With `mirror` every piece needs room for its mirror image too. */
export function roomOn(map: PmsMapData, mirror: HalvesMirror | null) {
  const room = (most: number, now: number, each = mirror ? 2 : 1) => Math.max(0, Math.floor((most - now) / each));
  return {
    sceneries: room(SOLDAT_MAP_LIMITS.maxProps, map.props.length),
    colliders: room(SOLDAT_MAP_LIMITS.maxColliders, map.colliders.length),
    pictures: room(SOLDAT_MAP_LIMITS.maxScenery, map.scenery.length, 1),
  };
}
