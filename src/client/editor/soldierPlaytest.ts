import type { PmsMapData } from '@shared/pmsParser';
import { HEALS, HURTS, KILLS, moveSoldier, touchTable, type SoldierBody, type SoldierKeys, type SoldierTeam } from '@shared/soldierMotion';
import type { EditorSpatialIndex } from './spatialIndex';

export type SoldierPlaytestInput = SoldierKeys;

export interface SoldierPlaytestState extends SoldierBody {
  active: boolean;
  facing: 1 | -1;
  crouching: boolean;
  jetpacking: boolean;
  team: SoldierTeam;
  carryingFlag: boolean;
  hazardState: 'none' | 'hurts' | 'deadly' | 'regen';
  spawnX: number;
  spawnY: number;
  trail: Array<{ x: number; y: number }>;
}

const TOUCH = new Map<string, Uint8Array>();
function touchOf(team: SoldierTeam, carryingFlag: boolean): Uint8Array {
  const key = `${team}${carryingFlag}`;
  let table = TOUCH.get(key);
  if (!table) TOUCH.set(key, (table = touchTable(team, carryingFlag)));
  return table;
}

export function createSoldierPlaytestState(
  x: number,
  y: number,
  map: PmsMapData,
  { team = 1, carryingFlag = false }: { team?: 1 | 2 | 3 | 4; carryingFlag?: boolean } = {}
): SoldierPlaytestState {
  const maxJet = Math.max(0, map.startJetGame);
  return {
    active: true,
    x,
    y,
    vx: 0,
    vy: 0,
    facing: 1,
    grounded: false,
    jump: null,
    onIce: false,
    crouching: false,
    jetpacking: false,
    team,
    carryingFlag,
    jetFuel: maxJet,
    maxJetFuel: maxJet,
    hazardState: 'none',
    spawnX: x,
    spawnY: y,
    trail: [{ x, y }],
  };
}

/** Advances the playtest by one 60 Hz tick of the game; how the soldier moves stands in soldierMotion.ts */
export function stepSoldierPlaytest(
  prev: SoldierPlaytestState,
  input: SoldierPlaytestInput,
  spatialIndex: EditorSpatialIndex
): SoldierPlaytestState {
  if (!prev.active) return prev;
  const next = { ...prev };
  const effect = moveSoldier(next, input, spatialIndex.ground, touchOf(prev.team, prev.carryingFlag));
  if (input.right !== input.left) next.facing = input.right ? 1 : -1;
  next.crouching = input.crouch;
  next.jetpacking = input.jetpack && prev.jetFuel >= 1;
  next.hazardState = effect === KILLS ? 'deadly' : effect === HURTS ? 'hurts' : effect === HEALS ? 'regen' : 'none';
  const last = prev.trail.at(-1);
  if (!last || Math.hypot(next.x - last.x, next.y - last.y) >= 4) next.trail = [...prev.trail.slice(-140), { x: next.x, y: next.y }];
  return next;
}
