import { earClipTriangulate } from '@shared/pmsCompiler';
import { imagePoint, type MirrorAxis } from '@shared/mirrorAxis';
import { isHiddenByGroup } from '@shared/objectGroups';
import { computePropCorners, PmsBounds, PmsMapData, PmsPolygon } from '@shared/pmsParser';
import type { MapOverlay } from '@shared/mapOverlay';
import { OVERLAY_GRIPS, turnHandle } from './overlayHandles';
import { PICTURE_CORNERS, type PlacedPicture } from './placedPicture';
import { SoldierPlaytestState } from './soldierPlaytest';
import { HANDLE_HALF_PX, ROTATE_RADIUS_PX, transformGizmo } from './transformGizmo';
import type { tunnelGateAt } from '@shared/tunnelSectionGates';
import { t } from '../i18n';
import { sectionWidthMask } from './sectionWidthMask';
import type { TunnelTrialResult } from './tunnelTrial';
import type { PartOverlay } from './usePartRedraw';
import type { ReachOverlay } from './useReach';
import type { DecorationOutlines } from './decoration';
import {
  EditorSelection,
  EditorToolId,
  SelectionSummary,
  SmartGuideLine,
  SnapIndicator,
} from './types';

export interface EditorOverlayRenderState {
  activeTool: EditorToolId;
  selection: EditorSelection;
  selectionSummary: SelectionSummary;
  gridSize: number;
  showEditorGrid: boolean;
  cursorWorld: { x: number; y: number } | null;
  snapIndicator: SnapIndicator | null;
  smartGuides: SmartGuideLine[];
  marqueeBox: { x1: number; y1: number; x2: number; y2: number } | null;
  lassoPoints: Array<{ x: number; y: number }> | null;
  laserPoints: Array<{ x: number; y: number }> | null;
  laserPreview: PmsMapData['polygons'];
  /** Shifts the drawn line and its preview: an automatic tunnel stays in the middle of the view until it is inserted. */
  laserOffset?: Corner;
  draftPoints: Array<{ x: number; y: number }>;
  closedDraft?: boolean;
  closeLaser?: boolean;
  tunnelSection?: {
    knots: readonly {x:number;y:number}[];
    index: number;
    handle: {x:number;y:number};
    triangles: readonly PmsMapData['polygons'][number][];
    originalTriangles?: readonly PmsMapData['polygons'][number][];
    preview: boolean;
    invalid: boolean;
    gates?: readonly ReturnType<typeof tunnelGateAt>[];
  };
  /** The way of the simulated soldier through the tunnel, and where he stopped. */
  tunnelRun?: { trial: TunnelTrialResult; stop?: Corner };
  brushRadius: number | null;
  /** The axis the halves are mirrored about, while it is chosen and while both halves are edited */
  axis: MirrorAxis | null;
  /** Both halves are edited: what is being drawn is shown on the other half too */
  bothHalves: boolean;
  validationFocus: { x: number; y: number; radius?: number } | null;
  ghostBounds: PmsBounds | null;
  ghostPropQuad?: [number, number, number, number, number, number, number, number] | null;
  /** The picture to draw after: `picture` is missing while it stands behind the map, `free` shows its handles */
  overlay?: { place: MapOverlay; picture?: CanvasImageSource; free: boolean } | null;
  /** The picture that becomes polygons, with what it becomes; `place` says where a corner of them lies on the map */
  picture?: { picture: PlacedPicture; polygons: readonly PmsPolygon[]; place: (corner: Corner) => Corner } | null;
  playtest: SoldierPlaytestState | null;
  /** The group he works in, with the box around its objects */
  openGroup?: { name: string; bounds: PmsBounds } | null;
  /** Colours of the places soldiers get to, one pixel for each cell */
  reach?: ReachOverlay | null;
  /** What the Map AI proposes; the map that is shown holds the pieces themselves */
  decoration?: DecorationOutlines | null;
  /** The part of the map that is drawn again */
  part?: PartOverlay | null;
}

type Corner = { x: number; y: number };
/** The ticks that show where a polygon faces: on at most this many at once, and only where the polygon is this large */
const MAX_TICKED = 300;
const MIN_TICKED_PX = 20;

