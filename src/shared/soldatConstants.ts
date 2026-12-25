/** Terrain that can collide with at least one soldier, including conditional team and flag walls. */
export const SOLDIER_COLLIDABLE_TYPES = new Set([0, 2, 4, 5, 6, 7, 8, 9, 11, 13, 15, 17, 18, 19, 20, 21, 22]);

/** Terrain that stops every player (`PolyMap.pas`): without the team walls (11, 13, 15, 17) and the wall for the flag carrier (21) */
export const SOLID_FOR_EVERY_PLAYER = new Set([0, 2, 4, 5, 6, 7, 8, 9, 18, 19, 20, 22]);

/** Polygons a climb is made hard with, by which maps without a category are told apart. Bouncy ones hurt nobody but belong
 * to them: without them the guess agrees with fewer of the owner's categories. */
export const HAZARD_TYPES: ReadonlySet<number> = new Set([5, 6, 7, 9, 18]);

export function doesPolyCollideSoldier(
  polyType: number,
  team: 1 | 2 | 3 | 4,
  carryingFlag: boolean
): boolean {
  if (polyType === 1 || polyType === 3 || polyType === 23 || polyType === 24 || polyType === 25) {
    return false;
  }
  if (polyType === 10 || polyType === 12 || polyType === 14 || polyType === 16) {
    return false;
  }
  if (polyType === 11) return team === 1;
  if (polyType === 13) return team === 2;
  if (polyType === 15) return team === 3;
  if (polyType === 17) return team === 4;
  if (polyType === 21) return carryingFlag;
  if (polyType === 22) return !carryingFlag;
  return true;
}

export interface RgbaColor {
  r: number;
  g: number;
  b: number;
  a: number;
}

export interface PolyTypeMeta {
  id: number;
  key: string;
  nameEn: string;
  color: string; // Hex color for tactical physics overlay
  isBackground?: boolean;
  isSpecial: boolean;
}

export const POLY_TYPES: Record<number, PolyTypeMeta> = {
  0:  { id: 0,  key: 'NORMAL',                nameEn: 'Normal',                color: '#94a3b8', isSpecial: false },
  1:  { id: 1,  key: 'ONLY_BULLETS',          nameEn: 'Only Bullets Collide',  color: '#fbbf24', isSpecial: true },
  2:  { id: 2,  key: 'ONLY_PLAYER',           nameEn: 'Only Players Collide',  color: '#38bdf8', isSpecial: true },
  3:  { id: 3,  key: 'DOESNT_COLLIDE',        nameEn: "Doesn't Collide",       color: '#a855f7', isSpecial: true },
  4:  { id: 4,  key: 'ICE',                   nameEn: 'Ice',                   color: '#67e8f9', isSpecial: true },
  5:  { id: 5,  key: 'DEADLY',                nameEn: 'Deadly',                color: '#ef4444', isSpecial: true },
  6:  { id: 6,  key: 'BLOODY_DEADLY',         nameEn: 'Bloody Deadly',         color: '#dc2626', isSpecial: true },
  7:  { id: 7,  key: 'HURTS',                 nameEn: 'Hurts',                 color: '#f97316', isSpecial: true },
  8:  { id: 8,  key: 'REGENERATES',           nameEn: 'Regenerates',           color: '#22c55e', isSpecial: true },
  9:  { id: 9,  key: 'LAVA',                  nameEn: 'Lava',                  color: '#ff4500', isSpecial: true },
  10: { id: 10, key: 'ALPHA_BULLETS',         nameEn: 'Alpha Bullets',         color: '#fca5a5', isSpecial: true },
  11: { id: 11, key: 'ALPHA_PLAYER',          nameEn: 'Alpha Players',         color: '#f87171', isSpecial: true },
  12: { id: 12, key: 'BRAVO_BULLETS',         nameEn: 'Bravo Bullets',         color: '#93c5fd', isSpecial: true },
  13: { id: 13, key: 'BRAVO_PLAYER',          nameEn: 'Bravo Players',         color: '#60a5fa', isSpecial: true },
  14: { id: 14, key: 'CHARLIE_BULLETS',       nameEn: 'Charlie Bullets',       color: '#fde047', isSpecial: true },
  15: { id: 15, key: 'CHARLIE_PLAYER',        nameEn: 'Charlie Players',       color: '#eab308', isSpecial: true },
  16: { id: 16, key: 'DELTA_BULLETS',         nameEn: 'Delta Bullets',         color: '#86efac', isSpecial: true },
  17: { id: 17, key: 'DELTA_PLAYER',          nameEn: 'Delta Players',         color: '#4ade80', isSpecial: true },
  18: { id: 18, key: 'BOUNCY',                nameEn: 'Bouncy',                color: '#ec4899', isSpecial: true },
  19: { id: 19, key: 'EXPLOSIVE',             nameEn: 'Explosive',             color: '#f59e0b', isSpecial: true },
  20: { id: 20, key: 'HURTS_FLAGGERS',        nameEn: 'Hurts Flaggers',        color: '#fb7185', isSpecial: true },
  21: { id: 21, key: 'FLAGGER_COLLIDES',      nameEn: 'Only Flagger Collides', color: '#e879f9', isSpecial: true },
  22: { id: 22, key: 'NON_FLAGGER_COLLIDES',  nameEn: 'Non-Flagger Collides',  color: '#c084fc', isSpecial: true },
  23: { id: 23, key: 'FLAG_COLLIDES',         nameEn: 'Flag Object Collides',  color: '#f472b6', isSpecial: true },
  24: { id: 24, key: 'BACKGROUND',            nameEn: 'Background',            color: '#64748b', isBackground: true, isSpecial: false },
  25: { id: 25, key: 'BACKGROUND_TRANSITION', nameEn: 'Background Transition', color: '#475569', isBackground: true, isSpecial: false },
};

