import type { PmsCollider, PmsMapData, PmsWaypoint } from '@shared/pmsParser';
import { toggleWaypointConnection } from './EditorDocument';

interface Point { x: number; y: number }

/** Each puts one new object at the end of its list. */
export function placeSpawn(map: PmsMapData, at: Point, team: number): PmsMapData {
  const spawn = { index: map.spawnpoints.length, active: true, x: Math.round(at.x), y: Math.round(at.y), team };
  return { ...map, spawnpoints: [...map.spawnpoints, spawn] };
}

export function placeCollider(map: PmsMapData, at: Point, diameter: number): PmsMapData {
  const collider: PmsCollider = { index: map.colliders.length, active: true, x: at.x, y: at.y, radius: diameter };
  return { ...map, colliders: [...map.colliders, collider] };
}

/** `from`: the waypoint that gets a connection to the new one */
export function placeWaypoint(map: PmsMapData, at: Point, { pathNum, action }: Pick<PmsWaypoint, 'pathNum' | 'action'>, from?: number): PmsMapData {
  const id = map.waypoints.length + 1; // waypoints are counted from 1
  const waypoint: PmsWaypoint = {
    index: id, active: true, id, x: Math.round(at.x), y: Math.round(at.y),
    left: false, right: false, up: false, down: false, jetpack: false, pathNum, action, connections: [],
  };
  const next = { ...map, waypoints: [...map.waypoints, waypoint] };
  return from === undefined ? next : toggleWaypointConnection(next, from, id - 1, false);
}
