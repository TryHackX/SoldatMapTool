import { sceneryCorners } from '@shared/mapChanges';
import type { PmsMapData } from '@shared/pmsParser';
import { boxAround, markedAreas, NO_BOX, type Box, type ChangeMarks } from '../renderer/changeMarks';
import type { WorldFrame } from './stageCamera';

/** Changes close to one another are one stop as long as they fit into about what a player sees at once */
const LOOK_WIDTH = 640, LOOK_HEIGHT = 480, CLOSE = 40;
/** Around a flag, a collider or a waypoint */
const POINT = 16;
/** Two boxes of so much the same place are one change, however large: the terrain that went and the terrain that came */
const SAME_PLACE = 0.6;

function markedBoxes(map: PmsMapData, marks: ChangeMarks): Box[] {
  const boxes = [...new Set(markedAreas(map.polygons, marks).values())];
  for (const prop of map.props) if (marks.has(prop)) {
    const corners = sceneryCorners(prop);
    boxes.push([0, 2, 4, 6].reduce((box, i) => boxAround(box, corners[i], corners[i + 1]), NO_BOX));
  }
  for (const point of [...map.spawnpoints, ...map.colliders, ...map.waypoints]) if (marks.has(point)) {
    boxes.push(boxAround(boxAround(NO_BOX, point.x - POINT, point.y - POINT), point.x + POINT, point.y + POINT));
  }
  return boxes;
}

const union = (a: Box, b: Box): Box => boxAround(boxAround(a, b.left, b.top), b.right, b.bottom);
const size = ({ left, right, top, bottom }: Box) => Math.max(0, right - left) * Math.max(0, bottom - top);

function oneStop(a: Box, b: Box): boolean {
  if (a.left - b.right > CLOSE || b.left - a.right > CLOSE || a.top - b.bottom > CLOSE || b.top - a.bottom > CLOSE) return false;
  const both = union(a, b);
  if (both.right - both.left <= LOOK_WIDTH && both.bottom - both.top <= LOOK_HEIGHT) return true;
  const shared = size({ left: Math.max(a.left, b.left), right: Math.min(a.right, b.right), top: Math.max(a.top, b.top), bottom: Math.min(a.bottom, b.bottom) });
  return shared >= SAME_PLACE * (size(a) + size(b) - shared);
}

function joined(boxes: Box[]): Box[] {
  const stops: Box[] = [];
  for (const box of boxes) {
    const at = stops.findLastIndex((stop) => oneStop(stop, box));
    if (at < 0) stops.push(box);
    else stops[at] = union(stops[at], box);
  }
  return stops.length < boxes.length ? joined(stops) : stops;
}

/**
 * The places of the left map where something is marked on either map, from left to right. The frames put a place of the right
 * map where the left one has it.
 */
export function changeAreas(maps: { left: PmsMapData; right: PmsMapData }, marks: { left: ChangeMarks; right: ChangeMarks }, { left, right }: { left: WorldFrame; right: WorldFrame },
  mirrored: boolean): Box[] {
  const x = (n: number) => { const part = (n - right.left) / right.width; return left.left + (mirrored ? 1 - part : part) * left.width; };
  const y = (n: number) => left.top + (n - right.top) / right.height * left.height;
  const boxes = [...markedBoxes(maps.left, marks.left), ...markedBoxes(maps.right, marks.right).map((box) => boxAround(boxAround(NO_BOX, x(box.left), y(box.top)), x(box.right), y(box.bottom)))];
  return joined(boxes.sort((a, b) => a.left - b.left)).sort((a, b) => a.left + a.right - b.left - b.right || a.top - b.top);
}