export function renderEditorOverlay(
  ctx: CanvasRenderingContext2D,
  canvasWidth: number,
  canvasHeight: number,
  map: PmsMapData,
  bounds: { left: number; right: number; top: number; bottom: number },
  state: EditorOverlayRenderState
): void {
  const worldW = bounds.right - bounds.left;
  const worldH = bounds.bottom - bounds.top;
  if (worldW <= 0 || worldH <= 0) return;

  const pxPerX = canvasWidth / worldW;
  const pxPerY = canvasHeight / worldH;
  const zoom = (pxPerX + pxPerY) * 0.5;
  const sx = (wx: number) => (wx - bounds.left) * pxPerX;
  const sy = (wy: number) => (wy - bounds.top) * pxPerY;
  const inView = (points: readonly Corner[]) => {
    let left = Infinity;
    let right = -Infinity;
    let top = Infinity;
    let bottom = -Infinity;
    for (const { x, y } of points) {
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
    return right >= bounds.left && left <= bounds.right && bottom >= bounds.top && top <= bounds.bottom;
  };
  /** Draws many shapes, twenty in a path: a path for each of thousands is slow, and one path for all of them even more */
  const inShortPaths = <T>(shapes: readonly T[], trace: (shape: T) => void, paint: () => void) => {
    for (let from = 0; from < shapes.length; from += 20) {
      ctx.beginPath();
      shapes.slice(from, from + 20).forEach(trace);
      paint();
    }
  };
  const strokeLines = (lines: ReadonlyArray<readonly [Corner, Corner]>) =>
    inShortPaths(lines, ([a, b]) => {
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
    }, () => ctx.stroke());
  /** Fills and outlines shapes given in world units. All turn the same way: opposite turns would leave holes where they overlap */
  const paintShapes = (shapes: ReadonlyArray<readonly Corner[]>) =>
    inShortPaths(shapes, (points) => {
      const [a, b, c] = points;
      const turned = (b.x - a.x) * (c.y - a.y) < (b.y - a.y) * (c.x - a.x);
      (turned ? [...points].reverse() : points).forEach((p, i) => (i ? ctx.lineTo(sx(p.x), sy(p.y)) : ctx.moveTo(sx(p.x), sy(p.y))));
      ctx.closePath();
    }, () => {
      ctx.fill();
      ctx.stroke();
    });

  ctx.save();

  // The picture to draw after. The grid and everything he draws lies over it
  if (state.overlay) {
    const { place, picture, free } = state.overlay, width = place.width * pxPerX, height = place.height * pxPerY;
    ctx.save();
    ctx.translate(sx(place.x), sy(place.y));
    ctx.rotate(place.angle * Math.PI / 180);
    if (picture) {
      ctx.globalAlpha = place.opacity;
      ctx.imageSmoothingQuality = 'medium';
      ctx.drawImage(picture, -width / 2, -height / 2, width, height);
      ctx.globalAlpha = 1;
    }
    // Where corners jump to: the ground itself often ends elsewhere than its shading
    if (place.snap && place.outline) {
      const { outline, home } = place, kx = width / home.width, ky = height / home.height;
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.6)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let i = 0; i < outline.length; i += 4) {
        ctx.moveTo(outline[i] * kx, outline[i + 1] * ky);
        ctx.lineTo(outline[i + 2] * kx, outline[i + 3] * ky);
      }
      ctx.stroke();
    }
    if (free) {
      const knob = turnHandle(place, zoom);
      ctx.strokeStyle = '#38bdf8';
      ctx.fillStyle = '#f8fafc';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(-width / 2, -height / 2, width, height);
      ctx.beginPath();
      ctx.moveTo(0, -height / 2);
      ctx.lineTo(0, knob.y * zoom);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, knob.y * zoom, HANDLE_HALF_PX + 1, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      for (const [kx, ky] of OVERLAY_GRIPS) {
        ctx.fillRect(kx * width / 2 - HANDLE_HALF_PX, ky * height / 2 - HANDLE_HALF_PX, HANDLE_HALF_PX * 2, HANDLE_HALF_PX * 2);
        ctx.strokeRect(kx * width / 2 - HANDLE_HALF_PX, ky * height / 2 - HANDLE_HALF_PX, HANDLE_HALF_PX * 2, HANDLE_HALF_PX * 2);
      }
    }
    ctx.restore();
  }

  // The places soldiers get to
  if (state.reach) {
    const { picture, left, top, width, height, from } = state.reach;
    if (picture) {
      ctx.save();
      ctx.globalAlpha = 0.35;
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(picture, sx(left), sy(top), width * pxPerX, height * pxPerY);
      ctx.restore();
    }
    if (from) {
      ctx.beginPath();
      ctx.arc(sx(from.x), sy(from.y), 8, 0, Math.PI * 2);
      ctx.strokeStyle = '#18181b';
      ctx.lineWidth = 5;
      ctx.stroke();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2.5;
      ctx.stroke();
    }
  }

  // 1. Fine Editor Snap Grid (when enabled and zoomed close enough so cells >= 9 px)
  if (state.showEditorGrid && state.gridSize > 0) {
    let step = state.gridSize;
    while (step * zoom < 9) step *= 2;
    const startX = Math.floor(bounds.left / step) * step;
    const endX = Math.ceil(bounds.right / step) * step;
    const startY = Math.floor(bounds.top / step) * step;
    const endY = Math.ceil(bounds.bottom / step) * step;

    ctx.strokeStyle = 'rgba(148, 163, 184, 0.11)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let gx = startX; gx <= endX; gx += step) {
      const px = Math.round(sx(gx)) + 0.5;
      ctx.moveTo(px, 0);
      ctx.lineTo(px, canvasHeight);
    }
    for (let gy = startY; gy <= endY; gy += step) {
      const py = Math.round(sy(gy)) + 0.5;
      ctx.moveTo(0, py);
      ctx.lineTo(canvasWidth, py);
    }
    ctx.stroke();
  }

  // 2. The axis of the two halves; a turn by 180° has a point, and the line that divides its halves is only faint
  if (state.axis) {
    const ax = sx(state.axis.x), ay = sy(state.axis.y), turned = state.axis.kind === 'turn';
    ctx.save();
    ctx.strokeStyle = 'rgba(244, 114, 182, 0.85)';
    ctx.lineWidth = 1.5;
    if (turned) {
      ctx.beginPath();
      ctx.arc(ax, ay, 9, 0, Math.PI * 2);
      ctx.moveTo(ax - 14, ay);
      ctx.lineTo(ax + 14, ay);
      ctx.stroke();
      ctx.globalAlpha = 0.45;
    }
    ctx.setLineDash([8, 5]);
    ctx.beginPath();
    ctx.moveTo(state.axis.kind === 'level' ? 0 : ax, state.axis.kind === 'level' ? ay : 0);
    ctx.lineTo(state.axis.kind === 'level' ? canvasWidth : ax, state.axis.kind === 'level' ? ay : canvasHeight);
    ctx.stroke();
    ctx.restore();
  }

  // 3. Vertex dots in vertex-centric tools (Vertex, Color Brush, UV, Light)
  const showAllVertices =
    state.activeTool === 'vertex' ||
    state.activeTool === 'color_brush' ||
    state.activeTool === 'uv' ||
    state.activeTool === 'light';

  if (showAllVertices) {
    // Triangles share corners and sides: each place gets one square and one line
    const corners = new Map<number, number>();
    const squares: Corner[] = [];
    const cornerAt = (v: Corner) => {
      const at = { x: sx(v.x), y: sy(v.y) };
      const place = Math.round(at.y) * 1e7 + Math.round(at.x);
      let corner = corners.get(place);
      if (corner === undefined) {
        corners.set(place, (corner = squares.length));
        squares.push(at);
      }
      return corner;
    };
    const known = new Set<number>();
    const sides: Array<[Corner, Corner]> = [];
    for (const poly of map.polygons) {
      const { vertices } = poly;
      if (!inView(vertices) || isHiddenByGroup(map, poly)) continue;
      const ids = vertices.map(cornerAt);
      for (let e = 0; e < 3; e++) {
        const a = ids[e];
        const b = ids[(e + 1) % 3];
        const side = Math.min(a, b) * 65536 + Math.max(a, b);
        if (known.has(side)) continue;
        known.add(side);
        sides.push([squares[a], squares[b]]);
      }
    }
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.28)';
    ctx.lineWidth = 1;
    strokeLines(sides);
    ctx.fillStyle = 'rgba(226, 232, 240, 0.85)';
    for (const { x, y } of squares) {
      if (x >= 0 && x <= canvasWidth && y >= 0 && y <= canvasHeight) ctx.fillRect(x - 2.5, y - 2.5, 5, 5);
    }
  }

  // 3b. The open group
  if (state.openGroup) {
    const { name, bounds: box } = state.openGroup, margin = 10;
    const left = sx(box.left) - margin, top = sy(box.top) - margin;
    ctx.save();
    ctx.strokeStyle = '#fbbf24';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([6, 4]);
    ctx.strokeRect(left, top, box.width * pxPerX + 2 * margin, box.height * pxPerY + 2 * margin);
    ctx.font = '600 12px system-ui, sans-serif';
    ctx.textBaseline = 'bottom';
    ctx.fillStyle = '#fbbf24';
    ctx.fillText(name, Math.max(4, left), Math.max(16, top - 4));
    ctx.restore();
  }

  // 4. Selected Polygons
  if (state.selection.polygons.length > 0) {
    ctx.fillStyle = 'rgba(16, 185, 129, 0.16)';
    ctx.strokeStyle = '#34d399';
    ctx.lineWidth = 2;
    const shown = state.selection.polygons.map((idx) => map.polygons[idx]).filter((poly) => poly && inView(poly.vertices));
    paintShapes(shown.map((poly) => poly.vertices));

    // Edge normal ticks, so winding / bounciness direction is unmistakable. In a crowd of triangles nobody can read them
    const ticks: Array<[Corner, Corner]> = [];
    for (const poly of shown.length <= MAX_TICKED ? shown : []) {
      const xs = poly.vertices.map((v) => v.x);
      const ys = poly.vertices.map((v) => v.y);
      if (Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) * zoom < MIN_TICKED_PX) continue;
      for (let e = 0; e < 3; e++) {
        const va = poly.vertices[e];
        const vb = poly.vertices[(e + 1) % 3];
        const x = sx((va.x + vb.x) * 0.5);
        const y = sy((va.y + vb.y) * 0.5);
        const n = poly.normals[e];
        const nLen = Math.hypot(n.x, n.y) || 1;
        // Outward direction is -normal
        ticks.push([{ x, y }, { x: x + (-n.x / nLen) * 9, y: y + (-n.y / nLen) * 9 }]);
      }
    }
    strokeLines(ticks);
  }

  // 5. Selected Vertices
  if (state.selection.vertices.length > 0) {
    ctx.fillStyle = '#fbbf24';
    ctx.strokeStyle = '#09090b';
    ctx.lineWidth = 1.5;
    for (const vr of state.selection.vertices) {
      const v = map.polygons[vr.polyIndex]?.vertices[vr.vertexIndex];
      if (!v) continue;
      const px = sx(v.x);
      const py = sy(v.y);
      ctx.fillRect(px - 4.5, py - 4.5, 9, 9);
      ctx.strokeRect(px - 4.5, py - 4.5, 9, 9);
    }
  }

  // 6. Selected Props
  if (state.selection.props.length > 0) {
    ctx.strokeStyle = '#38bdf8';
    ctx.fillStyle = 'rgba(56, 189, 248, 0.10)';
    ctx.lineWidth = 2;
    const shapes: Corner[][] = [];
    for (const idx of state.selection.props) {
      const p = map.props[idx];
      if (!p) continue;
      const w = p.width !== 0 ? p.width : 64;
      const h = p.height !== 0 ? p.height : 64;
      const c = computePropCorners(p.x, p.y, w, h, p.scaleX, p.scaleY, p.rotation);
      const corners = [0, 2, 4, 6].map((i) => ({ x: c[i], y: c[i + 1] }));
      if (inView(corners)) shapes.push(corners);
    }
    paintShapes(shapes);
  }

  // 7. Selected Spawns
  if (state.selection.spawns.length > 0) {
    ctx.strokeStyle = '#34d399';
    ctx.lineWidth = 2.5;
    for (const idx of state.selection.spawns) {
      const sp = map.spawnpoints[idx];
      if (!sp) continue;
      ctx.beginPath();
      ctx.arc(sx(sp.x), sy(sp.y), 13, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  // 8. Selected Colliders (their size d/2 and the ring at d/1.7 that stops bullets)
  if (state.selection.colliders.length > 0) {
    for (const idx of state.selection.colliders) {
      const col = map.colliders[idx];
      if (!col) continue;
      const cx = sx(col.x);
      const cy = sy(col.y);
      const playerR = Math.max(2, Math.abs(col.radius) * 0.5) * zoom;
      const bulletR = Math.max(2, Math.abs(col.radius) / 1.7) * zoom;

      ctx.strokeStyle = '#fb7185';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(cx, cy, playerR, 0, Math.PI * 2);
      ctx.stroke();

      ctx.save();
      ctx.strokeStyle = 'rgba(251, 191, 36, 0.75)';
      ctx.lineWidth = 1.25;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.arc(cx, cy, bulletR, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
  }

  // 9. Selected Waypoints
  if (state.selection.waypoints.length > 0) {
    ctx.strokeStyle = '#facc15';
    ctx.lineWidth = 2.5;
    for (const idx of state.selection.waypoints) {
      const wp = map.waypoints[idx];
      if (!wp) continue;
      const wxScreen = sx(wp.x);
      const wyScreen = sy(wp.y);
      ctx.beginPath();
      ctx.arc(wxScreen, wyScreen, 11, 0, Math.PI * 2);
      ctx.stroke();

      for (const connOneBased of wp.connections) {
        const target = map.waypoints[connOneBased - 1];
        if (!target) continue;
        ctx.beginPath();
        ctx.moveTo(wxScreen, wyScreen);
        ctx.lineTo(sx(target.x), sy(target.y));
        ctx.stroke();
      }
    }
  }

  // 10. Transform Gizmo (in Select / Lasso / Vertex / Scenery tools)
  const gizmo =
    state.activeTool === 'select' ||
    state.activeTool === 'lasso' ||
    state.activeTool === 'vertex' ||
    state.activeTool === 'scenery'
      ? transformGizmo(map, state.selection, state.selectionSummary.bounds, zoom)
      : null;

  if (gizmo) {
    const single = gizmo.singleProp;
    const cx = sx(gizmo.center.x);
    const cy = sy(gizmo.center.y);

    if (gizmo.rotate) {
      ctx.save();
      ctx.strokeStyle = single ? 'rgba(56, 189, 248, 0.95)' : 'rgba(52, 211, 153, 0.9)';
      ctx.lineWidth = single ? 1.5 : 1.25;
      ctx.setLineDash([5, 3]);
      ctx.beginPath();
      gizmo.box.forEach((p, i) => (i ? ctx.lineTo(sx(p.x), sy(p.y)) : ctx.moveTo(sx(p.x), sy(p.y))));
      ctx.closePath();
      ctx.stroke();
      ctx.restore();

      // Rotate stem & circle
      const rotX = sx(gizmo.rotate.x);
      const rotY = sy(gizmo.rotate.y);
      ctx.strokeStyle = single ? '#38bdf8' : '#34d399';
      ctx.lineWidth = single ? 1.75 : 1.5;
      ctx.beginPath();
      ctx.moveTo(sx(gizmo.topMid.x), sy(gizmo.topMid.y));
      ctx.lineTo(rotX, rotY);
      ctx.stroke();

      ctx.fillStyle = single ? '#0ea5e9' : '#10b981';
      ctx.strokeStyle = '#09090b';
      ctx.beginPath();
      ctx.arc(rotX, rotY, ROTATE_RADIUS_PX, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    for (const [kind, wx, wy] of gizmo.handles) {
      const hx = sx(wx);
      const hy = sy(wy);
      ctx.fillStyle = kind === 'collider_rim' ? '#fb7185' : '#f8fafc';
      ctx.strokeStyle = single ? '#0284c7' : '#09090b';
      ctx.lineWidth = single ? 1.6 : 1.5;
      ctx.beginPath();
      if (kind === 'collider_rim') ctx.arc(hx, hy, 5.5, 0, Math.PI * 2);
      else ctx.rect(hx - HANDLE_HALF_PX, hy - HANDLE_HALF_PX, HANDLE_HALF_PX * 2, HANDLE_HALF_PX * 2);
      ctx.fill();
      ctx.stroke();
    }

    // Center move crosshair
    ctx.strokeStyle = single ? '#38bdf8' : '#34d399';
    ctx.lineWidth = 1.75;
    ctx.beginPath();
    ctx.arc(cx, cy, 5, 0, Math.PI * 2);
    ctx.moveTo(cx - 8, cy);
    ctx.lineTo(cx + 8, cy);
    ctx.moveTo(cx, cy - 8);
    ctx.lineTo(cx, cy + 8);
    ctx.stroke();
  }

  // 11. Smart Alignment Guides
  if (state.smartGuides.length > 0) {
    ctx.save();
    ctx.strokeStyle = 'rgba(244, 114, 182, 0.9)';
    ctx.lineWidth = 1.25;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    for (const g of state.smartGuides) {
      if (g.axis === 'x') {
        const px = sx(g.coord);
        ctx.moveTo(px, sy(g.from) - 24);
        ctx.lineTo(px, sy(g.to) + 24);
      } else {
        const py = sy(g.coord);
        ctx.moveTo(sx(g.from) - 24, py);
        ctx.lineTo(sx(g.to) + 24, py);
      }
    }
    ctx.stroke();
    ctx.restore();
  }

  // 12. Polygon Creation Draft Preview
  if (state.draftPoints.length > 0) {
    const pts = state.cursorWorld && !state.closedDraft
      ? [...state.draftPoints, state.cursorWorld]
      : state.draftPoints;

    ctx.save();
    ctx.fillStyle = 'rgba(16, 185, 129, 0.22)';
    ctx.strokeStyle = '#34d399';
    ctx.lineWidth = 1.75;

    if (state.activeTool === 'poly_shape' && pts.length >= 3) {
      const tris = earClipTriangulate(pts);
      for (const [a, b, c] of tris) {
        ctx.beginPath();
        ctx.moveTo(sx(a.x), sy(a.y));
        ctx.lineTo(sx(b.x), sy(b.y));
        ctx.lineTo(sx(c.x), sy(c.y));
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = 'rgba(52, 211, 153, 0.45)';
        ctx.stroke();
      }
      ctx.strokeStyle = '#34d399';
      ctx.beginPath();
      ctx.moveTo(sx(pts[0].x), sy(pts[0].y));
      for (let i = 1; i < pts.length; i++) ctx.lineTo(sx(pts[i].x), sy(pts[i].y));
      ctx.closePath();
      ctx.stroke();
    } else if (
      (state.activeTool === 'poly_tri' ||
        state.activeTool === 'poly_strip' ||
        state.activeTool === 'poly_fan') &&
      pts.length >= 2
    ) {
      if (pts.length >= 3) {
        const a = pts[pts.length - 3];
        const b = pts[pts.length - 2];
        const c = pts[pts.length - 1];
        ctx.beginPath();
        ctx.moveTo(sx(a.x), sy(a.y));
        ctx.lineTo(sx(b.x), sy(b.y));
        ctx.lineTo(sx(c.x), sy(c.y));
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      } else {
        ctx.beginPath();
        ctx.moveTo(sx(pts[0].x), sy(pts[0].y));
        ctx.lineTo(sx(pts[1].x), sy(pts[1].y));
        ctx.stroke();
      }
    } else if (pts.length === 2) {
      ctx.beginPath();
      ctx.moveTo(sx(pts[0].x), sy(pts[0].y));
      ctx.lineTo(sx(pts[1].x), sy(pts[1].y));
      ctx.stroke();
    }

    ctx.fillStyle = '#34d399';
    for (const p of state.draftPoints) {
      ctx.beginPath();
      ctx.arc(sx(p.x), sy(p.y), 4.5, 0, Math.PI * 2);
      ctx.fill();
    }
    if (state.bothHalves && state.axis) {
      const images = pts.map((p) => imagePoint(state.axis!, p));
      ctx.globalAlpha = 0.5;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      images.forEach((p, i) => (i ? ctx.lineTo(sx(p.x), sy(p.y)) : ctx.moveTo(sx(p.x), sy(p.y))));
      if (images.length > 2) ctx.closePath();
      ctx.stroke();
    }
    ctx.restore();
  }

  // 13. Brush / Light Radius Circle
  if (state.brushRadius && state.cursorWorld) {
    ctx.save();
    ctx.strokeStyle =
      state.activeTool === 'light' ? 'rgba(250, 204, 21, 0.85)' : 'rgba(56, 189, 248, 0.85)';
    ctx.fillStyle =
      state.activeTool === 'light' ? 'rgba(250, 204, 21, 0.08)' : 'rgba(56, 189, 248, 0.08)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(
      sx(state.cursorWorld.x),
      sy(state.cursorWorld.y),
      Math.max(4, state.brushRadius * zoom),
      0,
      Math.PI * 2
    );
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  // 14. Ghost Stamp Bounds / Oriented Scenery Quad (Scenery / Prefab placement preview)
  if (state.ghostPropQuad) {
    const q = state.ghostPropQuad;
    ctx.save();
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.9)';
    ctx.fillStyle = 'rgba(56, 189, 248, 0.12)';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([5, 3]);
    ctx.beginPath();
    ctx.moveTo(sx(q[0]), sy(q[1]));
    ctx.lineTo(sx(q[2]), sy(q[3]));
    ctx.lineTo(sx(q[4]), sy(q[5]));
    ctx.lineTo(sx(q[6]), sy(q[7]));
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  } else if (state.ghostBounds) {
    const gb = state.ghostBounds;
    ctx.save();
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.85)';
    ctx.fillStyle = 'rgba(56, 189, 248, 0.12)';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([5, 3]);
    const gx = sx(gb.left);
    const gy = sy(gb.top);
    const gw = gb.width * pxPerX;
    const gh = gb.height * pxPerY;
    ctx.fillRect(gx, gy, gw, gh);
    ctx.strokeRect(gx, gy, gw, gh);
    ctx.restore();
  }

  // 14a. The pieces of a proposal, and faintly those that were taken out
  if (state.decoration) {
    ctx.save();
    ctx.lineWidth = 1;
    for (const taken of [false, true]) {
      ctx.strokeStyle = taken ? 'rgba(232, 121, 249, 0.65)' : 'rgba(212, 212, 216, 0.55)';
      ctx.setLineDash(taken ? [] : [3, 4]);
      inShortPaths(state.decoration.frames.filter((frame) => frame.taken === taken && inView(frame.corners)), ({ corners }) => {
        corners.forEach((p, i) => (i ? ctx.lineTo(sx(p.x), sy(p.y)) : ctx.moveTo(sx(p.x), sy(p.y))));
        ctx.closePath();
      }, () => ctx.stroke());
      for (const ring of state.decoration.rings) {
        if (ring.taken !== taken || !inView([ring])) continue;
        ctx.beginPath();
        ctx.arc(sx(ring.x), sy(ring.y), ring.radius ? ring.radius * zoom : 13, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  // 14b. The part that is drawn again
  if (state.part) {
    const { outline, image, frame, faint, closed } = state.part;
    ctx.save();
    ctx.lineWidth = faint ? 1 : 1.75;
    ctx.setLineDash([7, 4]);
    for (const [ring, alpha] of [[outline, faint ? 0.35 : 1], [image, faint ? 0.2 : 0.45]] as const) {
      if (!ring) continue;
      ctx.strokeStyle = `rgba(250, 204, 21, ${alpha})`;
      ctx.beginPath();
      ring.forEach((p, i) => (i ? ctx.lineTo(sx(p.x), sy(p.y)) : ctx.moveTo(sx(p.x), sy(p.y))));
      if (closed) ctx.closePath();
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.fillStyle = '#facc15';
    if (frame) for (const [cx, cy] of PICTURE_CORNERS) ctx.fillRect(sx(frame.x + cx * frame.width / 2) - 4, sy(frame.y + cy * frame.height / 2) - 4, 8, 8);
    ctx.restore();
  }

  // 14c. The picture that becomes polygons
  if (state.picture) {
    const { picture, polygons, place } = state.picture;
    const left = sx(picture.x - picture.width / 2), top = sy(picture.y - picture.height / 2);
    const width = picture.width * pxPerX, height = picture.height * pxPerY;
    ctx.save();
    ctx.globalAlpha = 0.3;
    ctx.drawImage(picture.source.canvas, left, top, width, height);
    ctx.globalAlpha = 1;
    ctx.lineWidth = 0.75;
    ctx.strokeStyle = 'rgba(52, 211, 153, 0.8)';
    for (const { vertices } of polygons) {
      const [a, b, c] = vertices.map((corner) => { const at = place(corner); return { x: sx(at.x), y: sy(at.y) }; });
      const { r, g, b: blue } = vertices[0].color;
      ctx.fillStyle = `rgba(${r}, ${g}, ${blue}, 0.7)`;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.lineTo(c.x, c.y);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 1.5;
    ctx.setLineDash(picture.set ? [] : [5, 3]);
    ctx.strokeRect(left, top, width, height);
    ctx.setLineDash([]);
    ctx.fillStyle = '#f8fafc';
    if (picture.set) for (const [cx, cy] of PICTURE_CORNERS) {
      const x = left + (cx + 1) / 2 * width, y = top + (cy + 1) / 2 * height;
      ctx.fillRect(x - HANDLE_HALF_PX, y - HANDLE_HALF_PX, HANDLE_HALF_PX * 2, HANDLE_HALF_PX * 2);
      ctx.strokeRect(x - HANDLE_HALF_PX, y - HANDLE_HALF_PX, HANDLE_HALF_PX * 2, HANDLE_HALF_PX * 2);
    }
    ctx.restore();
  }

  // 15. Box Marquee Selection
  if (state.marqueeBox) {
    const mx1 = sx(Math.min(state.marqueeBox.x1, state.marqueeBox.x2));
    const my1 = sy(Math.min(state.marqueeBox.y1, state.marqueeBox.y2));
    const mx2 = sx(Math.max(state.marqueeBox.x1, state.marqueeBox.x2));
    const my2 = sy(Math.max(state.marqueeBox.y1, state.marqueeBox.y2));
    ctx.save();
    ctx.fillStyle = 'rgba(56, 189, 248, 0.14)';
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([5, 3]);
    ctx.fillRect(mx1, my1, mx2 - mx1, my2 - my1);
    ctx.strokeRect(mx1, my1, mx2 - mx1, my2 - my1);
    ctx.restore();
  }

  // 16. Lasso Selection Contour
  if (state.lassoPoints && state.lassoPoints.length >= 2) {
    ctx.save();
    ctx.fillStyle = 'rgba(56, 189, 248, 0.14)';
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(sx(state.lassoPoints[0].x), sy(state.lassoPoints[0].y));
    for (let i = 1; i < state.lassoPoints.length; i++) {
      ctx.lineTo(sx(state.lassoPoints[i].x), sy(state.lassoPoints[i].y));
    }
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  // 16b. Laser Polygon Drawing Beam & Triangulation Preview
  if (state.laserPoints && state.laserPoints.length >= 2) {
    ctx.save();
    const tunnel=state.activeTool==='climb_tunnel';
    const {x:dx,y:dy}=state.laserOffset ?? {x:0,y:0};
    const lx=(x:number)=>sx(x+dx), ly=(y:number)=>sy(y+dy);
    if (state.laserPreview.length) {
      ctx.fillStyle = 'rgba(244, 63, 94, 0.18)';
      ctx.strokeStyle = 'rgba(251, 113, 133, 0.45)';
      ctx.lineWidth = 1;
      for (const { vertices: [a, b, c] } of state.laserPreview) {
        if (tunnel) ctx.fillStyle=`rgba(${a.color.r},${a.color.g},${a.color.b},0.85)`;
        ctx.beginPath();
        ctx.moveTo(lx(a.x), ly(a.y));
        ctx.lineTo(lx(b.x), ly(b.y));
        ctx.lineTo(lx(c.x), ly(c.y));
        ctx.closePath();
        ctx.fill();
        if (!tunnel) ctx.stroke();
      }
    }

    // Outer laser glow + core beam
    ctx.strokeStyle = tunnel ? 'rgba(15,23,42,.45)' : 'rgba(244, 63, 94, 0.38)';
    ctx.lineWidth = 6;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(lx(state.laserPoints[0].x), ly(state.laserPoints[0].y));
    for (let i = 1; i < state.laserPoints.length; i++) {
      ctx.lineTo(lx(state.laserPoints[i].x), ly(state.laserPoints[i].y));
    }
    if (!tunnel && state.closeLaser) ctx.closePath();
    ctx.stroke();
    ctx.strokeStyle = tunnel ? '#67e8f9' : '#fb7185';
    ctx.lineWidth = tunnel ? 1.5 : 2;
    if(tunnel) ctx.setLineDash([6,4]);
    ctx.stroke();
    if(tunnel && !state.laserOffset && state.laserPoints.length<150) {
      ctx.setLineDash([]);
      ctx.fillStyle='#0f172a';
      for(const p of state.laserPoints) {
        ctx.beginPath();
        ctx.arc(lx(p.x),ly(p.y),3,0,Math.PI*2);
        ctx.fill();
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  if (state.tunnelSection) {
    const {knots,index,handle,triangles,originalTriangles,preview,invalid}=state.tunnelSection;
    ctx.save();
    if (originalTriangles) {
      const mask = sectionWidthMask(map, originalTriangles, triangles);
      if (mask) {
        ctx.globalAlpha = 0.88;
        ctx.drawImage(mask.canvas, sx(mask.left), sy(mask.top), (mask.right-mask.left)*pxPerX, (mask.bottom-mask.top)*pxPerY);
        ctx.globalAlpha = 1;
      }
    } else {
      ctx.fillStyle=invalid ? 'rgba(251,113,133,.2)' : preview ? 'rgba(110,231,183,.36)' : 'rgba(103,232,249,.16)';
      ctx.beginPath();
      for (const {vertices:[a,b,c]} of triangles) {
        ctx.moveTo(sx(a.x),sy(a.y)); ctx.lineTo(sx(b.x),sy(b.y)); ctx.lineTo(sx(c.x),sy(c.y)); ctx.closePath();
      }
      ctx.fill();
    }
    const at=(i:number)=>i===index ? handle : knots[i];
    ctx.strokeStyle='rgba(165,243,252,.8)';
    ctx.lineWidth=1;
    ctx.setLineDash([4,4]);
    ctx.beginPath();
    knots.forEach((_,i)=>{const p=at(i); if (i) ctx.lineTo(sx(p.x),sy(p.y)); else ctx.moveTo(sx(p.x),sy(p.y));});
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.strokeStyle=invalid ? '#fb7185' : '#67e8f9';
    ctx.lineWidth=2;
    ctx.beginPath();
    for (let i=index-1;i<=index+1;i++) {
      const p=at(i);
      if (i===index-1) ctx.moveTo(sx(p.x),sy(p.y)); else ctx.lineTo(sx(p.x),sy(p.y));
    }
    ctx.stroke();
    knots.forEach((_,i)=>{
      const p=at(i);
      ctx.beginPath();
      ctx.arc(sx(p.x),sy(p.y),i===index ? 6 : 3.5,0,Math.PI*2);
      ctx.fillStyle=i===index?'#fef3c7':i===0||i===knots.length-1?'#64748b':'#155e75';
      ctx.fill();ctx.stroke();
    });
    state.tunnelSection.gates?.forEach(({center,tangent}, i) => {
      const x = sx(center.x), y = sy(center.y);
      const dx = tangent.x * pxPerX, dy = tangent.y * pxPerY;
      const length = Math.hypot(dx,dy) || 1;
      const nx = -dy / length * 12, ny = dx / length * 12;
      const colour = i === 0 ? '#a7f3d0' : '#fde68a';
      ctx.beginPath();
      ctx.moveTo(x-nx,y-ny); ctx.lineTo(x+nx,y+ny);
      ctx.strokeStyle = '#18181b'; ctx.lineWidth = 5; ctx.stroke();
      ctx.strokeStyle = colour; ctx.lineWidth = 2.5; ctx.stroke();
      const label = i === 0 ? t('section_entrance') : t('section_exit');
      ctx.font = '600 11px system-ui';
      ctx.textAlign = 'center';
      ctx.lineWidth = 3;
      ctx.strokeStyle = '#18181b';
      ctx.strokeText(label,x,y-17);
      ctx.fillStyle = colour; ctx.fillText(label,x,y-17);
    });
    ctx.restore();
  }

  if (state.tunnelRun) {
    const { trial, stop } = state.tunnelRun, by = state.laserOffset ?? { x: 0, y: 0 };
    ctx.save();
    ctx.lineJoin = 'round';
    ctx.beginPath();
    trial.trace.forEach((p, i) => i ? ctx.lineTo(sx(p.x + by.x), sy(p.y + by.y)) : ctx.moveTo(sx(p.x + by.x), sy(p.y + by.y)));
    ctx.strokeStyle = '#18181b'; ctx.lineWidth = 4.5; ctx.stroke();
    ctx.strokeStyle = trial.reached ? '#a7f3d0' : '#ffcf86'; ctx.lineWidth = 2.5; ctx.stroke();
    if (stop) {
      const x = sx(stop.x + by.x), y = sy(stop.y + by.y);
      ctx.beginPath(); ctx.arc(x, y, 8, 0, Math.PI * 2);
      ctx.strokeStyle = '#18181b'; ctx.lineWidth = 5; ctx.stroke();
      ctx.strokeStyle = '#fbbf24'; ctx.lineWidth = 2.5; ctx.stroke();
      ctx.fillStyle = '#fbbf24'; ctx.fillRect(x - 2, y - 2, 4, 4);
    }
    ctx.restore();
  }

  // 16c. Live Soldier Physics & Jetpack Playtest Overlay
  if (state.playtest && state.playtest.active) {
    const pt = state.playtest;
    ctx.save();

    // Trajectory trail (pt.x, pt.y is body center)
    if (pt.trail.length >= 2) {
      ctx.strokeStyle = 'rgba(52, 211, 153, 0.5)';
      ctx.lineWidth = 1.75;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(sx(pt.trail[0].x), sy(pt.trail[0].y));
      for (let i = 1; i < pt.trail.length; i++) {
        ctx.lineTo(sx(pt.trail[i].x), sy(pt.trail[i].y));
      }
      ctx.stroke();
      ctx.setLineDash([]);
    }

    const halfBodyWorld = pt.crouching ? 4.75 : 7;
    const footX = sx(pt.x);
    const footY = sy(pt.y + halfBodyWorld);
    const bodyH = halfBodyWorld * 2 * pxPerY;
    const halfW = Math.max(3, 3.5 * pxPerX);
    const headR = Math.max(2.5, 2.8 * zoom);

    // Jetpack flame plume
    if (pt.jetpacking && pt.jetFuel > 0) {
      ctx.fillStyle = 'rgba(251, 146, 60, 0.88)';
      ctx.beginPath();
      ctx.moveTo(footX - halfW * 0.7, footY);
      ctx.lineTo(footX + halfW * 0.7, footY);
      ctx.lineTo(footX - pt.facing * halfW * 0.4, footY + Math.max(8, 13 * zoom));
      ctx.closePath();
      ctx.fill();
    }

    // Hazard / Regen aura
    if (pt.hazardState !== 'none') {
      ctx.strokeStyle =
        pt.hazardState === 'regen'
          ? '#34d399'
          : pt.hazardState === 'hurts'
          ? '#fb923c'
          : '#ef4444';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(footX, footY - bodyH * 0.5, Math.max(12, 11 * zoom), 0, Math.PI * 2);
      ctx.stroke();
    }

    // Soldier capsule body (Alpha red / Bravo blue)
    const teamFill =
      pt.team === 1
        ? '#f43f5e'
        : pt.team === 2
        ? '#38bdf8'
        : pt.team === 3
        ? '#facc15'
        : '#34d399';
    ctx.fillStyle = teamFill;
    ctx.strokeStyle = '#09090b';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(footX - halfW, footY - bodyH, halfW * 2, bodyH, Math.min(halfW, 6));
    ctx.fill();
    ctx.stroke();

    // Head & aim direction tick
    ctx.fillStyle = '#fde68a';
    ctx.beginPath();
    ctx.arc(footX, footY - bodyH - headR * 0.75, headR, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Flag banner when carrying flag
    if (pt.carryingFlag) {
      ctx.strokeStyle = '#f8fafc';
      ctx.fillStyle = pt.team === 1 ? '#38bdf8' : '#f43f5e';
      ctx.beginPath();
      ctx.moveTo(footX - pt.facing * halfW, footY - bodyH * 0.6);
      ctx.lineTo(footX - pt.facing * halfW, footY - bodyH - 12);
      ctx.stroke();
      ctx.fillRect(footX - pt.facing * halfW, footY - bodyH - 12, -pt.facing * 9, 6);
    }

    // Overhead Jetpack fuel bar
    if (pt.maxJetFuel > 0) {
      const barW = 28;
      const barH = 4;
      const bx = footX - barW * 0.5;
      const by = footY - bodyH - headR * 2 - 9;
      const pct = Math.max(0, Math.min(1, pt.jetFuel / pt.maxJetFuel));
      ctx.fillStyle = 'rgba(9, 9, 11, 0.8)';
      ctx.fillRect(bx - 1, by - 1, barW + 2, barH + 2);
      ctx.fillStyle = pct > 0.25 ? '#38bdf8' : '#fb923c';
      ctx.fillRect(bx, by, barW * pct, barH);
    }

    ctx.restore();
  }

  // 17. Snap Indicator
  if (state.snapIndicator) {
    const px = sx(state.snapIndicator.x);
    const py = sy(state.snapIndicator.y);
    ctx.save();
    ctx.lineWidth = 2;
    if (state.snapIndicator.kind === 'vertex') {
      ctx.strokeStyle = '#facc15';
      ctx.beginPath();
      ctx.moveTo(px, py - 7);
      ctx.lineTo(px + 7, py);
      ctx.lineTo(px, py + 7);
      ctx.lineTo(px - 7, py);
      ctx.closePath();
      ctx.stroke();
    } else if (state.snapIndicator.kind === 'edge') {
      ctx.strokeStyle = '#fb923c';
      ctx.strokeRect(px - 5, py - 5, 10, 10);
    } else if (state.snapIndicator.kind === 'guide') {
      ctx.strokeStyle = '#f472b6';
      ctx.beginPath();
      ctx.arc(px, py, 5, 0, Math.PI * 2);
      ctx.stroke();
    } else {
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.85)';
      ctx.beginPath();
      ctx.moveTo(px - 5, py);
      ctx.lineTo(px + 5, py);
      ctx.moveTo(px, py - 5);
      ctx.lineTo(px, py + 5);
      ctx.stroke();
    }
    ctx.restore();
  }

  // 18. Validation Issue Focus Ring
  if (state.validationFocus) {
    const fx = sx(state.validationFocus.x);
    const fy = sy(state.validationFocus.y);
    const r = Math.max(18, (state.validationFocus.radius ?? 24) * zoom);
    ctx.save();
    ctx.strokeStyle = '#f59e0b';
    ctx.lineWidth = 2.5;
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    ctx.arc(fx, fy, r, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  ctx.restore();
}