export type SpawnCategory = 'spawn' | 'flag' | 'bonus' | 'weapon';

export interface SpawnTypeMeta {
  team: number;
  category: SpawnCategory;
  nameEn: string;
  shortLabel: string;
  color: string;
}

export const SPAWN_TYPES: Record<number, SpawnTypeMeta> = {
  0:  { team: 0,  category: 'spawn',  nameEn: 'General Spawn (DM/PM/RM)', shortLabel: 'DM',   color: '#f8fafc' },
  1:  { team: 1,  category: 'spawn',  nameEn: 'Alpha Spawn (Red)',  shortLabel: 'A',    color: '#ef4444' },
  2:  { team: 2,  category: 'spawn',  nameEn: 'Bravo Spawn (Blue)', shortLabel: 'B',    color: '#3b82f6' },
  3:  { team: 3,  category: 'spawn',  nameEn: 'Charlie Spawn (Yellow)',   shortLabel: 'C',    color: '#eab308' },
  4:  { team: 4,  category: 'spawn',  nameEn: 'Delta Spawn (Green)',   shortLabel: 'D',    color: '#22c55e' },
  5:  { team: 5,  category: 'flag',   nameEn: 'Alpha Flag (Red)',  shortLabel: 'FL-A', color: '#ef4444' },
  6:  { team: 6,  category: 'flag',   nameEn: 'Bravo Flag (Blue)', shortLabel: 'FL-B', color: '#3b82f6' },
  7:  { team: 7,  category: 'bonus',  nameEn: 'Grenade Kit',   shortLabel: 'GRN',  color: '#16a34a' },
  8:  { team: 8,  category: 'bonus',  nameEn: 'Medikit',      shortLabel: 'MED',  color: '#f43f5e' },
  9:  { team: 9,  category: 'bonus',  nameEn: 'Cluster Grenades',        shortLabel: 'CLS',  color: '#eab308' },
  10: { team: 10, category: 'bonus',  nameEn: 'Vest',        shortLabel: 'VST',  color: '#38bdf8' },
  11: { team: 11, category: 'bonus',  nameEn: 'Flame God (Flamer)',     shortLabel: 'FLM',  color: '#f97316' },
  12: { team: 12, category: 'bonus',  nameEn: 'Berserker',               shortLabel: 'BER',  color: '#ef4444' },
  13: { team: 13, category: 'bonus',  nameEn: 'Predator (Invisibility)', shortLabel: 'PRD', color: '#a855f7' },
  14: { team: 14, category: 'flag',   nameEn: 'Yellow Flag (PM / HTF)',  shortLabel: 'FL-Y', color: '#facc15' },
  15: { team: 15, category: 'weapon', nameEn: 'Rambo Bow',   shortLabel: 'BOW',  color: '#fbbf24' },
  16: { team: 16, category: 'weapon', nameEn: 'Stationary Gun (M2)', shortLabel: 'M2',  color: '#94a3b8' },
};

export const WEATHER_NAMES: Record<number, string> = {
  0: 'No weather',
  1: 'Rain',
  2: 'Sandstorm',
  3: 'Snow',
};

export const STEPS_NAMES: Record<number, string> = {
  0: 'Hard ground (metal/stone)',
  1: 'Soft ground (dirt/grass)',
  2: 'No footstep sounds',
};

/**
 * Standing / moving Soldat player collision box (OpenSoldat Control.pas / PolyMap.pas):
 * probes extend 3.5 world units left and right of centre (7 units wide) and 14 units up from the feet.
 */
export const SOLDIER_COLLISION = {
  halfWidth: 3.5,
  width: 7,
  height: 14,
} as const;

export const WAYPOINT_ACTION_NAMES_EN: Record<number, string> = {
  0: 'None',
  1: 'Stop and camp',
  2: 'Wait 1 second',
  3: 'Wait 5 seconds',
  4: 'Wait 10 seconds',
  5: 'Wait 15 seconds',
  6: 'Wait 20 seconds',
};

