// How scenery and colliders sit against the terrain: library maps against a drawn map.
//   node --import tsx scripts/ai/mapgen/measure-objects.ts --library 600 --out FILE.json
//   node --import tsx scripts/ai/mapgen/measure-objects.ts --map FILE.pms
import fs from 'node:fs';
import { parsePmsFull, computePropCorners, type PmsMapData } from '../../../src/shared/pmsParser';
import { rasterFrame, rasteriseMap } from '../../../src/shared/mapgen/raster';
import { groundField } from '../../../src/shared/mapgen/surface';
import { pictureKey, propPose, WHOLE_PICTURE } from '../../../src/shared/mapgen/propPose';
import { scannedBoxes } from './export-dataset';
import { classifyProp, measureProp } from './export-map';
import { flag, measureMaps } from './measure';

const boxes = scannedBoxes();
/** The classes of objects.py in their order: what the objects network learns a prop to be. */
const CLASSES = ['base on floor', 'head on ceiling', 'free, in the air', 'base on wall', 'base on ceiling', 'head on wall',
  'free, centre in ground', 'free, near ground'];

const BINS = [-64, -32, -16, -8, -4, 0, 4, 8, 16, 32, 64];
const bin = (v: number) => { let k = 0; while (k < BINS.length && v >= BINS[k]) k++; return k; };
const label = (k: number) => k === 0 ? '<' + BINS[0] : k === BINS.length ? '>=' + BINS[k - 1] : BINS[k - 1] + '..' + BINS[k];
const degrees = (a: number) => a * 180 / Math.PI;
const fold = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

interface Tally { [key: string]: number }
const add = (t: Tally, key: string, n = 1) => { t[key] = (t[key] ?? 0) + n; };

