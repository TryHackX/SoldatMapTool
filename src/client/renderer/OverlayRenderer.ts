import { groundShades } from '@shared/groundShades';
import { PmsMapData, PmsPolygon } from '@shared/pmsParser';
import { POLY_TYPES, SPAWN_TYPES } from '@shared/soldatConstants';
import { t } from '../i18n';
import { ObjectSpritesBundle } from './assetLoader';
import { drawChangeRing, drawChanges, type ChangeMarks } from './changeMarks';
import { terrainOutline } from './terrainOutline';
import { RenderLayerVisibility } from './types';

export interface RulerMeasurement {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

interface OverlayRenderOptions {
  bounds: { left: number; right: number; top: number; bottom: number };
  layers: RenderLayerVisibility;
  sprites: ObjectSpritesBundle | null;
  ruler?: RulerMeasurement | null;
  fixedWorldScale?: boolean; // True when baking 100% tiled screenshots so markers have deterministic world size
  highlightOutline?: number[] | null; // World-space polygon [x0, y0, x1, y1, ...] of the inspected object
  issueOutlines?: number[][] | null; // World-space quads of props with 1.7.1 size problems (amber)
  mirrorX?: boolean; // Places turned over left to right, for a picture shown mirrored; icons and labels still read normally
  exactPlaces?: boolean; // True while editing: every marker stays exactly on its point, also when another one covers it
  solidMesh?: boolean; // The wireframe leaves out faces that are only for show: background and those without collision
  outlinePolygons?: readonly PmsPolygon[]; // Outlined instead of the map's own while a drag on a heavy map runs
  outlineColor?: string; // One colour for the whole outline; without it every side has the colour of its polygon type
  changes?: ChangeMarks; // Marks what differs from another map and dims the rest; a marker that differs shows even while its layer is off
}

interface MarkerSpot {
  x: number;
  y: number;
  kind: number;
}

/**
 * Where to draw markers so that none hides another of a different kind. Markers closer to the first of their
 * group than 0.6 of a marker stand in a row centred on the group, one place per kind, in the order they have
 * from left to right. A group of one kind stays where it is: equal markers on each other hide nothing.
 */
export function spreadMarkers(spots: MarkerSpot[], size: number): Array<{ x: number; y: number }> {
  const reach = size * 0.6;
  const groups: Array<{ x: number; y: number; members: number[] }> = [];
  spots.forEach((spot, i) => {
    const group = groups.find((g) => Math.abs(g.x - spot.x) < reach && Math.abs(g.y - spot.y) < reach);
    if (group) group.members.push(i);
    else groups.push({ x: spot.x, y: spot.y, members: [i] });
  });
  const places = spots.map((spot) => ({ x: spot.x, y: spot.y }));
  for (const { members } of groups) {
    const middle = (pick: (spot: MarkerSpot) => number, of = members) => of.reduce((sum, i) => sum + pick(spots[i]), 0) / of.length;
    const kinds = [...new Set(members.map((i) => spots[i].kind))];
    if (kinds.length < 2) continue;
    const left = new Map(kinds.map((kind) => [kind, middle((spot) => spot.x, members.filter((i) => spots[i].kind === kind))]));
    kinds.sort((a, b) => left.get(a)! - left.get(b)! || a - b);
    const cx = middle((spot) => spot.x), cy = middle((spot) => spot.y);
    for (const i of members) places[i] = { x: cx + (kinds.indexOf(spots[i].kind) - (kinds.length - 1) / 2) * size, y: cy };
  }
  return places;
}

interface FlagPlace {
  side: 1 | -1; // The cloth flies to the right, or to the left
  lift: number; // How many name badges stand under this one
  ring: number; // How many rings of other flags lie inside the ring at its foot
}

/**
 * How flags that stand close together are drawn, so that each can be told at a glance: the leftmost flies to
 * the left and the others to the right, the names stand one above the other, and flags on the very same spot
 * get rings of growing size at the foot. A flag with no other near it is drawn as always.
 */
export function arrangeFlags(flags: Array<{ x: number; y: number; team: number }>, scale: number): FlagPlace[] {
  const places: FlagPlace[] = flags.map(() => ({ side: 1, lift: 0, ring: 0 }));
  const within = (a: number, b: number, dx: number, dy: number) =>
    Math.abs(flags[a].x - flags[b].x) < dx * scale && Math.abs(flags[a].y - flags[b].y) < dy * scale;
  const grouped = new Set<number>();
  flags.forEach((_, first) => {
    if (grouped.has(first)) return;
    // Every flag reached from this one through close neighbours: their cloths or names would cover each other
    const group = [first];
    grouped.add(first);
    for (let at = 0; at < group.length; at++) {
      flags.forEach((__, other) => {
        if (grouped.has(other) || !within(group[at], other, 46, 30)) return;
        grouped.add(other);
        group.push(other);
      });
    }
    if (group.length < 2) return;
    group.sort((a, b) => flags[a].x - flags[b].x || flags[a].team - flags[b].team);
    group.forEach((flag, slot) => {
      places[flag] = { side: slot === 0 ? -1 : 1, lift: slot, ring: group.slice(0, slot).filter((other) => within(flag, other, 4, 4)).length };
    });
  });
  return places;
}

export function renderMapOverlays(
  ctx: CanvasRenderingContext2D,
  canvasWidth: number,
  canvasHeight: number,
  map: PmsMapData,
  opts: OverlayRenderOptions
): void {
  ctx.clearRect(0, 0, canvasWidth, canvasHeight);

  const { bounds, layers, sprites, ruler, fixedWorldScale, outlinePolygons = map.polygons, outlineColor, changes } = opts;
  const worldW = bounds.right - bounds.left;
  const worldH = bounds.bottom - bounds.top;
  if (worldW <= 0 || worldH <= 0) return;

  const pxPerWorldX = canvasWidth / worldW;
  const pxPerWorldY = canvasHeight / worldH;
  const zoom = (pxPerWorldX + pxPerWorldY) * 0.5;

  const toScreenX = opts.mirrorX
    ? (wx: number) => canvasWidth - (wx - bounds.left) * pxPerWorldX
    : (wx: number) => (wx - bounds.left) * pxPerWorldX;
  const toScreenY = (wy: number) => (wy - bounds.top) * pxPerWorldY;

  // Marker scale factor: in interactive mode, clamp slightly so icons remain readable when zoomed way out
  const markerScale = fixedWorldScale
    ? Math.max(0.75, zoom)
    : Math.max(0.65, Math.min(1.5, Math.pow(zoom, 0.35)));

  // First of all, on the empty canvas: it cuts holes into what it drew
  if (changes) drawChanges(ctx, canvasWidth, canvasHeight, map, changes, toScreenX, toScreenY);
  const isShown = (layer: boolean, record: object) => layer || !!changes?.has(record);
  const ring = (record: object, x: number, y: number, radius: number) => {
    const color = changes?.get(record);
    if (color) drawChangeRing(ctx, color, x, y, radius);
  };

  // 1. Sectors Grid & Map Bounds
  if (layers.showGrid) {
    ctx.save();
    const baseDiv = Math.max(32, map.sectorsDivision || 128);
    let div = baseDiv;
    while (worldW / div > 220 || worldH / div > 220) {
      div *= 2;
    }
    const startX = Math.floor(bounds.left / div) * div;
    const endX = Math.ceil(bounds.right / div) * div;
    const startY = Math.floor(bounds.top / div) * div;
    const endY = Math.ceil(bounds.bottom / div) * div;

    ctx.strokeStyle = 'rgba(148, 163, 184, 0.16)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let gx = startX; gx <= endX; gx += div) {
      const sx = toScreenX(gx);
      ctx.moveTo(sx, 0);
      ctx.lineTo(sx, canvasHeight);
    }
    for (let gy = startY; gy <= endY; gy += div) {
      const sy = toScreenY(gy);
      ctx.moveTo(0, sy);
      ctx.lineTo(canvasWidth, sy);
    }
    ctx.stroke();

    // Origin (0,0) axes
    const ox = toScreenX(0);
    const oy = toScreenY(0);
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.45)';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    ctx.moveTo(ox, 0);
    ctx.lineTo(ox, canvasHeight);
    ctx.moveTo(0, oy);
    ctx.lineTo(canvasWidth, oy);
    ctx.stroke();
    ctx.setLineDash([]);

