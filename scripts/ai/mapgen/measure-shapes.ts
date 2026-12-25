// How the ground of maps is cut up: pieces, tiny pieces, holes and the roughness of the outline, and how
// the polygons draw that outline: its corners per 100 units, and the share of it that is upright and
// level sides of up to eight units, the steps of a drawing's pixels. And the share of the ground on
// which the texture is pulled into stripes.
//   node --import tsx scripts/ai/mapgen/measure-shapes.ts --library 150 --mode ctf [--stars 4]
//   node --import tsx scripts/ai/mapgen/measure-shapes.ts --folder DIR [--prefix ctf-]
import type { PmsMapData } from '../../../src/shared/pmsParser';
import { rasterFrame, rasteriseMap } from '../../../src/shared/mapgen/raster';
import { texturePlanes } from '../../../src/shared/mapgen/texturePlanes';
import { smearedGround } from '../../../src/shared/mapgen/textureLayout';
import { outlineOf } from './outline';
import { measureMaps, quantile as q } from './measure';

const rows: Record<string, number>[] = [];
function components(mask: Uint8Array, W: number, H: number, want: number) {
  const seen = new Uint8Array(W * H), sizes: number[] = [], border: boolean[] = [], stack = new Int32Array(W * H);
  for (let start = 0; start < W * H; start++) {
    if (seen[start] || mask[start] !== want) continue;
    let top = 0, size = 0, edge = false;
    stack[top++] = start; seen[start] = 1;
    while (top) {
      const i = stack[--top], x = i % W, y = (i - x) / W;
      size++;
      if (x === 0 || y === 0 || x === W - 1 || y === H - 1) edge = true;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        // Ground pieces join across corners, air does not: the usual pair for a binary picture.
        if ((!dx && !dy) || (want === 0 && dx && dy)) continue;
        const X = x + dx, Y = y + dy;
        if (X < 0 || Y < 0 || X >= W || Y >= H) continue;
        const j = Y * W + X;
        if (!seen[j] && mask[j] === want) { seen[j] = 1; stack[top++] = j; }
      }
    }
    sizes.push(size); border.push(edge);
  }
  return { sizes, border };
}
function measure(map: PmsMapData) {
  const frame = rasterFrame(map.polyBounds), raster = frame && rasteriseMap(map, frame);
  if (!raster) return false;
  const { width: W, height: H } = raster, area = W * H, solid = new Uint8Array(area);
  let ground = 0, rim = 0;
  for (let i = 0; i < area; i++) { solid[i] = raster.planes[i] > 0 ? 1 : 0; ground += solid[i]; }
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (!solid[y * W + x]) continue;
    if (x === 0 || y === 0 || x === W - 1 || y === H - 1 || !solid[y * W + x - 1] || !solid[y * W + x + 1] || !solid[(y - 1) * W + x] || !solid[(y + 1) * W + x]) rim++;
  }
  const pieces = components(solid, W, H, 1), air = components(solid, W, H, 0);
  const holes = air.sizes.filter((_, i) => !air.border[i]);
  const big = [...pieces.sizes].sort((a, b) => b - a);
  rows.push({ pieces: pieces.sizes.length, tiny: pieces.sizes.filter(s => s < 16).length, small: pieces.sizes.filter(s => s >= 16 && s < 100).length,
    medium: pieces.sizes.filter(s => s >= 100 && s < 600).length, holes: holes.length, tinyHoles: holes.filter(s => s < 16).length,
    smallHoles: holes.filter(s => s >= 16 && s < 100).length, rough: rim / Math.sqrt(Math.max(1, ground)), top3: big.slice(0, 3).reduce((a, b) => a + b, 0) / Math.max(1, ground),
    polygons: map.polygons.length, ...outlineOf(map.polygons),
    smeared: smearedGround(texturePlanes(map, frame, [raster.uvScale, raster.uvScaleY ?? raster.uvScale]), raster) });
  return true;
}
const counted = await measureMaps(150, measure);
const col = (name: string) => rows.map(r => r[name]);
const line = (name: string, digits = 0) => name + ' ' + [.1, .5, .9].map(f => q(col(name), f).toFixed(digits)).join('/');
console.log(counted,
  '| 10th/median/90th:', ['pieces', 'tiny', 'small', 'medium', 'holes', 'tinyHoles', 'smallHoles', 'polygons'].map(n => line(n)).join(' | '), '|', line('rough', 1), '|', line('top3', 2), '|', line('corners', 2), '|', line('steps', 3), '|', line('smeared', 3));
process.exit(0);