function measure(map: PmsMapData, tally: Record<string, Tally>, detail?: (line: string) => void) {
  const frame = rasterFrame(map.polyBounds), raster = frame && rasteriseMap(map, frame);
  if (!raster) return false;
  const field = groundField(raster.planes.subarray(0, raster.width * raster.height), raster);
  const T = (name: string) => tally[name] ??= {};
  add(T('maps'), 'all');
  const quads: { x0: number; x1: number; y0: number; y1: number; cx: number; cy: number; r: number; file: string; level: number }[] = [];
  let listed = 0;
  for (const p of map.props) {
    const def = map.scenery[p.style - 1];
    if (!p.active || !def || p.alpha < 12 || ![p.x, p.y, p.rotation, p.scaleX, p.scaleY].every(Number.isFinite)) continue;
    const w = p.width || 64, h = p.height || 64;
    if (Math.abs(w * p.scaleX) < 1 || Math.abs(h * p.scaleY) < 1 || Math.max(Math.abs(w * p.scaleX), Math.abs(h * p.scaleY)) > 4000) continue;
    const c = computePropCorners(p.x, p.y, w, h, p.scaleX, p.scaleY, p.rotation);
    const box = boxes[pictureKey(def.filename)], pose = propPose(p, box ?? WHOLE_PICTURE);
    add(T('props'), 'all');
    if (!box) add(T('props'), 'picture not in the catalogue');
    const xs = [c[0], c[2], c[4], c[6]], ys = [c[1], c[3], c[5], c[7]];
    const size = Math.hypot(pose.breadth, pose.length);
    quads.push({ x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys), cx: pose.centre[0], cy: pose.centre[1], r: size / 2,
      file: def.filename, level: p.level });
    listed++;
    const seat = measureProp(pose, field), dBase = seat.b[2], dHead = seat.h[2];
    add(T('base distance'), label(bin(dBase)));
    add(T('head distance'), label(bin(dHead)));
    add(T('centre distance'), label(bin(seat.c[2])));
    const kind = classifyProp(seat), where = CLASSES[kind], byBase = kind === 0 || kind === 3 || kind === 4;
    let turn: number | undefined;
    add(T('attachment'), where);
    if (byBase) {
      // Signed turn of the picture against the surface: 0 when it grows straight out of it.
      turn = degrees(fold(pose.up - seat.b[3]!));
      add(T('base turn against surface'), String(Math.round(turn / 15) * 15));
      const world = degrees(fold(pose.up + Math.PI / 2)), slope = degrees(fold(seat.b[3]! + Math.PI / 2));
      if (Math.abs(slope) >= 15) add(T('on a slope of 15 degrees and more'), Math.abs(turn) <= 8 ? 'follows the surface' : Math.abs(world) <= 8 ? 'upright' : 'other');
      add(T('base sink'), label(bin(dBase)));
    }
    if (where.startsWith('free')) add(T('free props by layer'), 'level ' + p.level + (size > 400 ? ' large' : ''));
    add(T('layer'), 'level ' + p.level);
    if (size > 600) add(T('props'), 'larger than 600 units');
    if (detail) detail([def.filename, where, 'base ' + dBase.toFixed(0), 'head ' + dHead.toFixed(0), 'turn ' + (turn?.toFixed(0) ?? '-'),
      'rot ' + degrees(p.rotation).toFixed(0), 'scale ' + p.scaleX.toFixed(2) + ' ' + p.scaleY.toFixed(2), 'size ' + size.toFixed(0), 'level ' + p.level,
      'colour ' + [p.color.r, p.color.g, p.color.b].join(' '), 'alpha ' + p.alpha].join(' | '));
  }
  add(T('props per map'), listed === 0 ? '0' : listed <= 20 ? '1-20' : listed <= 80 ? '21-80' : listed <= 200 ? '81-200' : '201+');
  const active = map.colliders.filter(c => c.active && Number.isFinite(c.x + c.y + c.radius));
  add(T('colliders per map'), active.length === 0 ? '0' : active.length <= 5 ? '1-5' : active.length <= 20 ? '6-20' : active.length <= 60 ? '21-60' : '61+');
  for (const c of active) {
    add(T('colliders'), 'all');
    const d = field.distance(c.x, c.y), r = c.radius / 2;
    add(T('collider centre to outline'), label(bin(d)));
    add(T('collider radius'), c.radius <= 16 ? '<=16' : c.radius <= 32 ? '17-32' : c.radius <= 64 ? '33-64' : c.radius <= 128 ? '65-128' : '129+');
    add(T('collider against ground'), d < -r ? 'buried whole' : d < 0 ? 'centre in ground' : d < r ? 'touches ground' : d < r + 32 ? 'within 32 of ground' : 'in the open air');
    let best = Infinity, bestInside = false;
    for (const q of quads) {
      const inside = c.x >= q.x0 && c.x <= q.x1 && c.y >= q.y0 && c.y <= q.y1;
      const far = Math.hypot(c.x - q.cx, c.y - q.cy) / Math.max(8, q.r);
      if (far < best) { best = far; bestInside = inside; }
    }
    add(T('collider against props'), best <= .5 ? 'at the centre of a prop' : best <= 1 ? 'within a prop' : bestInside || best <= 1.5 ? 'at the edge of a prop' : 'no prop there');
    if (best > 1.5 && d >= r + 32) add(T('colliders'), 'in the open air and no prop there');
    if (detail) detail(['collider', 'radius ' + c.radius, 'outline ' + d.toFixed(0), 'prop ' + best.toFixed(2)].join(' | '));
  }
  const kinds: Tally = {};
  let area = 0;
  for (const p of map.polygons) {
    const [a, b, c2] = p.vertices, s = Math.abs((b.x - a.x) * (c2.y - a.y) - (c2.x - a.x) * (b.y - a.y)) / 2;
    add(kinds, 'type ' + p.polyType, s); area += s;
  }
  for (const [k, s] of Object.entries(kinds)) { add(T('polygon area by type'), k, s / Math.max(1, area)); add(T('maps with polygon type'), k); }
  return true;
}

const print = (tally: Record<string, Tally>) => {
  for (const [name, t] of Object.entries(tally)) {
    const total = Object.values(t).reduce((a, b) => a + b, 0);
    const order = Object.entries(t).sort((a, b) => b[1] - a[1]);
    console.log(name.padEnd(36), order.slice(0, 14).map(([k, n]) => k + ' ' + (n >= 100 || Number.isInteger(n) ? Math.round(n) : n.toFixed(2)) +
      (name.includes('per map') || name === 'maps' || name.startsWith('maps with') || name === 'polygon area by type' ? '' : ' (' + (100 * n / total).toFixed(0) + '%)')).join(', '));
  }
};

const tally: Record<string, Tally> = {}, lines: string[] = [];
if (flag('--map')) measure(parsePmsFull(fs.readFileSync(flag('--map')!)), tally, line => lines.push(line));
else console.log(await measureMaps(400, map => measure(map, tally)));
print(tally);
if (flag('--detail')) fs.writeFileSync(flag('--detail')!, lines.join('\n'));
if (flag('--out')) fs.writeFileSync(flag('--out')!, JSON.stringify(tally, null, 1));
process.exit(0);
