import { triangleOverlapsBox } from './pmsCompiler';
import type { PmsMapData } from './pmsParser';
import { polygonSignedArea2 } from './polygonGeometry';
import { doesPolyCollideSoldier, SOLDIER_COLLISION } from './soldatConstants';
import { AIR, DRAG, GRAVITY, GROUND_DRAG, HIGH_JUMP, JET, JET_REGAIN, reboundImpulse, RUN, RUN_LIFT, SIDE_JUMP } from './soldierPhysics';

export type SoldierTeam = 1 | 2 | 3 | 4;

export interface SoldierKeys {
  left: boolean;
  right: boolean;
  jump: boolean;
  crouch: boolean;
  jetpack: boolean;
}

/** The part of a soldier that moves; x and y are the middle of the body */
export interface SoldierBody {
  x: number;
  y: number;
  vx: number;
  vy: number;
  grounded: boolean;
  onIce: boolean;
  /** The jump that has begun: direction 0 is the high one. `ticks` counts the wind-up and the pushes. */
  jump: { direction: -1 | 0 | 1; ticks: number } | null;
  jetFuel: number;
  maxJetFuel: number;
}

/** What a polygon does to a soldier who touches it, by its type */
export const PASSES = 0, STOPS = 1, HEALS = 2, HURTS = 3, KILLS = 4;

export function touchTable(team: SoldierTeam, carryingFlag: boolean): Uint8Array {
  return Uint8Array.from({ length: 256 }, (_, type) => {
    if (!doesPolyCollideSoldier(type, team, carryingFlag)) return PASSES;
    if (type === 5 || type === 6 || type === 9 || type === 19) return KILLS;
    if (type === 7 || (type === 20 && carryingFlag)) return HURTS;
    return type === 8 ? HEALS : STOPS;
  });
}

/** What the soldier has to know of a map */
export type SoldierMap = Pick<PmsMapData, 'polygons' | 'spawnpoints' | 'startJetGame'>;

const TILE = 16;
/** Tiles further out share the list of all polygons: past 2^53 adding 1 no longer changes a number */
const FAR = 1 << 20;
const COARSE = 128;
/** Numbers of a side in `sides`: the two ends' start, the way along it, its squared length, its length, the outward normal */
const SIDE = 8;
// Hard cap after bounces so a bouncy polygon can never launch the soldier through a ceiling
const MAX_SPEED_AFTER_BOUNCE = 12;

const OPEN_AIR: number[] = [];

/** The terrain of a map as a soldier meets it: for every place the polygons within his reach. Colliders are not among them:
 * they stop bullets only, recorded players walk right through them. */
export class SoldierGround {
  readonly types: Uint8Array;
  readonly bounciness: Float64Array;
  readonly sides: Float64Array;
  readonly flat: Uint8Array;
  private readonly coarse = new Map<number, number[]>();
  private readonly wide: number[] = [];
  private readonly tiles = new Map<number, number[]>();
  private lastX = NaN;
  private lastY = NaN;
  private last = OPEN_AIR;

  constructor(readonly map: SoldierMap) {
    const { polygons } = map, anybody = [1, 2, 3, 4].flatMap((t) => [touchTable(t as SoldierTeam, false), touchTable(t as SoldierTeam, true)]);
    this.types = Uint8Array.from(polygons, (p) => p.polyType);
    this.bounciness = Float64Array.from(polygons, (p) => p.bounciness);
    this.sides = new Float64Array(polygons.length * 3 * SIDE);
    this.flat = new Uint8Array(polygons.length);
    polygons.forEach(({ vertices }, i) => {
      if (!anybody.some((touch) => touch[this.types[i]]) || !vertices.every((v) => Number.isFinite(v.x + v.y))) return;
      const area2 = polygonSignedArea2(vertices[0], vertices[1], vertices[2]), winding = area2 < 0 ? -1 : 1;
      this.flat[i] = Math.abs(area2) < 1e-6 ? 1 : 0;
      for (let e = 0; e < 3; e++) {
        const a = vertices[e], b = vertices[(e + 1) % 3], dx = b.x - a.x, dy = b.y - a.y, length = Math.hypot(dx, dy);
        // Outward unit normal in Y-down space for either winding (old maps have both)
        this.sides.set([a.x, a.y, dx, dy, dx * dx + dy * dy, length, (winding * dy) / length, (-winding * dx) / length], (i * 3 + e) * SIDE);
      }
      const gx0 = Math.floor(Math.min(...vertices.map((v) => v.x)) / COARSE), gx1 = Math.floor(Math.max(...vertices.map((v) => v.x)) / COARSE);
      const gy0 = Math.floor(Math.min(...vertices.map((v) => v.y)) / COARSE), gy1 = Math.floor(Math.max(...vertices.map((v) => v.y)) / COARSE);
      if ((gx1 - gx0 + 1) * (gy1 - gy0 + 1) > 4096 || Math.max(-gx0, gx1, -gy0, gy1) > FAR / 8) {
        this.wide.push(i);
        return;
      }
      for (let gy = gy0; gy <= gy1; gy++) {
        for (let gx = gx0; gx <= gx1; gx++) {
          const key = gx * FAR + gy, list = this.coarse.get(key);
          if (list) list.push(i);
          else this.coarse.set(key, [i]);
        }
      }
    });
  }

