import type { TunnelPoint } from '@shared/climbTunnel';
import { TunnelStroke } from './tunnelBlueprint';
import type { TunnelWorkspace } from './useTunnelWorkspace';

type Pointer = { worldX: number; worldY: number; clientX: number; clientY: number };

export type TunnelDrag =
  | { kind: 'tunnel_stroke'; stroke: TunnelStroke }
  | { kind: 'tunnel_knot'; knot: number; start: TunnelPoint; origin: TunnelPoint; zoom: number };

export function isTunnelDrag(drag: { kind: string } | null): drag is TunnelDrag {
  return drag?.kind === 'tunnel_stroke' || drag?.kind === 'tunnel_knot';
}

type Tunnel = Pick<TunnelWorkspace, 'method' | 'path' | 'project' | 'knotIndex' | 'point' | 'modified' | 'comparing' | 'selectKnot'>;

/** A press with the tunnel tool: takes the knot of the open project under the pointer, or begins or changes the drawn line */
export function pressTunnel(tunnel: Tunnel, info: Pointer & { zoom: number; altKey: boolean; shiftKey: boolean }): TunnelDrag | null {
  const { project, knotIndex, point } = tunnel;
  const clicked = { x: info.worldX, y: info.worldY };
  if (!project) {
    const stroke = TunnelStroke.begin(tunnel.method === 'draw' ? tunnel.path : [], clicked, { x: info.clientX, y: info.clientY }, 8 / info.zoom, info);
    return stroke && { kind: 'tunnel_stroke', stroke };
  }
  // The knot of the open section is drawn, and so taken, where its change has put it
  const placeOf = (knot: number) => (knot === knotIndex && point ? point : project.knots[knot]);
  let hit = -1, best = 12;
  for (let knot = 1; knot < project.knots.length - 1; knot++) {
    const { x, y } = placeOf(knot), distance = Math.hypot(x - clicked.x, y - clicked.y) * info.zoom;
    if (distance <= best) { best = distance; hit = knot; }
  }
  if (hit < 0 || (tunnel.modified && hit !== knotIndex)) return null;
  if (hit !== knotIndex) tunnel.selectKnot(hit);
  return tunnel.comparing ? null : { kind: 'tunnel_knot', knot: hit, start: clicked, origin: placeOf(hit), zoom: info.zoom };
}

/** The line, or the one knot, to show while the button is held; null when nothing changed */
export function dragTunnel(drag: TunnelDrag, info: Pointer & { zoom: number }): TunnelPoint[] | null {
  if (drag.kind === 'tunnel_knot') return [{ x: drag.origin.x + info.worldX - drag.start.x, y: drag.origin.y + info.worldY - drag.start.y }];
  const moved = drag.stroke.sample({ x: info.worldX, y: info.worldY }, { x: info.clientX, y: info.clientY }, 3 / info.zoom);
  return moved ? [...drag.stroke.points] : null;
}

/** The release: the knot moves only when it was dragged at least three pixels, the line is taken when it is one. */
export function dropTunnel(drag: TunnelDrag, info: Pointer, locked: boolean, tunnel: Pick<TunnelWorkspace, 'setSection' | 'setPath'>): void {
  if (drag.kind === 'tunnel_knot') {
    const dx = info.worldX - drag.start.x, dy = info.worldY - drag.start.y;
    if (!locked && Math.hypot(dx, dy) * drag.zoom >= 3) {
      tunnel.setSection(drag.knot, { point: { x: Math.round(drag.origin.x + dx), y: Math.round(drag.origin.y + dy) } });
    }
    return;
  }
  if (!locked) drag.stroke.sample({ x: info.worldX, y: info.worldY }, { x: info.clientX, y: info.clientY }, 0, true);
  const line = drag.stroke.finish(locked);
  if (line) tunnel.setPath(line);
}
