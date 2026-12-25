import type { PmsPolygon } from './pmsParser';
import { triangleOverlapsBox } from './pmsCompiler';
import { doesPolyCollideSoldier } from './soldatConstants';

/** The game's own contact between a soldier and the ground (OpenSoldat, Sprites.pas and PolyMap.pas), polygon by polygon.
 * soldierMotion.ts moves a rounded body over the whole ground, which is what a playtest needs. Here every inner edge and
 * every corner counts as it does in the game, so this is what tells where he gets stuck. */

const TILE = 32;
const RUN = 0.118, RUN_LIFT = RUN / 6, AIR = 0.03, GRAVITY = 0.06, DRAG = 0.99, FRICTION = 0.97;
/** The speed below which a standing soldier stays where he is, and how steep an edge may be to hold him. */
const SLIDE = 0.2;
const MAX_SPEED = 11;
/** A corner nearer than this to the point between his feet pushes him one unit away. */
export const CORNER_REACH = 3;
/** The point between the feet stands this far above the floor. */
export const FEET = 2;

/** The polygons that stop a soldier without a flag, on a grid. */
export class ContactGround {
  /** Per polygon: three corners, then the three inward unit normals of its edges. */
  readonly shape: Float64Array;
  readonly bounce: Float64Array;
  readonly types: Uint8Array;
  private readonly tiles = new Map<number, number[]>();

  constructor(polygons: readonly PmsPolygon[]) {
    this.shape = new Float64Array(polygons.length * 12);
    this.bounce = new Float64Array(polygons.length);
    this.types = Uint8Array.from(polygons, (p) => p.polyType);
    polygons.forEach(({ vertices: [a, b, c], normals, polyType }, i) => {
      if (!doesPolyCollideSoldier(polyType, 1, false) || ![a, b, c].every((v) => Math.abs(v.x) < 1e6 && Math.abs(v.y) < 1e6)) return;
      this.shape.set([a.x, a.y, b.x, b.y, c.x, c.y], i * 12);
      normals.forEach((n, k) => {
        const length = Math.hypot(n.x, n.y) || 1;
        this.shape.set([n.x / length, n.y / length], i * 12 + 6 + 2 * k);
        if (k === 2) this.bounce[i] = length;
      });
      const x0 = Math.floor((Math.min(a.x, b.x, c.x) - CORNER_REACH) / TILE), x1 = Math.floor((Math.max(a.x, b.x, c.x) + CORNER_REACH) / TILE);
      const y0 = Math.floor((Math.min(a.y, b.y, c.y) - CORNER_REACH) / TILE), y1 = Math.floor((Math.max(a.y, b.y, c.y) + CORNER_REACH) / TILE);
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        if ((x1 > x0 || y1 > y0) && !triangleOverlapsBox(a, b, c, x * TILE - CORNER_REACH, y * TILE - CORNER_REACH, (x + 1) * TILE + CORNER_REACH, (y + 1) * TILE + CORNER_REACH)) continue;
        const key = x * 0x100000 + y, list = this.tiles.get(key);
        if (list) list.push(i); else this.tiles.set(key, [i]);
      }
    });
  }

  near(x: number, y: number): readonly number[] {
    return this.tiles.get(Math.floor(x / TILE) * 0x100000 + Math.floor(y / TILE)) ?? [];
  }
  /** The first polygon in the order of the file that a point lies in, or -1. */
  at(x: number, y: number): number {
    const s = this.shape;
    for (const i of this.near(x, y)) {
      const o = i * 12, px = x - s[o], py = y - s[o + 1];
      const ab = (s[o + 2] - s[o]) * py - (s[o + 3] - s[o + 1]) * px > 0;
      if ((s[o + 4] - s[o]) * py - (s[o + 5] - s[o + 1]) * px > 0 === ab) continue;
      if ((s[o + 4] - s[o + 2]) * (y - s[o + 3]) - (s[o + 5] - s[o + 3]) * (x - s[o + 2]) > 0 === ab) return i;
    }
    return -1;
  }
  /** The edge of a polygon nearest to a point: its number and the distance to its line. */
  nearestEdge(i: number, x: number, y: number): { edge: number; distance: number } {
    let edge = 0, distance = Infinity;
    for (let k = 0; k < 3; k++) {
      const d = this.lineDistance(i, k, x, y);
      if (d < distance) { distance = d; edge = k; }
    }
    return { edge, distance };
  }
  lineDistance(i: number, k: number, x: number, y: number) {
    const s = this.shape, a = i * 12 + 2 * k, b = i * 12 + 2 * ((k + 1) % 3), dx = s[b] - s[a], dy = s[b + 1] - s[a + 1], length = Math.hypot(dx, dy);
    return length ? Math.abs((x - s[a]) * dy - (y - s[a + 1]) * dx) / length : Math.hypot(x - s[a], y - s[a + 1]);
  }
}

export interface WalkKeys { move: -1 | 0 | 1; jump?: boolean; crouch?: boolean }

/** One soldier on foot, moved tick by tick of 1/60 s. `x`, `y`: the point between his feet. */
export class Walker {
  vx = 0; vy = 0;
  grounded = false;
  /** What touched him in the last tick. `body`: the ground came nearer than three units to his middle, which stops him dead. */
  readonly touched = { feet: -1, head: -1, body: -1, corner: -1 };
  private fx = 0; private fy = 0;
  private lastX: number; private lastY: number;
  /** Ticks since a jump to the side began, 0 without one. */
  private leap = 0;

  constructor(private readonly ground: ContactGround, public x: number, public y: number) { this.lastX = x; this.lastY = y; }

