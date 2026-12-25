import type { FlagProblem } from '../flagCheck';
import { serializePms, soldatCrc32, type PmsMapData, type PmsWaypoint } from '../pmsParser';
import type { MapAiDetail, MapAiMode } from './api';

/** What was found out about the map of a drawing once it was made (checkDrawing.ts) */
export interface DrawingCheck {
  /** The level of polygons the map had */
  detail: MapAiDetail;
  /** What cannot be done on it. Missing where nothing can be said. */
  problems?: FlagProblem[];
  /** Starts that lead nowhere, by their place in the list, and where they stand instead: with the nearest one of their team */
  moved?: [index: number, x: number, y: number][];
  /** Points of the paths for bots */
  points: number;
}
export interface CheckedDrawing { check: DrawingCheck; waypoints: PmsWaypoint[] }

/** On a climb the search knows too little of what players can do, for the flags and for paths */
export const drawingChecked = (mode: MapAiMode) => mode !== 'climb';

export const movedStarts = (starts: PmsMapData['spawnpoints'], moved: DrawingCheck['moved']): PmsMapData['spawnpoints'] =>
  moved ? starts.map((start, i) => {
    const to = moved.find(([index]) => index === i);
    return to ? { ...start, x: to[1], y: to[2] } : start;
  }) : starts;

/** The map of a drawing with what the check made of it */
export function finishDrawing(map: PmsMapData, checked: CheckedDrawing | undefined, paths: boolean): PmsMapData {
  const moved = checked?.check.moved, waypoints = paths ? checked?.waypoints ?? [] : [];
  if (!moved && !waypoints.length) return map;
  const finished = { ...map, spawnpoints: movedStarts(map.spawnpoints, moved), waypoints };
  return { ...finished, crc32: soldatCrc32(serializePms(finished)) };
}
