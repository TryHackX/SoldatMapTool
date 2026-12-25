import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setImmediate } from 'node:timers/promises';
import { normalizeConfig } from '../../src/server/appConfig';
import { groupFamilies } from '../../src/server/climbCollections';
import { SoldatMapScanner } from '../../src/server/soldatScanner';
import { trainingWeight } from '../../src/shared/spatialSamples';
import { modeReader } from '../../src/server/trainingModes';
import { trainingLibrary } from '../../src/server/trainingStore';
import { generatorMode } from '../../src/shared/trainingLabels';
import { UserDataStore } from '../../src/server/userDataStore';
import type { MapIndexEntry, ResolvedAssetInfo } from '../../src/shared/apiTypes';
import { isPropRenderable, parsePmsFull, type PmsMapData, type PmsPolygon, type PmsProp } from '../../src/shared/pmsParser';
import { SOLDIER_COLLIDABLE_TYPES } from '../../src/shared/soldatConstants';
import { visualAssets, type VisualAsset } from './visual-assets';

const clamp = (n: number) => Math.round(Math.max(0, Math.min(1, n)) * 1e5) / 1e5;
const round = (n: number) => Math.round(n * 100) / 100;
const tile = 64 * 64 * 4;

/** Recover alpha silhouettes for rotated objects from the saved training images.
 * The two ends of each scanline suffice to compute extrema in every direction. */
function outlines(dir: string, assets: VisualAsset[]) {
  const fd = fs.openSync(path.join(dir, 'images.bin'), 'r');
  const pixels = Buffer.alloc(tile);
  try {
    return assets.map((asset, index) => {
      if (asset.kind !== 'scenery' || !asset.valid) return [];
      if (fs.readSync(fd, pixels, 0, tile, index * tile) !== tile) throw Error('Truncated image tensor');
      const points: number[] = [];
      const scale = 64 / Math.max(asset.width, asset.height);
      const w = Math.max(1, Math.round(asset.width * scale)), h = Math.max(1, Math.round(asset.height * scale));
      const left = Math.floor((64 - w) / 2), top = Math.floor((64 - h) / 2);
      for (let y = top; y < top + h; y++) {
        let a = 64, b = 0;
        for (let x = left; x < left + w; x++) {
          if (pixels[(y * 64 + x) * 4 + 3] < 24) continue;
          if (x < a) a = x;
          b = x + 1;
        }
        if (b > a) points.push((a - left) / w, (b - left) / w, (y - top) / h, (y + 1 - top) / h);
      }
      return points;
    });
  } finally { fs.closeSync(fd); }
}

/** Vertical slices through solid triangles only. Merge touching intervals so an
 * internal triangulation seam never becomes a floor or ceiling in training. */
function terrain(map: PmsMapData) {
  const solids = map.polygons.filter(p => SOLDIER_COLLIDABLE_TYPES.has(p.polyType));
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
  for (const p of solids) for (const v of p.vertices) {
    left = Math.min(left, v.x); right = Math.max(right, v.x);
    top = Math.min(top, v.y); bottom = Math.max(bottom, v.y);
  }
  const width = right - left, height = bottom - top;
  if (!(width > 0 && height > 0 && Number.isFinite(width + height))) throw Error('No usable terrain');
  const n = Math.min(256, Math.max(8, Math.ceil(width / 48)));
  const columns = Array.from({ length: n }, () => [] as PmsPolygon[]);
  const bin = (x: number) => Math.min(n - 1, Math.max(0, Math.floor((x - left) * n / width)));
  for (const p of solids) {
    const [a, b, c] = p.vertices;
    const end = bin(Math.max(a.x, b.x, c.x));
    for (let i = bin(Math.min(a.x, b.x, c.x)); i <= end; i++) columns[i].push(p);
  }
  const layers: Array<{ top: number; bottom: number }> = [];
  function gap(x: number, y: number, floor: boolean) {
    if (x < left || x > right) return 999;
    layers.length = 0;
    if (x === right) x -= 1e-5;
    for (const p of columns[bin(x)]) {
      let a = Infinity, b = -Infinity;
      for (let i = 0; i < 3; i++) {
        const u = p.vertices[i], v = p.vertices[(i + 1) % 3];
        if ((u.x <= x) === (v.x <= x)) continue;
        const z = u.y + (v.y - u.y) * (x - u.x) / (v.x - u.x);
        a = Math.min(a, z); b = Math.max(b, z);
      }
      if (b > a) layers.push({ top: a, bottom: b });
    }
    if (!layers.length) return 999;
    layers.sort((a, b) => a.top - b.top);
    let answer = Infinity, a = layers[0].top, b = layers[0].bottom;
    for (let i = 1; i <= layers.length; i++) {
      const next = layers[i];
      if (next && next.top <= b + 0.001) { b = Math.max(b, next.bottom); continue; }
      const d = floor ? a - y : y - b;
      // Only a slab containing the probe can give a negative gap. An object in
      // open air has no ceiling just because a floor far below has an underside.
      if ((floor ? y <= b : y >= a) && Math.abs(d) < Math.abs(answer)) answer = d;
      if (next) { a = next.top; b = next.bottom; }
    }
    return Number.isFinite(answer) ? round(answer) : 999;
  }
  return { left, top, width, height, gap };
}

