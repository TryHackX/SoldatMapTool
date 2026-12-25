import { layBotPaths } from '../botPaths';
import { flagProblems } from '../flagCheck';
import type { PmsMapData } from '../pmsParser';
import type { MapAiDetail, MapAiMode } from './api';
import { movedStarts, type CheckedDrawing, type DrawingCheck } from './drawingCheck';

/** Can the map of a drawing be played through, which starts have to move for that, and which paths can bots take */
export function checkDrawing(map: PmsMapData, mode: MapAiMode, detail: MapAiDetail): CheckedDrawing {
  const found = flagProblems(map, mode), closed = found?.filter(({ what }) => what === 'start') ?? [], moved: NonNullable<DrawingCheck['moved']> = [];
  const stuck = ({ team, x, y }: { team: number; x: number; y: number }) => closed.some((at) => at.team === team && at.x === x && at.y === y);
  map.spawnpoints.forEach((start, index) => {
    if (!start.active || !stuck(start)) return;
    const others = map.spawnpoints.filter((other) => other.active && other.team === start.team && !stuck(other));
    const far = (other: (typeof others)[number]) => Math.hypot(other.x - start.x, other.y - start.y), { x, y } = others.reduce((a, b) => (far(b) < far(a) ? b : a));
    moved.push([index, x, y]);
  });
  const waypoints = layBotPaths({ ...map, spawnpoints: movedStarts(map.spawnpoints, moved) })?.waypoints ?? [];
  const problems = found?.filter(({ what }) => what !== 'start');
  return { check: { detail, ...(problems && { problems }), ...(moved.length && { moved }), points: waypoints.length }, waypoints };
}
