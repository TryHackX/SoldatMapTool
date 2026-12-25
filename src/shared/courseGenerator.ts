import { makeQuadPolys } from './emptyMap';
import type { ClimbGeometryProfile } from './climbSamples';
import { type PmsPolygon, SOLDAT_MAP_LIMITS } from './pmsParser';
import { SOLDIER_COLLISION } from './soldatConstants';

export type CourseMode = 'climb' | 'ctf' | 'trenchwars' | 'symmetric';
export type ClimbDifficulty = 'relaxed' | 'race' | 'expert';
type Point = { x: number; y: number };

export interface CourseSettings {
  seed: number;
  profile?: ClimbGeometryProfile;
  spacing: number;
  deadly: number;
  hurt: number;
  bounce: number;
}
export const DEFAULT_COURSE: CourseSettings = { seed: 42, spacing: 96, deadly: 10, hurt: 8, bounce: 18 };

function randomStream(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function surfaceTile(x: number, y: number, width: number, depth: number, type = 0, rebound = 1.45) {
  const colors: Record<number, [number, number, number]> = {
    0: [155, 170, 165], 5: [206, 72, 65], 7: [217, 154, 83], 18: [128, 174, 214],
  };
  const [r, g, b] = colors[type];
  return makeQuadPolys(x - width / 2, y, x + width / 2, y + depth, {
    polyType: type, bounciness: type === 18 ? rebound : 1,
    topColor: { r, g, b, a: 255 },
    bottomColor: { r: Math.round(r * 0.55), g: Math.round(g * 0.55), b: Math.round(b * 0.55), a: 255 },
  });
}

function clamp(value: number, min: number, max: number) {
  return Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : min;
}

/** Sample by travelled world distance, independent of pointer-event rate. */
export function sampleCoursePath(path: readonly Point[], spacing: number, nextSpacing?: () => number): Point[] {
  if (!path.length || path.some(p => !Number.isFinite(p.x) || !Number.isFinite(p.y))) return [];
  let step = clamp(nextSpacing?.() ?? spacing, 36, 180);
  const samples = [path[0]];
  let untilNext = step;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], b = path[i];
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    for (; untilNext <= length; untilNext += step) {
      const t = untilNext / length;
      // PMS stores single-precision coordinates, including when mouse sampling splits a straight segment.
      samples.push({ x: Math.fround(a.x + (b.x - a.x) * t), y: Math.fround(a.y + (b.y - a.y) * t) });
      if (samples.length * 2 > SOLDAT_MAP_LIMITS.maxPolys) return [];
      if (nextSpacing) step = clamp(nextSpacing(), 36, 180);
    }
    untilNext -= length;
  }
  const end = path[path.length - 1], last = samples[samples.length - 1];
  if (Math.hypot(end.x - last.x, end.y - last.y) > step * 0.48) samples.push(end);
  return samples.length * 2 <= SOLDAT_MAP_LIMITS.maxPolys ? samples : [];
}

function buildPlatforms(samples: Point[], settings: CourseSettings): PmsPolygon[] {
  const rand = randomStream(settings.seed);
  const weights = [settings.deadly, settings.hurt, settings.bounce].map(n => clamp(n, 0, 100));
  const total = Math.max(100, weights.reduce((a, b) => a + b, 0));
  // Endpoints are promised safe: no hazard may reach an end tile or the room a soldier needs to stand on it. A pit
  // under a middle platform of a steep route, or a hurt tile beside a close finish, would otherwise overlap it.
  const endHalf = clamp(settings.spacing, 36, 180) * 0.78 / 2 + SOLDIER_COLLISION.width / 2;
  const reserved = [samples[0], samples[samples.length - 1]].map(p => ({
    left: p.x - endHalf, right: p.x + endHalf, top: p.y - SOLDIER_COLLISION.height, bottom: p.y + 14,
  }));
  const touchesEnd = (x: number, y: number, width: number, depth: number) => reserved.some(r =>
    x - width / 2 < r.right && x + width / 2 > r.left && y < r.bottom && y + depth > r.top);
  return samples.flatMap((p, i) => {
    const roll = rand() * total;
    const end = i === 0 || i === samples.length - 1;
    let type = 0;
    if (!end) {
      if (roll < weights[0]) type = 5;
      else if (roll < weights[0] + weights[1]) type = 7;
      else if (roll < weights[0] + weights[1] + weights[2]) type = 18;
    }
    const width = clamp(settings.spacing, 36, 180) * (end ? 0.78 : 0.24 + rand() * 0.38);
    // A deadly tile belongs beneath the jump. Preserve a safe foothold on the course.
    if (type === 5) {
      const foothold = surfaceTile(p.x, p.y, width, 12);
      return touchesEnd(p.x, p.y + 50, width * 1.3, 16) ? foothold : [...foothold, ...surfaceTile(p.x, p.y + 50, width * 1.3, 16, 5)];
    }
    if (type === 7 && touchesEnd(p.x, p.y, width, 14)) type = 0;
    return surfaceTile(p.x, p.y, width, type === 18 ? Math.min(20, width) : 14, type,
      type === 18 && settings.profile?.rebounds.length ? sampleRebound(settings, rand) : 1.45);
  });
}

export function drawCourse(path: readonly Point[], settings: CourseSettings) {
  const jumps = settings.profile?.jumps;
  const rand = randomStream(settings.seed);
  // Measured gaps are edge-to-edge. Add a typical tile width to place centres along the stroke.
  const stride = jumps?.length ? () => {
    const sample = jumps[Math.floor(rand() * jumps.length)];
    return settings.spacing * (0.43 + sample.gap / 96);
  } : undefined;
  const samples = sampleCoursePath(path, settings.spacing, stride);
  return samples.length < 2 ? [] : buildPlatforms(samples, settings);
}

function sampleRebound(settings: CourseSettings, rand: () => number) {
  const forces = settings.profile?.rebounds;
  return forces?.length ? forces[Math.floor(rand() * forces.length)] : 1.7 + rand() * 0.75;
}