function extremities(prop: PmsProp, w: number, h: number, asset: VisualAsset, outline: number[]) {
  const c = Math.cos(prop.rotation), s = -Math.sin(prop.rotation);
  const tx = prop.x + s, ty = prop.y + 1 - c;
  const x = tx + (c * w - s * h) * 0.5, y = ty + (s * w + c * h) * 0.5;
  let floorX = x, floorY = -Infinity, roofX = x, roofY = Infinity;
  if (!outline.length || prop.rotation === 0) {
    const fy = asset.footY * h, ry = (outline[2] ?? 0) * h;
    const fx = asset.footX * w;
    floorX = tx + c * fx - s * fy; floorY = ty + s * fx + c * fy;
    roofX = tx + c * w / 2 - s * ry; roofY = ty + s * w / 2 + c * ry;
    if (roofY > floorY) { [floorX, roofX] = [roofX, floorX]; [floorY, roofY] = [roofY, floorY]; }
  } else {
    const lowerX = s * w >= 0 ? 1 : 0, lowerY = c * h >= 0 ? 3 : 2;
    for (let i = 0; i < outline.length; i += 4) {
      const bx = w * outline[i + lowerX], by = h * outline[i + lowerY];
      const ax = w * outline[i + 1 - lowerX], ay = h * outline[i + 5 - lowerY];
      const high = ty + s * ax + c * ay, low = ty + s * bx + c * by;
      if (low > floorY) { floorY = low; floorX = tx + c * bx - s * by; }
      if (high < roofY) { roofY = high; roofX = tx + c * ax - s * ay; }
    }
  }
  return { x, y, floorX, floorY, roofX, roofY };
}

type Index = Awaited<ReturnType<typeof visualAssets>>;
function extractMap(entry: MapIndexEntry, bytes: Buffer, index: Index, shapes: number[][]) {
  if (entry.limitViolationCount || entry.fileSize !== bytes.length) throw Error('Limits or stale PMS');
  const map = parsePmsFull(bytes);
  if (map.crc32 !== entry.crc32 || map.parseWarnings.length) throw Error('Changed or incomplete PMS');
  const land = terrain(map);
  const lookup = (ref: ResolvedAssetInfo) => {
    const file = ref.pngOverrideFullPath ?? ref.diskFullPath;
    const id = file ? index.byPath.get(file) : undefined;
    return id !== undefined && index.assets[id].valid ? id : -1;
  };
  const texture = lookup(entry.textureInfo);
  const names = entry.sceneryAssets.map(lookup);
  const starts = map.spawnpoints.filter(p => p.active && p.team <= 4);
  const props: number[][] = [];
  let skipped = 0;
  for (const prop of map.props) {
    if (!isPropRenderable(prop, names.length)) continue;
    const id = names[prop.style - 1];
    const w = (prop.width || 64) * prop.scaleX, h = (prop.height || 64) * prop.scaleY;
    if (id < 0 || !Number.isFinite(w + h + prop.rotation + prop.x + prop.y) || !w || !h) { skipped++; continue; }
    const p = extremities(prop, w, h, index.assets[id], shapes[id]);
    let nearest = 999 * 999;
    for (const start of starts) nearest = Math.min(nearest, (start.x - p.x) ** 2 + (start.y - p.y) ** 2);
    props.push([id, clamp((p.x - land.left) / land.width), clamp((p.y - land.top) / land.height),
      Math.max(0.01, round(Math.abs(w))), Math.max(0.01, round(Math.abs(h))), Math.round(prop.rotation * 1e5) / 1e5,
      prop.level, land.gap(p.floorX, p.floorY, true), round(Math.sqrt(nearest)), prop.alpha, Number(w < 0),
      prop.color.r, prop.color.g, prop.color.b, land.gap(p.roofX, p.roofY, false)]);
  }
  return { texture, props, skipped };
}

