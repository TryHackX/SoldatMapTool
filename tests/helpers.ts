import fs from 'fs';
import path from 'path';
import os from 'os';
import { modeReader } from '../src/server/trainingModes';
import { exclusionRule } from '../src/server/trainingStore';
import { PmsMapData, PmsProp, serializePms } from '../src/shared/pmsParser';
import type { LanguageFile } from '../src/shared/i18n';

/** Polish words of the interface, keyed by the English text */
export const POLISH = (JSON.parse(fs.readFileSync(path.resolve('languages', 'pl.json'), 'utf-8')) as LanguageFile).texts;
import type { TrainingLabel } from '../src/shared/trainingLabels';

/**
 * Soldat install configured for the app (data/config.json), used by tests that read real maps.
 * Returns null when it is not available so those tests are skipped instead of failing.
 */
export function findSoldatRoot(): string | null {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.resolve('data', 'config.json'), 'utf-8'));
    const root = typeof cfg.soldatPath === 'string' ? cfg.soldatPath : '';
    if (root && fs.existsSync(path.join(root, 'maps'))) return root;
  } catch {
    // Not configured
  }
  return null;
}

export function findSoldatMapsDir(): string | null {
  const root = findSoldatRoot();
  return root ? path.join(root, 'maps') : null;
}

/**
 * Real maps for an optional installation check. `skip` is false when there is something to check, otherwise the
 * reason to pass to `test(name, { skip }, ...)`, so a missing game folder shows up as a named skip and never as a
 * passing test that checked nothing. With `names`, only those maps (any letter case); without, every .pms file.
 */
export function findRealMaps(
  names?: readonly string[]
): { dir: string; files: string[]; missing: string[]; skip: false } | { skip: string } {
  const dir = findSoldatMapsDir();
  if (!dir) return { skip: 'optional real-map check: no Soldat folder with maps/ in data/config.json' };
  let onDisk: string[];
  try {
    onDisk = fs.readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.pms'));
  } catch {
    return { skip: `optional real-map check: cannot read ${dir}` };
  }
  const files = names
    ? names.flatMap((name) => onDisk.find((f) => f.toLowerCase() === name.toLowerCase()) ?? [])
    : onDisk;
  if (!files.length) {
    return { skip: `optional real-map check: ${names ? names.join(', ') : 'no .pms files'} not found in ${dir}` };
  }
  const missing = (names ?? []).filter((name) => !onDisk.some((f) => f.toLowerCase() === name.toLowerCase()));
  return { dir, files, missing, skip: false };
}

/**
 * Builds a small but complete PMS v11 file in memory.
 */
export function buildSyntheticPms(opts: {
  props?: number;
  scenery?: string[];
  colliders?: number;
  spawns?: number;
  invalidLevelOnProp?: number;
  title?: string;
  propPositions?: Array<{ x: number; y: number }>;
  propSizes?: Array<{ width: number; height: number; scale?: number }>;
}): Uint8Array {
  const scenery = (opts.scenery ?? ['a.png']).map((filename, i) => ({
    index: i + 1,
    filename,
    date: 123456 + i,
    usedCount: 0,
  }));
  const color = { r: 200, g: 100, b: 50, a: 255 };
  const vertex = (x: number, y: number) => ({ x, y, z: 1, rhw: 1, color, u: 0, v: 0 });
  const props: PmsProp[] = [];
  for (let i = 0; i < (opts.props ?? 0); i++) {
    props.push({
      index: i,
      active: true,
      style: (i % Math.max(1, scenery.length)) + 1,
      width: opts.propSizes?.[i]?.width ?? 32,
      height: opts.propSizes?.[i]?.height ?? 16,
      x: opts.propPositions?.[i]?.x ?? i * 40,
      y: opts.propPositions?.[i]?.y ?? -20,
      rotation: 0,
      scaleX: opts.propSizes?.[i]?.scale ?? 1,
      scaleY: opts.propSizes?.[i]?.scale ?? 1,
      alpha: 255,
      color: { r: 255, g: 255, b: 255, a: 255 },
      level: opts.invalidLevelOnProp === i ? 7 : i % 3,
    });
  }
  const sectorsNum = 1;
  const map: PmsMapData = {
    version: 11,
    mapName: opts.title ?? 'Synthetic test map',
    texture: 'default.bmp',
    bgColorTop: { r: 10, g: 20, b: 30, a: 255 },
    bgColorBtm: { r: 40, g: 50, b: 60, a: 255 },
    startJet: 100,
    startJetGame: 119,
    grenadePacks: 1,
    medikits: 1,
    weather: 0,
    steps: 0,
    randomId: 42,
    sectorsDivision: 128,
    sectorsNum,
    sectorsPolys: Array.from({ length: (2 * sectorsNum + 1) ** 2 }, () => new Uint16Array(0)),
    polygons: [
      {
        vertices: [vertex(0, 0), vertex(100, 0), vertex(0, 100)],
        normals: [
          { x: 0, y: 1, z: 1 },
          { x: 0, y: 1, z: 1 },
          { x: 0, y: 1, z: 1 },
        ],
        polyType: 0,
        bounciness: 0,
      },
    ],
    props,
    scenery,
    colliders: Array.from({ length: opts.colliders ?? 0 }, (_, i) => ({
      index: i,
      active: true,
      x: i * 10,
      y: 5,
      radius: 20,
    })),
    spawnpoints: Array.from({ length: opts.spawns ?? 0 }, (_, i) => ({
      index: i,
      active: true,
      x: i * 10,
      y: -5,
      team: i % 3,
    })),
    waypoints: [],
    polyBounds: { left: 0, right: 100, top: 0, bottom: 100, width: 100, height: 100 },
    fullBounds: { left: 0, right: 100, top: 0, bottom: 100, width: 100, height: 100 },
    crc32: 0,
    parseWarnings: [],
  };
  return serializePms(map);
}

type JudgedMap = { id: string; crc32: number; fileSize: number };
/** The owner's word on some maps, as trainingStore.ts gives it. `gone`: excluded files whose map left the library. */
/** The modes of maps where no map recognition was trained. */
export const modeByName = modeReader(path.join(os.tmpdir(), 'sms-no-recognition'));

export function judged(entries: readonly JudgedMap[], labels: Map<string, TrainingLabel>, gone: readonly Omit<JudgedMap, 'id'>[] = []) {
  return { labels, excluded: exclusionRule([
    ...entries.map(({ id, crc32, fileSize }) => ({ crc32, fileSize, mode: labels.get(id)?.mode })),
    ...gone.map(file => ({ ...file, mode: 'exclude' })),
  ]) };
}