    // Polygon bounds box
    const pb = map.polyBounds;
    ctx.strokeStyle = 'rgba(16, 185, 129, 0.55)';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(
      Math.min(toScreenX(pb.left), toScreenX(pb.left + pb.width)),
      toScreenY(pb.top),
      pb.width * pxPerWorldX,
      pb.height * pxPerWorldY
    );
    ctx.restore();
  }

  // 2. Wireframe
  if (layers.showWireframe) {
    ctx.save();
    ctx.lineWidth = 1;
    // One path for each colour, the plain one first, so a special type shows on the sides it shares with plain terrain
    const plain = 'rgba(255, 255, 255, 0.25)';
    const meshes = new Map<string, PmsPolygon[]>([[plain, []]]);
    for (const poly of map.polygons) {
      const meta = POLY_TYPES[poly.polyType];
      if (opts.solidMesh && (meta?.isBackground || meta?.key === 'DOESNT_COLLIDE')) continue;
      const color = meta?.isSpecial && !groundShades(map.polygons).has(poly) ? hexToRgba(meta.color, 0.6) : plain;
      const mesh = meshes.get(color);
      if (mesh) mesh.push(poly);
      else meshes.set(color, [poly]);
    }
    for (const [color, mesh] of meshes) {
      ctx.strokeStyle = color;
      ctx.beginPath();
      for (const poly of mesh) {
        const [v1, v2, v3] = poly.vertices;
        ctx.moveTo(toScreenX(v1.x), toScreenY(v1.y));
        ctx.lineTo(toScreenX(v2.x), toScreenY(v2.y));
        ctx.lineTo(toScreenX(v3.x), toScreenY(v3.y));
        ctx.closePath();
      }
      ctx.stroke();
    }
    ctx.restore();
  }

  // 3. Special Polygon Physics Types
  if (layers.showPolyTypes) {
    ctx.save();
    for (const poly of map.polygons) {
      const meta = POLY_TYPES[poly.polyType];
      if (!meta || !meta.isSpecial || groundShades(map.polygons).has(poly)) continue;

      const [v1, v2, v3] = poly.vertices;
      const sx1 = toScreenX(v1.x);
      const sy1 = toScreenY(v1.y);
      const sx2 = toScreenX(v2.x);
      const sy2 = toScreenY(v2.y);
      const sx3 = toScreenX(v3.x);
      const sy3 = toScreenY(v3.y);

      ctx.beginPath();
      ctx.moveTo(sx1, sy1);
      ctx.lineTo(sx2, sy2);
      ctx.lineTo(sx3, sy3);
      ctx.closePath();

      ctx.fillStyle = hexToRgba(meta.color, 0.36);
      ctx.fill();
      ctx.strokeStyle = hexToRgba(meta.color, 0.92);
      ctx.lineWidth = Math.max(1.2, 1.6 * markerScale);
      ctx.stroke();

      // Show bouncy multiplier when reasonably zoomed in
      if (poly.polyType === 18 && zoom >= 0.45 && poly.bounciness > 0.05) {
        const cx = (sx1 + sx2 + sx3) / 3;
        const cy = (sy1 + sy2 + sy3) / 3;
        ctx.font = `600 ${Math.round(10 * markerScale)}px "JetBrains Mono", monospace`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const txt = `${poly.bounciness.toFixed(1)}x`;
        ctx.fillStyle = 'rgba(0,0,0,0.75)';
        ctx.fillText(txt, cx + 1, cy + 1);
        ctx.fillStyle = '#fdf2f8';
        ctx.fillText(txt, cx, cy);
      }
    }
    ctx.restore();
  }

  // 4. Outline of the terrain that stops a soldier
  if (layers.showOutline) {
    ctx.save();
    ctx.lineCap = 'round';
    const outline = terrainOutline(outlinePolygons);
    const strokeLines = (parts: Iterable<number[]>, color: string, lineWidth: number) => {
      ctx.beginPath();
      for (const lines of parts) {
        for (let i = 0; i < lines.length; i += 4) {
          const x1 = toScreenX(lines[i]);
          const y1 = toScreenY(lines[i + 1]);
          const x2 = toScreenX(lines[i + 2]);
          const y2 = toScreenY(lines[i + 3]);
          if (Math.max(x1, x2) < -8 || Math.min(x1, x2) > canvasWidth + 8 || Math.max(y1, y2) < -8 || Math.min(y1, y2) > canvasHeight + 8) continue;
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
        }
      }
      ctx.strokeStyle = color;
      ctx.lineWidth = lineWidth;
      ctx.stroke();
    };
    // A dark edge under all the lines keeps them readable on pale terrain
    const width = 2.2 * Math.max(1, markerScale);
    strokeLines(outline.values(), 'rgba(9, 9, 11, 0.8)', width + 1.8);
    if (outlineColor) strokeLines(outline.values(), outlineColor, width);
    // Normal terrain is white, like its wireframe, and comes first: a special type shows on the sides it shares with it
    else for (const [type, lines] of outline) strokeLines([lines], POLY_TYPES[type].isSpecial ? POLY_TYPES[type].color : '#ffffff', width);
    ctx.restore();
  }

  // 5. Colliders
  if (layers.showColliders || changes) {
    ctx.save();
    for (const col of map.colliders) {
      if (!col.active || !isShown(layers.showColliders, col)) continue;
      const sx = toScreenX(col.x);
      const sy = toScreenY(col.y);
      // The size as it is saved, and the ring at which bullets stop: diameter / 1.7
      const editorR = Math.max(2, (col.radius * 0.5) * zoom);
      const bulletR = Math.max(2, (col.radius / 1.7) * zoom);

      // Fill editor circle
      ctx.beginPath();
      ctx.arc(sx, sy, editorR, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(6, 182, 212, 0.22)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(34, 211, 238, 0.92)';
      ctx.lineWidth = Math.max(1.5, 1.8 * markerScale);
      ctx.stroke();

      // Outer bullet collision ring
      ctx.beginPath();
      ctx.setLineDash([4, 3]);
      ctx.arc(sx, sy, bulletR, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(251, 191, 36, 0.65)';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.setLineDash([]);

      // Center crosshair
      const ch = Math.max(3, 4 * markerScale);
      ctx.beginPath();
      ctx.moveTo(sx - ch, sy);
      ctx.lineTo(sx + ch, sy);
      ctx.moveTo(sx, sy - ch);
      ctx.lineTo(sx, sy + ch);
      ctx.strokeStyle = '#67e8f9';
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ring(col, sx, sy, bulletR + 5);
    }
    ctx.restore();
  }

  // 6. Bot Waypoints & Connections
  if ((layers.showWaypoints || changes) && map.waypoints.length > 0) {
    ctx.save();
    // Soldat copies waypoints into BotPath.Waypoint[1..N] and connections address that 1-based array index
    const byId = new Map<number, (typeof map.waypoints)[0]>();
    for (const wp of map.waypoints) {
      if (wp.active) byId.set(wp.index, wp);
    }

    // Connections first
    ctx.lineWidth = Math.max(1, 1.2 * markerScale);
    for (const wp of layers.showWaypoints ? map.waypoints : []) {
      if (!wp.active) continue;
      const x1 = toScreenX(wp.x);
      const y1 = toScreenY(wp.y);

      for (const targetId of wp.connections) {
        const target = byId.get(targetId);
        if (!target || !target.active) continue;
        const x2 = toScreenX(target.x);
        const y2 = toScreenY(target.y);

        ctx.strokeStyle =
          wp.pathNum === 1
            ? 'rgba(248, 113, 113, 0.55)'
            : wp.pathNum === 2
            ? 'rgba(96, 165, 250, 0.55)'
            : 'rgba(250, 204, 21, 0.45)';

        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();

        // Arrowhead at 70% along segment
        const dist = Math.hypot(x2 - x1, y2 - y1);
        if (dist > 14) {
          const mx = x1 + (x2 - x1) * 0.7;
          const my = y1 + (y2 - y1) * 0.7;
          const ang = Math.atan2(y2 - y1, x2 - x1);
          const ah = Math.max(3.5, 4.5 * markerScale);
          ctx.beginPath();
          ctx.moveTo(mx, my);
          ctx.lineTo(mx - ah * Math.cos(ang - 0.5), my - ah * Math.sin(ang - 0.5));
          ctx.moveTo(mx, my);
          ctx.lineTo(mx - ah * Math.cos(ang + 0.5), my - ah * Math.sin(ang + 0.5));
          ctx.stroke();
        }
      }
    }

    // Waypoint nodes
    const r = Math.max(2.5, 3.5 * markerScale);
    for (const wp of map.waypoints) {
      if (!wp.active || !isShown(layers.showWaypoints, wp)) continue;
      const sx = toScreenX(wp.x);
      const sy = toScreenY(wp.y);
      ctx.beginPath();
      ctx.arc(sx, sy, r, 0, Math.PI * 2);
      ctx.fillStyle =
        wp.jetpack
          ? '#38bdf8'
          : wp.pathNum === 1
          ? '#ef4444'
          : wp.pathNum === 2
          ? '#3b82f6'
          : '#facc15';
      ctx.fill();
      ctx.strokeStyle = 'rgba(0,0,0,0.8)';
      ctx.lineWidth = 1;
      ctx.stroke();
      ring(wp, sx, sy, r + 4);
    }
    ctx.restore();
  }

  // Spawn points and bonuses on nearly the same spot would hide each other: there they stand side by side
  const isSpawn = (team: number) => team >= 0 && team <= 4;
  const isBonus = (team: number) => SPAWN_TYPES[team]?.category === 'bonus' || SPAWN_TYPES[team]?.category === 'weapon';
  const spotOf = new Map<number, { x: number; y: number }>();
  if (!opts.exactPlaces && (layers.showSpawns || layers.showBonuses || changes)) {
    const shown: number[] = [];
    map.spawnpoints.forEach((sp, i) => {
      if (sp.active && SPAWN_TYPES[sp.team] && (isSpawn(sp.team) ? isShown(layers.showSpawns, sp) : isBonus(sp.team) && isShown(layers.showBonuses, sp))) shown.push(i);
    });
    const spots = spreadMarkers(
      shown.map((i) => ({ x: toScreenX(map.spawnpoints[i].x), y: toScreenY(map.spawnpoints[i].y), kind: map.spawnpoints[i].team })),
      24 * markerScale
    );
    shown.forEach((i, at) => spotOf.set(i, spots[at]));
  }
  const markerSpot = (i: number) => spotOf.get(i) ?? { x: toScreenX(map.spawnpoints[i].x), y: toScreenY(map.spawnpoints[i].y) };

  // 7. Bonuses, Medikits, Grenades & Special Weapons (Teams 7..13, 15, 16)
  if (layers.showBonuses || changes) {
    ctx.save();
    for (const [i, sp] of map.spawnpoints.entries()) {
      if (!sp.active || !isShown(layers.showBonuses, sp)) continue;
      const meta = SPAWN_TYPES[sp.team];
      if (!meta || !isBonus(sp.team)) continue;

      const { x: sx, y: sy } = markerSpot(i);
      const boxSize = Math.round(20 * markerScale);
      const half = boxSize / 2;

      // Rounded tactical backdrop pill
      drawRoundedRect(ctx, sx - half - 2, sy - half - 2, boxSize + 4, boxSize + 4, 5 * markerScale);
      ctx.fillStyle = 'rgba(9, 9, 11, 0.82)';
      ctx.fill();
      ctx.strokeStyle = meta.color;
      ctx.lineWidth = Math.max(1.3, 1.7 * markerScale);
      ctx.stroke();

      const sprite = getBonusSprite(sprites, sp.team);
      if (sprite) {
        // Preserve aspect ratio for wide weapon sprites (Rambo Bow / Stationary Gun M2)
        const sw = sprite.width || boxSize;
        const sh = sprite.height || boxSize;
        const aspect = sw / sh;
        let dw = boxSize;
        let dh = boxSize;
        if (aspect > 1.35) {
          dw = Math.round(boxSize * Math.min(1.65, aspect * 0.7));
          dh = Math.max(8, Math.round(dw / aspect));
        } else if (aspect < 0.75) {
          dh = boxSize;
          dw = Math.max(8, Math.round(dh * aspect));
        }
        ctx.drawImage(sprite, sx - dw / 2, sy - dh / 2, dw, dh);
      } else {
        ctx.font = `700 ${Math.max(8, Math.round(8.5 * markerScale))}px "JetBrains Mono", monospace`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = meta.color;
        ctx.fillText(meta.shortLabel, sx, sy + 0.5);
      }

      // Label tag underneath when zoomed in
      if (zoom >= 0.55) {
        const tagFont = Math.max(8, Math.round(8.5 * markerScale));
        ctx.font = `600 ${tagFont}px "Inter", sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        const labelY = sy + half + 4;
        ctx.fillStyle = 'rgba(0,0,0,0.85)';
        ctx.fillText(meta.shortLabel, sx + 1, labelY + 1);
        ctx.fillStyle = meta.color;
        ctx.fillText(meta.shortLabel, sx, labelY);
      }
      ring(sp, sx, sy, half * 1.42 + 5);
    }
    ctx.restore();
  }

  // 8. Player Spawns (Teams 0..4), above the bonuses: a map may have dozens of kits around one spawn point,
  // and a kit under the smaller spawn circle still shows at its corners
  if (layers.showSpawns || changes) {
    ctx.save();
    for (const [i, sp] of map.spawnpoints.entries()) {
      if (!sp.active || !isSpawn(sp.team) || !isShown(layers.showSpawns, sp)) continue;
      const meta = SPAWN_TYPES[sp.team];
      if (!meta) continue;

      const { x: sx, y: sy } = markerSpot(i);
      const rad = 9.5 * markerScale;

      // Outer dark halo
      ctx.beginPath();
      ctx.arc(sx, sy, rad + 1.5, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(9, 9, 11, 0.82)';
      ctx.fill();

      // Team ring
      ctx.beginPath();
      ctx.arc(sx, sy, rad, 0, Math.PI * 2);
      ctx.fillStyle = hexToRgba(meta.color, 0.28);
      ctx.fill();
      ctx.strokeStyle = meta.color;
      ctx.lineWidth = Math.max(1.5, 2 * markerScale);
      ctx.stroke();

      // Label
      ctx.font = `700 ${Math.max(8, Math.round(9 * markerScale))}px "Inter", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#ffffff';
      ctx.fillText(meta.shortLabel, sx, sy + 0.5);
      ring(sp, sx, sy, rad + 4);
    }
    ctx.restore();
  }

  // 9. Flags (Alpha = 5, Bravo = 6, Yellow PM/HTF = 14)
  if (layers.showFlags || changes) {
    ctx.save();
    const flags = map.spawnpoints.filter((sp) => sp.active && (sp.team === 5 || sp.team === 6 || sp.team === 14) && SPAWN_TYPES[sp.team] && isShown(layers.showFlags, sp));
    const feet = flags.map((sp) => ({ x: toScreenX(sp.x), y: toScreenY(sp.y), team: sp.team }));
    // Flags that stand close together fly to different sides and carry their names one above the other
    const places = opts.exactPlaces ? feet.map((): FlagPlace => ({ side: 1, lift: 0, ring: 0 })) : arrangeFlags(feet, markerScale);
    // The wider rings first, so the ring inside them stays in view
    const order = flags.map((_, i) => i).sort((a, b) => places[b].ring - places[a].ring);
    for (const i of order) {
      const sp = flags[i];
      const place = places[i];
      const meta = SPAWN_TYPES[sp.team];

      const sx = feet[i].x;
      const sy = feet[i].y;
      const poleH = 30 * markerScale;
      const flagW = 22 * markerScale;
      const flagH = 14 * markerScale;

      // Glowing base ring at exact spawn coordinate
      ctx.beginPath();
      ctx.arc(sx, sy, (6 + 3.5 * place.ring) * markerScale, 0, Math.PI * 2);
      ctx.fillStyle = hexToRgba(meta.color, 0.35);
      ctx.fill();
      ctx.strokeStyle = meta.color;
      ctx.lineWidth = 2 * markerScale;
      ctx.stroke();
      ring(sp, sx, sy, (6 + 3.5 * place.ring) * markerScale + 4);

      // Flagpole shadow & pole
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.lineTo(sx, sy - poleH);
      ctx.strokeStyle = 'rgba(0,0,0,0.85)';
      ctx.lineWidth = 3.5 * markerScale;
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.lineTo(sx, sy - poleH);
      ctx.strokeStyle = '#f8fafc';
      ctx.lineWidth = 1.8 * markerScale;
      ctx.stroke();

      // Draw Soldat flag sprite or crisp vector banner
      const flagSprite =
        sp.team === 5
          ? sprites?.alphaFlag
          : sp.team === 6
          ? sprites?.bravoFlag
          : sprites?.yellowFlag;

      if (flagSprite && place.side < 0) {
        ctx.save();
        ctx.translate(sx - 1, sy - poleH);
        ctx.scale(-1, 1);
        ctx.drawImage(flagSprite, 0, 0, flagW, flagH * 1.25);
        ctx.restore();
      } else if (flagSprite) {
        ctx.drawImage(flagSprite, sx + 1, sy - poleH, flagW, flagH * 1.25);
      } else {
        ctx.beginPath();
        ctx.moveTo(sx, sy - poleH);
        ctx.lineTo(sx + place.side * flagW, sy - poleH + flagH * 0.5);
        ctx.lineTo(sx, sy - poleH + flagH);
        ctx.closePath();
        ctx.fillStyle = meta.color;
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1;
        ctx.stroke();
      }

      // Badge label above pole
      const badgeText = sp.team === 5 ? 'ALPHA' : sp.team === 6 ? 'BRAVO' : t('flag');
      ctx.font = `700 ${Math.max(9, Math.round(9.5 * markerScale))}px "Inter", sans-serif`;
      const tw = ctx.measureText(badgeText).width + 10 * markerScale;
      const th = 15 * markerScale;
      const bx = sx - tw / 2;
      const by = sy - poleH - th - 4 * markerScale - place.lift * (th + 3 * markerScale);

      drawRoundedRect(ctx, bx, by, tw, th, 4 * markerScale);
      ctx.fillStyle = 'rgba(9, 9, 11, 0.88)';
      ctx.fill();
      ctx.strokeStyle = meta.color;
      ctx.lineWidth = 1.4 * markerScale;
      ctx.stroke();

      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = meta.color;
      ctx.fillText(badgeText, sx, by + th / 2 + 0.5);
    }
    ctx.restore();
  }

  // 10. Inspected object outline (prop quad or polygon triangle)
  const issues = opts.issueOutlines;
  if (issues && issues.length > 0) {
    ctx.save();
    ctx.lineWidth = 1.5;
    ctx.setLineDash([5, 3]);
    for (const quad of issues) {
      if (quad.length < 6) continue;
      ctx.beginPath();
      ctx.moveTo(toScreenX(quad[0]), toScreenY(quad[1]));
      for (let i = 2; i < quad.length; i += 2) ctx.lineTo(toScreenX(quad[i]), toScreenY(quad[i + 1]));
      ctx.closePath();
      ctx.fillStyle = 'rgba(245, 158, 11, 0.10)';
      ctx.fill();
      ctx.strokeStyle = '#f59e0b';
      ctx.stroke();
    }
    ctx.restore();
  }

  const outline = opts.highlightOutline;
  if (outline && outline.length >= 6) {
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(toScreenX(outline[0]), toScreenY(outline[1]));
    for (let i = 2; i < outline.length; i += 2) {
      ctx.lineTo(toScreenX(outline[i]), toScreenY(outline[i + 1]));
    }
    ctx.closePath();
    ctx.fillStyle = 'rgba(217, 70, 239, 0.12)';
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.75)';
    ctx.stroke();
    ctx.lineWidth = 1.5;
    ctx.setLineDash([6, 3]);
    ctx.strokeStyle = '#e879f9';
    ctx.stroke();
    ctx.restore();
  }

  // 11. Interactive Ruler Measurement
  if (ruler) {
    ctx.save();
    const sx1 = toScreenX(ruler.x1);
    const sy1 = toScreenY(ruler.y1);
    const sx2 = toScreenX(ruler.x2);
    const sy2 = toScreenY(ruler.y2);

    ctx.strokeStyle = '#10b981';
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    ctx.moveTo(sx1, sy1);
    ctx.lineTo(sx2, sy2);
    ctx.stroke();
    ctx.setLineDash([]);

    for (const [px, py] of [
      [sx1, sy1],
      [sx2, sy2],
    ]) {
      ctx.beginPath();
      ctx.arc(px, py, 4.5, 0, Math.PI * 2);
      ctx.fillStyle = '#10b981';
      ctx.fill();
      ctx.strokeStyle = '#09090b';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }

    const dx = Math.round(ruler.x2 - ruler.x1);
    const dy = Math.round(ruler.y2 - ruler.y1);
    const dist = Math.round(Math.hypot(dx, dy));
    const label = `${t('units', { n: dist })}  (ΔX: ${dx}, ΔY: ${dy})`;

    const mx = (sx1 + sx2) * 0.5;
    const my = (sy1 + sy2) * 0.5 - 14;
    ctx.font = '600 11px "JetBrains Mono", monospace';
    const w = ctx.measureText(label).width + 14;
    drawRoundedRect(ctx, mx - w / 2, my - 11, w, 22, 5);
    ctx.fillStyle = 'rgba(9, 9, 11, 0.9)';
    ctx.fill();
    ctx.strokeStyle = '#10b981';
    ctx.lineWidth = 1.2;
    ctx.stroke();

    ctx.fillStyle = '#ecfdf5';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, mx, my);
    ctx.restore();
  }
}

function getBonusSprite(sprites: ObjectSpritesBundle | null, team: number): HTMLCanvasElement | null {
  if (!sprites) return null;
  switch (team) {
    case 7:
      return sprites.grenadekit;
    case 8:
      return sprites.medikit;
    case 9:
      return sprites.clusterkit;
    case 10:
      return sprites.vestkit;
    case 11:
      return sprites.flamerkit;
    case 12:
      return sprites.berserkerkit;
    case 13:
      return sprites.predatorkit;
    case 15:
      return sprites.bow;
    case 16:
      return sprites.stationaryGun;
    default:
      return null;
  }
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  const num = parseInt(clean, 16);
  const r = (num >> 16) & 255;
  const g = (num >> 8) & 255;
  const b = num & 255;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}