export async function prepareVisualDataset(dir: string, progress?: (done: number, total: number) => void) {
  const config = normalizeConfig(fs.existsSync('data/config.json') ?
    JSON.parse(fs.readFileSync('data/config.json', 'utf8').replace(/^\uFEFF/, '')) : {});
  const users = new UserDataStore(path.resolve('data/user-data.json'));
  const home = path.resolve('data/generator'), modeOf = modeReader(home);
  const cache = path.join(dir, 'index');
  fs.mkdirSync(cache, { recursive: true });
  const scanner = new SoldatMapScanner(config.soldatPath, config.extraSources, config.customRules,
    cache, path.join(cache, 'thumbnails'), config.builtinPrefixOverrides);
  try {
    await scanner.scanAsync(true);
    const entries = scanner.getAllEntries().map(e => ({ ...e, ...users.get(e.id) }));
    const { labels: manual, excluded: barred } = trainingLibrary(home, entries);
    const families = groupFamilies(entries);
    const index = await visualAssets(dir, scanner.getResolver(), (n, t) => progress?.(n, t + entries.length));
    const shapes = outlines(dir, index.assets);
    const out = fs.openSync(path.join(dir, 'maps.jsonl.tmp'), 'w');
    let used = 0, excluded = 0, props = 0, skipped = 0, missing = 0, holdout = 0, processed = 0;
    const failures: string[] = [];
    try {
      for (const family of families) {
        const rows = [];
        for (const entry of family.entries) {
          if (processed++ % 128 === 0) {
            progress?.(index.assets.length + processed - 1, index.assets.length + entries.length);
            await setImmediate();
          }
          const label = manual.get(entry.id);
          const mode = generatorMode(modeOf(entry, label));
          if (mode === 'exclude' || barred(entry)) { excluded++; continue; }
          try {
            const row = extractMap(entry, fs.readFileSync(entry.fullPath), index, shapes);
            rows.push({ mode, weight: trainingWeight(label?.rating), holdout: family.holdout,
              texture: row.texture, props: row.props });
            used++;
            props += row.props.length;
            skipped += row.skipped;
            if (row.texture < 0) missing++;
            if (family.holdout) holdout++;
          } catch (e) { failures.push(entry.baseName + '\t' + (e instanceof Error ? e.message : 'unreadable')); }
        }
        for (const row of rows) {
          row.weight /= rows.length;
          fs.writeSync(out, JSON.stringify(row) + '\n');
        }
      }
    } finally { fs.closeSync(out); }
    fs.renameSync(path.join(dir, 'maps.jsonl.tmp'), path.join(dir, 'maps.jsonl'));
    fs.writeFileSync(path.join(dir, 'maps-failed.log'), failures.join('\n'));
    const stats = { maps: entries.length, assets: index.assets.length, used, holdout, props,
      validAssets: index.assets.filter(a => a.valid).length, wrongExtension: index.assets.filter(a => a.wrongExtension).length,
      scenery: index.assets.filter(a => a.kind === 'scenery').length, textures: index.assets.filter(a => a.kind === 'texture').length,
      edges: index.assets.filter(a => a.kind === 'edge').length, paired: index.assets.filter(a => a.edge !== undefined).length,
      skippedProps: skipped, missingTextures: missing, excluded, failed: failures.length };
    fs.writeFileSync(path.join(dir, 'dataset.json'), JSON.stringify(stats, null, 2));
    console.log('Visual maps', stats);
    progress?.(index.assets.length + entries.length, index.assets.length + entries.length);
    return stats;
  } finally { scanner['sqliteCache'].close(); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const start = Date.now();
  await prepareVisualDataset(path.resolve('data/generator/visual-cache'), (done, total) => {
    console.log('Visual dataset', done, total, Math.round((Date.now() - start) / 1000), 's');
  });
}