  near(x: number, y: number): number[] {
    const tx = Math.floor(x / TILE), ty = Math.floor(y / TILE);
    if (tx === this.lastX && ty === this.lastY) return this.last;
    this.lastX = tx;
    this.lastY = ty;
    if (!(Math.abs(tx) < FAR && Math.abs(ty) < FAR)) return (this.last = OPEN_AIR);
    const key = tx * 2 * FAR + ty;
    let tile = this.tiles.get(key);
    if (!tile) this.tiles.set(key, (tile = this.lookAround(tx, ty)));
    return (this.last = tile);
  }

  /** No terrain within 48 units, for the middle of a block of 32 */
  openAround(x: number, y: number): boolean {
    for (let dy = -32; dy <= 32; dy += 32) {
      for (let dx = -32; dx <= 32; dx += 32) if (this.near(x + dx, y + dy) !== OPEN_AIR) return false;
    }
    return true;
  }

  /** One tile more on each side holds the whole body and the way it can be pushed */
  private lookAround(tx: number, ty: number): number[] {
    const left = (tx - 1) * TILE, right = (tx + 2) * TILE, top = (ty - 1) * TILE, bottom = (ty + 2) * TILE;
    const found = new Set(this.wide);
    for (let gy = Math.floor(top / COARSE); gy <= Math.floor(bottom / COARSE); gy++) {
      for (let gx = Math.floor(left / COARSE); gx <= Math.floor(right / COARSE); gx++) {
        for (const i of this.coarse.get(gx * FAR + gy) ?? []) found.add(i);
      }
    }
    const polygons = [...found].filter((i) => triangleOverlapsBox(...this.map.polygons[i].vertices, left, top, right, bottom)).sort((a, b) => a - b);
    return polygons.length ? polygons : OPEN_AIR;
  }
}

/**
 * Moves the soldier by one tick of 1/60 s and answers what the ground did to him. The body is two circles above each
 * other (7 units wide, 14 high, 9.5 crouched).
 */