  place(x: number, y: number) {
    this.x = this.lastX = x; this.y = this.lastY = y;
    this.vx = this.vy = this.fx = this.fy = 0;
    this.leap = 0; this.grounded = false;
  }

  tick({ move, jump, crouch }: WalkKeys) {
    this.fy += GRAVITY;
    this.lastX = this.x; this.lastY = this.y;
    this.vx += this.fx; this.vy += this.fy;
    this.x += this.vx; this.y += this.vy;
    this.vx *= DRAG; this.vy *= DRAG;
    this.fx = this.fy = 0;

    const standing = !move && !jump;
    if (jump && move) {
      if (this.leap >= 12 && this.grounded) this.leap = 0;
      if (this.leap || this.grounded) this.leap++;
      if (this.leap > 3 && this.leap < 11) { this.fx = 0.3 * move; this.fy = -0.25; }
    } else {
      this.leap = 0;
      if (move) {
        this.fx = move * (this.grounded ? (crouch ? RUN / 0.6 : RUN) : AIR);
        if (this.grounded && !crouch) this.fy = -RUN_LIFT;
      }
    }

    const { ground, touched } = this;
    touched.feet = touched.head = touched.body = touched.corner = -1;
    this.probe(-3.5, -12, true, false, false);
    this.probe(3.5, -12, true, false, false);
    // The foot in front is held a little higher, and one that already stands in the ground is too.
    const inGround = (dx: number) => ground.at(this.x + dx, this.y + 1.9) >= 0;
    const right = inGround(2) ? 0.25 : 0, left = move || inGround(-2) ? 0.25 : 0;
    this.grounded = this.probe(2, 2 - right, false, standing, !!crouch) || this.probe(-2, 2 - left, false, standing, !!crouch);
    this.body();
    this.grounded = this.corner() || this.grounded;
    this.vx = Math.max(-MAX_SPEED, Math.min(MAX_SPEED, this.vx));
    this.vy = Math.max(-MAX_SPEED, Math.min(MAX_SPEED, this.vy));
  }

  /** CheckMapCollision: a single point of the soldier, one tick ahead of him. In a polygon it is pushed out through the nearest
   * of its three edges, whether that is the floor or an edge inside the ground. */
  private probe(dx: number, dy: number, head: boolean, standing: boolean, crouch: boolean): boolean {
    const { ground } = this, x = this.x + dx + this.vx, y = this.y + dy + this.vy, i = ground.at(x, y);
    if (i < 0) return false;
    this.touched[head ? 'head' : 'feet'] = i;
    const { edge, distance } = ground.nearestEdge(i, x, y), nx = ground.shape[i * 12 + 6 + 2 * edge], ny = ground.shape[i * 12 + 7 + 2 * edge];
    const speed = Math.hypot(this.vx, this.vy);
    let push = Math.min(distance, speed);
    if (!head || this.vy < 0 || Math.abs(this.vx) > SLIDE) {
      this.lastX = this.x; this.lastY = this.y;
      this.x -= nx * push; this.y -= ny * push;
      if (ground.types[i] === 18) push = ground.bounce[i] * speed;
      this.vx -= nx * push; this.vy -= ny * push;
    }
    if (head) return true;
    const slippery = ground.types[i] === 4 || ground.types[i] === 18;
    if (standing) {
      if (Math.abs(this.vx) < SLIDE && ny > SLIDE) { this.x = this.lastX; this.y = this.lastY; this.fy -= GRAVITY; }
      if (ny > SLIDE && !slippery) { this.fx -= this.vx; this.vx = this.vy = 0; }
    } else {
      this.vx *= crouch ? 0.85 : FRICTION; this.vy *= FRICTION;
    }
    return true;
  }

  /** CheckRadiusMapCollision: ground that comes within three units of his middle puts him back where he was. */
  private body() {
    const { ground } = this, steps = Math.max(1, Math.trunc(Math.hypot(this.vx, this.vy))), s = ground.shape;
    let x = this.x, y = this.y - 4;
    for (let step = 0; step < steps; step++) {
      x += this.vx / steps; y += this.vy / steps;
      for (const i of ground.near(x, y)) for (let k = 0; k < 3; k++) {
        const px = x - 3 * s[i * 12 + 6 + 2 * k], py = y - 3 * s[i * 12 + 7 + 2 * k];
        if (![0, 1, 2].every((e) => s[i * 12 + 6 + 2 * e] * (px - s[i * 12 + 2 * e]) + s[i * 12 + 7 + 2 * e] * (py - s[i * 12 + 1 + 2 * e]) >= 0)) continue;
        const { edge } = ground.nearestEdge(i, x, y), d = ground.lineDistance(i, edge, px, py);
        this.touched.body = i;
        this.x = this.lastX; this.y = this.lastY;
        this.vx = this.fx - d * s[i * 12 + 6 + 2 * edge]; this.vy = this.fy - d * s[i * 12 + 7 + 2 * edge];
        return;
      }
    }
  }

  /** CheckMapVerticesCollision: one unit away from the first corner of a polygon that is near enough. */
  private corner(): boolean {
    const s = this.ground.shape;
    for (const i of this.ground.near(this.x, this.y)) for (let k = 0; k < 3; k++) {
      const dx = this.x - s[i * 12 + 2 * k], dy = this.y - s[i * 12 + 1 + 2 * k], d = Math.hypot(dx, dy);
      if (d >= CORNER_REACH) continue;
      this.touched.corner = i;
      if (d) { this.x += dx / d; this.y += dy / d; }
      return true;
    }
    return false;
  }
}
