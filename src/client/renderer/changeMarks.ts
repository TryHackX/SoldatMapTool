import { sceneryCorners } from '@shared/mapChanges';
import type { PmsMapData, PmsPolygon } from '@shared/pmsParser';

/** The records of a map that differ from those of another map, each with the colour of its mark */
export type ChangeMarks = ReadonlyMap<object, string>;

/** What is the same in both maps lies under this veil, so that the rest catches the eye */
const VEIL = 'rgba(9, 9, 11, 0.45)';
const LINE = 2.5;
/** What is smaller than this on the screen gets a circle instead: in the view of a whole map it would be lost */
const SMALL = 12;
const CIRCLE = 8;

export interface Box { left: number; right: number; top: number; bottom: number }
export const NO_BOX: Box = { left: Infinity, right: -Infinity, top: Infinity, bottom: -Infinity };
export const boxAround = (box: Box, x: number, y: number): Box =>
  ({ left: Math.min(box.left, x), right: Math.max(box.right, x), top: Math.min(box.top, y), bottom: Math.max(box.bottom, y) });

const areasOf = new WeakMap<ChangeMarks, Map<object, Box>>();

/**
 * How far the terrain around each marked polygon reaches: those of one colour that share a corner are one area. The places
 * are those of the map, so this is worked out once for the marks of a map and not for every picture.
 */
export function markedAreas(polygons: readonly PmsPolygon[], marks: ChangeMarks): Map<object, Box> {
  const known = areasOf.get(marks);
  if (known) return known;
  const marked = polygons.filter((p) => marks.has(p)), leader = marked.map((_, i) => i), corners = new Map<string, number>();
  const lead = (i: number) => {
    while (leader[i] !== i) i = leader[i] = leader[leader[i]];
    return i;
  };
  marked.forEach((p, i) => {
    for (const { x, y } of p.vertices) {
      const key = marks.get(p) + ' ' + Math.round(x) + ' ' + Math.round(y), other = corners.get(key);
      if (other === undefined) corners.set(key, i);
      else leader[lead(i)] = lead(other);
    }
  });
  const boxes = new Map<number, Box>();
  marked.forEach((p, i) => boxes.set(lead(i), p.vertices.reduce((box, { x, y }) => boxAround(box, x, y), boxes.get(lead(i)) ?? NO_BOX)));
  const areas = new Map<object, Box>(marked.map((p, i) => [p, boxes.get(lead(i))!]));
  areasOf.set(marks, areas);
  return areas;
}

/** Corners on the screen, or the middle alone of what is too small to be seen */
type Shape = Array<[x: number, y: number]>;

/**
 * Marks the polygons and sceneries that differ. Changed terrain is tinted, with one line around it and not around each
 * of its triangles; a scenery has a dashed box. `x` and `y` give the place on the screen of a place on the map.
 */