export function moveSoldier(body: SoldierBody, keys: SoldierKeys, ground: SoldierGround, touch: Uint8Array): number {
  let { x, y, vx, vy, jetFuel } = body;
  const radius = SOLDIER_COLLISION.width * 0.5; // 3.5 units
  const halfH = keys.crouch ? 4.75 : SOLDIER_COLLISION.height * 0.5; // 7 units standing
  const spineHalf = Math.max(0, halfH - radius); // 3.5 standing, 1.25 crouching

  const moveDir = keys.right === keys.left ? 0 : keys.right ? 1 : -1;
  const grip = body.grounded && !body.onIce;

  // The keys held on the ground choose the jump. Letting go of the jump key ends it, also before the first push
  let jump: SoldierBody['jump'] = null;
  if (keys.jump) jump = body.jump ?? (body.grounded ? { direction: moveDir, ticks: 0 } : null);
  if (jump) {
    const kind = jump.direction === 0 ? HIGH_JUMP : SIDE_JUMP;
    jump = { direction: jump.direction, ticks: jump.ticks + 1 };
    if (jump.ticks > kind.windup) {
      vx += jump.direction * kind.forward;
      vy -= kind.up;
    }
    if (jump.ticks >= kind.windup + kind.pushes) jump = null;
  } else if (moveDir !== 0) {
    vx += moveDir * (grip ? (keys.crouch ? RUN * 0.6 : RUN) : AIR);
    if (grip) vy -= RUN_LIFT;
  } else if (grip) {
    vx = 0;
    vy = 0;
  }

  // A tick of thrust needs a full unit of fuel, and holding the key on an empty tank brings none back
  if (keys.jetpack && jetFuel >= 1) {
    vy -= JET;
    jetFuel -= 1;
  } else if (!keys.jetpack) {
    jetFuel = Math.min(body.maxJetFuel, jetFuel + JET_REGAIN);
  }
  vy += GRAVITY;

  let grounded = false, onIce = false, effect = PASSES;
  const { sides, types, flat, bounciness } = ground;

  // Sub-step integration: each step moves at most half the sphere radius, so a fast fall can never put the feet
  // sphere's centre past a floor edge (its push-out would then be rejected as "inward" and the soldier sinks)
  const subSteps = Math.max(2, Math.min(16, Math.ceil(Math.max(Math.abs(vx), Math.abs(vy)) / (radius * 0.5))));
  // From a tile without terrain around it nothing can be touched within the next 9 units
  const free = ground.near(x, y) === OPEN_AIR && Math.abs(vx) <= 8 && Math.abs(vy) <= 8;
  for (let step = 0; step < subSteps; step++) {
    x += vx / subSteps;
    y += vy / subSteps;
    if (free) continue;
    const polygons = ground.near(x, y);
    for (let k = 0; k < polygons.length; k++) {
      const poly = polygons[k], type = types[poly], contactEffect = touch[type];
      if (contactEffect === PASSES) continue;
      const first = poly * 3 * SIDE;

      for (let sphere = 0; sphere < 2; sphere++) {
        const feet = sphere === 0, sx = x, sy = y + (feet ? spineHalf : -spineHalf);

        let depth = Infinity, way = -1, inside = !flat[poly], away = false;
        for (let e = first; e < first + 3 * SIDE; e += SIDE) {
          const d = -((sx - sides[e]) * sides[e + 6] + (sy - sides[e + 1]) * sides[e + 7]);
          if (d < -radius - 1e-6) {
            away = true;
            break;
          }
          if (d < 0 || sides[e + 5] < 1e-6) inside = false;
          if (d < depth) {
            depth = d;
            way = e;
          }
        }
        if (away) continue;
        // Centre already inside the triangle (teleport, spawn in a wall): leave through the nearest edge
        if (inside) {
          const nx = sides[way + 6], ny = sides[way + 7], move = depth + radius;
          x += nx * move;
          y += ny * move;
          const inward = vx * nx + vy * ny;
          if (inward < 0) {
            vx -= inward * nx;
            vy -= inward * ny;
          }
          if (feet && ny < -0.45) grounded = true;
          continue;
        }

        for (let e = first; e < first + 3 * SIDE; e += SIDE) {
          const ax = sides[e], ay = sides[e + 1], dx = sides[e + 2], dy = sides[e + 3], lengthSq = sides[e + 4];
          const t = lengthSq < 1e-9 ? 0 : Math.max(0, Math.min(1, ((sx - ax) * dx + (sy - ay) * dy) / lengthSq));
          const toX = sx - (ax + dx * t), toY = sy - (ay + dy * t);
          if (Math.abs(toX) >= radius || Math.abs(toY) >= radius) continue;
          const distance = Math.hypot(toX, toY);
          if (distance >= radius || sides[e + 5] < 1e-4) continue;

          // Push direction out of polygon: use push vector from contact point, biased outward from its side
          const outX = sides[e + 6], outY = sides[e + 7];
          const nx = distance > 1e-4 ? toX / distance : outX, ny = distance > 1e-4 ? toY / distance : outY;
          // Only push toward the exterior side of the edge so internal mesh seams don't snag
          if (nx * outX + ny * outY < -0.15) continue;

          const pen = radius - distance;
          x += nx * pen;
          y += ny * pen;

          if (contactEffect === KILLS) effect = KILLS;
          else if (contactEffect !== STOPS && effect === PASSES) effect = contactEffect;

          const vn = vx * nx + vy * ny;
          if (vn < 0) {
            if (type === 18) {
              const impulse = reboundImpulse(vx, vy, bounciness[poly]);
              vx += impulse * nx;
              vy += impulse * ny;
              const speed = Math.hypot(vx, vy);
              if (speed > MAX_SPEED_AFTER_BOUNCE) {
                vx *= MAX_SPEED_AFTER_BOUNCE / speed;
                vy *= MAX_SPEED_AFTER_BOUNCE / speed;
              }
            } else {
              vx -= vn * nx;
              vy -= vn * ny;
            }
          }

          // Grounded if surface normal points sufficiently upward (ny < -0.45 in Y-down space)
          if (feet && ny < -0.45 && type !== 18) {
            grounded = true;
            if (type === 4) onIce = true;
          }
        }
      }
    }
  }

  const drag = grounded && !onIce ? DRAG * GROUND_DRAG : DRAG;
  body.x = x;
  body.y = y;
  body.vx = vx * drag;
  body.vy = vy * drag;
  body.grounded = grounded;
  body.onIce = onIce;
  body.jump = jump;
  body.jetFuel = jetFuel;
  return effect;
}