export function drawChanges(ctx: CanvasRenderingContext2D, width: number, height: number, map: PmsMapData, marks: ChangeMarks,
  x: (n: number) => number, y: (n: number) => number): void {
  const onScreen = (box: Box) => boxAround(boxAround(NO_BOX, x(box.left), y(box.top)), x(box.right), y(box.bottom));
  const inView = (box: Box) => box.right >= -CIRCLE && box.left <= width + CIRCLE && box.bottom >= -CIRCLE && box.top <= height + CIRCLE;
  const isSmall = (box: Box) => Math.max(box.right - box.left, box.bottom - box.top) < SMALL;
  const middle = (box: Box): Shape => [[(box.left + box.right) / 2, (box.top + box.bottom) / 2]];
  const add = (found: Map<string, Shape[]>, color: string, shape: Shape) => {
    const list = found.get(color);
    if (list) list.push(shape);
    else found.set(color, [shape]);
  };
  // By colour. All triangles go the same way round: in one path, two that overlap would leave a hole otherwise.
  const terrain = new Map<string, Shape[]>(), spots = new Map<string, Shape[]>(), scenery = new Map<string, Shape[]>();
  const areas = markedAreas(map.polygons, marks), small = new Map<Box, boolean>();
  for (const [record, area] of areas) {
    let isSpot = small.get(area);
    if (isSpot === undefined) {
      const box = onScreen(area);
      small.set(area, isSpot = isSmall(box));
      if (isSpot && inView(box)) add(spots, marks.get(record)!, middle(box));
    }
    if (isSpot) continue;
    const [p, q, r] = (record as PmsPolygon).vertices, shape: Shape = [[x(p.x), y(p.y)], [x(q.x), y(q.y)], [x(r.x), y(r.y)]];
    if (!inView(shape.reduce((box, [px, py]) => boxAround(box, px, py), NO_BOX))) continue;
    const [[ax, ay], [bx, by], [cx, cy]] = shape;
    add(terrain, marks.get(record)!, (bx - ax) * (cy - ay) < (cx - ax) * (by - ay) ? shape.reverse() : shape);
  }
  for (const prop of map.props) {
    const color = marks.get(prop);
    if (!color) continue;
    const [ax, ay, bx, by, cx, cy, dx, dy] = sceneryCorners(prop);
    const shape: Shape = [[x(ax), y(ay)], [x(bx), y(by)], [x(cx), y(cy)], [x(dx), y(dy)]];
    const box = shape.reduce((around, [px, py]) => boxAround(around, px, py), NO_BOX);
    if (inView(box)) add(scenery, color, isSmall(box) ? middle(box) : shape);
  }

  const trace = (list: Shape[]) => {
    ctx.beginPath();
    for (const shape of list) {
      const [px, py] = shape[0];
      if (shape.length === 1) {
        ctx.moveTo(px + CIRCLE, py);
        ctx.arc(px, py, CIRCLE, 0, Math.PI * 2);
        continue;
      }
      ctx.moveTo(px, py);
      for (let i = 1; i < shape.length; i++) ctx.lineTo(shape[i][0], shape[i][1]);
      ctx.closePath();
    }
  };
  const cutOut = () => {
    ctx.globalCompositeOperation = 'destination-out';
    ctx.fillStyle = '#000';
    ctx.fill();
    ctx.globalCompositeOperation = 'source-over';
  };
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.fillStyle = VEIL;
  ctx.fillRect(0, 0, width, height);
  for (const boxes of scenery.values()) for (const box of boxes) {
    trace([box]);
    cutOut();
  }
  // Twice as wide as it is to be seen: the half inside is cut out again, and with it the lines between the triangles
  ctx.lineWidth = 2 * LINE;
  // The spots last and the rarest colour last: the terrain around them would swallow them otherwise
  for (const found of [terrain, spots]) for (const [color, list] of [...found].sort((p, q) => q[1].length - p[1].length)) {
    trace(list);
    ctx.strokeStyle = color;
    ctx.stroke();
    cutOut();
    ctx.globalAlpha = 0.3;
    ctx.fillStyle = color;
    ctx.fill();
    ctx.globalAlpha = 1;
  }
  for (const [color, boxes] of scenery) {
    trace(boxes);
    ctx.strokeStyle = 'rgba(9, 9, 11, 0.7)';
    ctx.lineWidth = 3.5;
    ctx.setLineDash([]);
    ctx.stroke();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    ctx.setLineDash([6, 4]);
    ctx.stroke();
  }
  ctx.restore();
}

/** A ring around the marker of a spawn point, flag, bonus, collider or waypoint that differs */
export function drawChangeRing(ctx: CanvasRenderingContext2D, color: string, x: number, y: number, radius: number): void {
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.strokeStyle = 'rgba(9, 9, 11, 0.8)';
  ctx.lineWidth = 5;
  ctx.stroke();
  ctx.strokeStyle = color;
  ctx.lineWidth = LINE;
  ctx.stroke();
}
