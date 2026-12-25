import { type Point, pointInTriInclusive } from './polygonGeometry';
import { SOLDIER_COLLIDABLE_TYPES } from './soldatConstants';
import { HURTS, KILLS, moveSoldier, SoldierGround, touchTable, type SoldierBody, type SoldierKeys, type SoldierTeam } from './soldierMotion';
import { DRAG, GRAVITY, HIGH_JUMP, JET, SIDE_JUMP } from './soldierPhysics';

/** Side of a cell of the answer, in units of the map */
export const REACH_CELL = 8;
/** Larger maps are searched only around the middle of their starts */
const LARGEST = 32000;
/** The room around the terrain that is searched too */
const BESIDE = 64, SKY = 320;

const hold = (keys: Partial<SoldierKeys>): SoldierKeys => ({ left: false, right: false, jump: false, crouch: false, jetpack: false, ...keys });
/** What the soldier can do next. On the ground, a jump is one decision with all its pushes. */
const ACTIONS = [
  hold({}), hold({ left: true }), hold({ right: true }),
  hold({ jetpack: true }), hold({ left: true, jetpack: true }), hold({ right: true, jetpack: true }),
  hold({ jump: true }), hold({ left: true, jump: true }), hold({ right: true, jump: true }), hold({ jump: true, jetpack: true }),
  hold({ left: true, crouch: true }), hold({ right: true, crouch: true }),
  hold({}),
];
const LEFT = 1, RIGHT = 2, JETS = 3, HIGH = 6, SIDE_LEFT = 7, HIGH_JETS = 9, CRAWL = 9, REST = 12;
const jumpTicks = (action: number) => {
  const kind = action === HIGH || action === HIGH_JETS ? HIGH_JUMP : SIDE_JUMP;
  return kind.windup + kind.pushes;
};
/** Ticks without a key that show that he stands still; then he can wait there until the tank is full */
const STILL = 8;
/** The longest a key is held in one step */
const RUN_TICKS = 26, AIR_TICKS = 48;
/** The longest jump down that is followed as a whole */
const LEAP_TICKS = 600;
const GROUNDED = 64, ON_ICE = 128;

/** From here on the jets matter more than the jumps */
const MUCH_FUEL = 100;

/** How finely places are told apart: `near` the terrain, and `far` from it. `air` is the least time one key is held there. */
interface Detail { near: number; far: number; air: number }
/** One search after the other, each from every place found so far where he can stand. With jets nearly everything is found
 * at once; without them every ledge has to be met by the jump alone, and another rhythm of the keys finds more of them. */
function searchesFor(fuel: number): Detail[] {
  if (fuel >= MUCH_FUEL) return [{ near: 32, far: 64, air: 8 }, { near: 16, far: 32, air: 8 }];
  if (fuel >= 1) return [{ near: 16, far: 32, air: 8 }, { near: 8, far: 16, air: 8 }];
  return [{ near: 8, far: 32, air: 8 }, { near: 4, far: 16, air: 8 }, { near: 4, far: 16, air: 10 }];
}

/** Speeds to the side that are told apart; within each the state with more speed is kept, away from zero */
const SPEEDS = [-2, -0.8, 0, 0.8, 2];
/** One unit of speed to the side is worth as much as this many units of height */
const SPEED_WORTH = 20;

/** How much higher a soldier with this speed upwards and this fuel can still get */
function climbLeft(up: number, fuel: number): number {
  const loss = 1 - DRAG, burn = Math.min(fuel, 1500);
  let height = 0;
  if (burn >= 1) {
    const top = ((JET - GRAVITY) * DRAG) / loss, left = Math.exp(-loss * burn);
    height += top * burn + ((up - top) * (1 - left)) / loss;
    up = top + (up - top) * left;
  }
  if (up <= 0) return height + up * 8;
  const fall = (GRAVITY * DRAG) / loss, ticks = Math.log((up + fall) / fall) / loss;
  return height - fall * ticks + ((up + fall) * (1 - Math.exp(-loss * ticks))) / loss;
}

export interface ReachStep extends Point {
  grounded: boolean;
  /** What he held to get here from the step before, and for how many ticks. At a start: nothing */
  keys: SoldierKeys;
  ticks: number;
}

export interface ReachRequest {
  ground: SoldierGround;
  team: SoldierTeam;
  starts: readonly Point[];
  carryingFlag?: boolean;
  /** The answer for other starts of the same map with the same walls: who gets to all of them gets wherever they lead */
  known?: SoldierReach;
  /** Asked after each search; a finer one follows only while the answer is no */
  enough?: (reach: SoldierReach) => boolean;
  /** Flags he is to take: what seems the quickest way there is followed first, and the search ends when he has one. It is
   * a quick look that can miss a way (see `wayToFlag`). */
  to?: readonly Point[];
  /** Ends the first search early, and `complete` is then false; each finer one gets a third of it */
  maxTicks?: number;
}

/** Where a soldier can get to, with a way to every place: each step follows from the one before by the keys held. */
export class SoldierReach {
  /** For each cell the step from which he comes there, -1 where nobody gets */
  readonly cells: Int32Array;
  complete = true;
  ticks = 0;
  joined?: SoldierReach;
  /** The way to the flag he was sent `to`, when he got there */
  arrived?: ReachStep[];
  /** The starts and the cells in which soldiers who do nothing come to rest there, -1 when one does not or falls far */
  readonly landings: Array<Point & { cell: number }> = [];

  constructor(
    readonly left: number, readonly top: number, readonly columns: number, readonly rows: number,
    /** The steps to a cell that is reached */
    private readonly stepsTo: (cell: number) => ReachStep[]
  ) {
    this.cells = new Int32Array(columns * rows).fill(-1);
  }

  cellAt(x: number, y: number): number {
    const column = Math.floor((x - this.left) / REACH_CELL), row = Math.floor((y - this.top) / REACH_CELL);
    return column >= 0 && row >= 0 && column < this.columns && row < this.rows ? row * this.columns + column : -1;
  }

  /** Can the middle of the body be here, or at most `slack` units away? */
  has(x: number, y: number, slack = 0): boolean {
    return this.nearestCell(x, y, slack) >= 0;
  }

  private nearestCell(x: number, y: number, slack: number): number {
    let best = -1, distance = Infinity;
    for (let dy = -slack; dy <= slack; dy += REACH_CELL / 2) {
      for (let dx = -slack; dx <= slack; dx += REACH_CELL / 2) {
        const d = Math.hypot(dx, dy), cell = d <= slack && d < distance ? this.cellAt(x + dx, y + dy) : -1;
        if (cell >= 0 && (this.cells[cell] >= 0 || this.joined?.cells[cell]! >= 0)) {
          best = cell;
          distance = d;
        }
      }
    }
    return best;
  }

  /** The steps of a way from a start to this place, empty when there is none */
  way(x: number, y: number, slack = 0): ReachStep[] {
    const cell = this.nearestCell(x, y, slack);
    if (cell < 0) return [];
    if (this.cells[cell] >= 0) return this.stepsTo(cell);
    // First to the start of the others, then on along their way
    const { landings } = this.joined!, on = this.joined!.way(x, y, slack);
    return [...this.stepsTo(landings.find((start) => start.x === on[0].x && start.y === on[0].y)!.cell), ...on.slice(on.findIndex((step) => step.grounded))];
  }

  get count(): number {
    let n = 0;
    for (let i = 0; i < this.cells.length; i++) if (this.cells[i] >= 0 || (this.joined && this.joined.cells[i] >= 0)) n++;
    return n;
  }
}

/** The terrain that stops anybody and the starts, with some room around them */
function searchArea({ map }: SoldierGround) {
  const starts = map.spawnpoints.filter((s) => s.active && Number.isFinite(s.x + s.y));
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
  const include = ({ x, y }: Point) => {
    if (!Number.isFinite(x + y)) return;
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  };
  for (const p of map.polygons) if (SOLDIER_COLLIDABLE_TYPES.has(p.polyType)) p.vertices.forEach(include);
  starts.forEach(include);
  if (left > right) return { left: 0, top: 0, right: 0, bottom: 0 };
  // The one in the middle of the list: a single point far off the map must not move the search away from it
  const middle = (axis: 'x' | 'y') => starts.map((s) => s[axis]).sort((a, b) => a - b)[starts.length >> 1] ?? 0;
  if (right - left > LARGEST) {
    left = Math.max(left, middle('x') - LARGEST / 2);
    right = left + LARGEST;
  }
  if (bottom - top > LARGEST) {
    top = Math.max(top, middle('y') - LARGEST / 2);
    bottom = top + LARGEST;
  }
  return { left: left - BESIDE, top: top - SKY, right: right + BESIDE, bottom: bottom + BESIDE };
}

/** All states of the search: place, speed and fuel, the step before and what was held since */
class StepList {
  length = 0;
  state = new Float64Array(5 << 14);
  parent = new Int32Array(1 << 14);
  action = new Uint8Array(1 << 14);
  ticks = new Uint16Array(1 << 14);
  key = new Int32Array(1 << 14);
  worth = new Float32Array(1 << 14);
  cost = new Float32Array(1 << 14);

  add(body: SoldierBody, parent: number, action: number, ticks: number, key: number, worth: number, cost = 0): number {
    const i = this.length++;
    if (i === this.parent.length) {
      const larger = <T extends Float64Array | Float32Array | Int32Array | Uint16Array | Uint8Array>(a: T): T => {
        const b = new (a.constructor as new (n: number) => T)(a.length * 2);
        b.set(a);
        return b;
      };
      this.state = larger(this.state);
      this.parent = larger(this.parent);
      this.action = larger(this.action);
      this.ticks = larger(this.ticks);
      this.key = larger(this.key);
      this.worth = larger(this.worth);
      this.cost = larger(this.cost);
    }
    const s = i * 5;
    this.state[s] = body.x;
    this.state[s + 1] = body.y;
    this.state[s + 2] = body.vx;
    this.state[s + 3] = body.vy;
    this.state[s + 4] = body.jetFuel;
    this.parent[i] = parent;
    this.action[i] = action | (body.grounded ? GROUNDED : 0) | (body.onIce ? ON_ICE : 0);
    this.ticks[i] = ticks;
    this.key[i] = key;
    this.worth[i] = worth;
    this.cost[i] = cost;
    return i;
  }

  load(i: number, body: SoldierBody) {
    const s = i * 5, { state, action } = this;
    body.x = state[s];
    body.y = state[s + 1];
    body.vx = state[s + 2];
    body.vy = state[s + 3];
    body.jetFuel = state[s + 4];
    body.grounded = (action[i] & GROUNDED) !== 0;
    body.onIce = (action[i] & ON_ICE) !== 0;
    body.jump = null;
  }

  back(i: number): ReachStep[] {
    const way: ReachStep[] = [];
    for (; i >= 0; i = this.parent[i]) {
      way.push({ x: this.state[i * 5], y: this.state[i * 5 + 1], grounded: (this.action[i] & GROUNDED) !== 0,
        keys: ACTIONS[this.action[i] & 31], ticks: this.ticks[i] });
    }
    return way.reverse();
  }
}

/** The best step of every kind of state (a hash table of numbers) */
class BestSteps {
  private keys = new Int32Array(1 << 16).fill(-1);
  private steps = new Int32Array(1 << 16);
  private used = 0;

  private slot(key: number): number {
    const mask = this.keys.length - 1;
    let i = (Math.imul(key, 0x9e3779b1) >>> 0) & mask;
    while (this.keys[i] !== -1 && this.keys[i] !== key) i = (i + 1) & mask;
    return i;
  }
  get(key: number): number {
    const i = this.slot(key);
    return this.keys[i] === key ? this.steps[i] : -1;
  }
  set(key: number, step: number) {
    let i = this.slot(key);
    if (this.keys[i] === -1) {
      if (++this.used * 2 > this.keys.length) {
        const { keys, steps } = this;
        this.keys = new Int32Array(keys.length * 2).fill(-1);
        this.steps = new Int32Array(keys.length * 2);
        keys.forEach((k, j) => {
          if (k === -1) return;
          const to = this.slot(k);
          this.keys[to] = k;
          this.steps[to] = steps[j];
        });
        i = this.slot(key);
      }
      this.keys[i] = key;
    }
    this.steps[i] = step;
  }
  clear() {
    this.keys.fill(-1);
    this.used = 0;
  }
}

const HEAPS = 512;
/** On the way to a flag states wait by the time in which he could be there, so many ticks to a heap */
const WAY_HEAPS = 4096, WAY_TICKS = 8;
/** The most a soldier runs or flies to the side in one tick */
const TOP_SPEED = 3;
/** What a tick of thrust costs more than one on foot, a jump, and each change of the keys: the way is to be a plain one */
const THRUST_COST = 0.5, JUMP_COST = 40, CHANGE_COST = 10;
/** A start higher above the ground than this leads to more places than the ground below it */
const NEAR_GROUND = 40;

/**
 * Follows the soldier of the playtest from the starts through everything he can do. States nearly equal in place and
 * speed are joined, and the one that can climb higher goes on. What is found is therefore certain, a way that needs
 * very exact steps can be missed.
 */
export function exploreReach({ ground, team, starts, carryingFlag = false, known, enough, to, maxTicks = 3.6e7 }: ReachRequest): SoldierReach {
  const touch = touchTable(team, carryingFlag), fuel = Math.max(0, ground.map.startJetGame), edges = searchArea(ground), { left, top } = edges;
  const steps = new StepList(), best = new BestSteps(), columns = Math.ceil((edges.right - left) / REACH_CELL);
  const reach = new SoldierReach(left, top, columns, Math.ceil((edges.bottom - top) / REACH_CELL), stepsTo);
  /** What he holds between the step of a cell and the cell itself */
  const { cells } = reach, held = new Uint8Array(cells.length), searches = searchesFor(fuel);
  let detail = searches[0];

  // Terrain within 32 units of a block of 32 units: 1 no, 2 yes
  const blockColumns = Math.ceil((edges.right - left) / 32) + 1, blocks = new Uint8Array(blockColumns * (Math.ceil((edges.bottom - top) / 32) + 1));
  const sizeAt = (x: number, y: number) => {
    const column = Math.floor((x - left) / 32), row = Math.floor((y - top) / 32), i = row * blockColumns + column;
    if (!blocks[i]) blocks[i] = ground.openAround(left + column * 32 + 16, top + row * 32 + 16) ? 1 : 2;
    return blocks[i] === 1 ? detail.far : detail.near;
  };

  // States wait in heaps by how high they can still climb; the highest goes first
  const highest = climbLeft(5, fuel) + 200, heaps: number[][] = Array.from({ length: to ? WAY_HEAPS : HEAPS }, () => []);
  const goal = to && new Uint8Array(cells.length);
  for (const flag of to ?? []) for (const cell of flagCells(reach, ground, flag)) goal![cell] = 1;
  let arrivedIn = -1;
  let heap = 0;

  /** Keeps the state when it is better than the others of its kind, and answers the best one */
  const add = (body: SoldierBody, parent: number, action: number, ticks: number): number => {
    if (reach.cellAt(body.x, body.y) < 0) return -1;
    let speed = 0;
    while (speed < SPEEDS.length && body.vx > SPEEDS[speed]) speed++;
    const kind = body.grounded ? 3 : body.vy < -1 ? 0 : body.vy <= 1 ? 1 : 2, size = sizeAt(body.x, body.y);
    const column = Math.floor((Math.floor((body.x - left) / size) * size) / detail.near);
    const row = Math.floor((Math.floor((body.y - top) / size) * size) / detail.near);
    const key = (((row * Math.ceil((edges.right - left) / detail.near) + column) * (SPEEDS.length + 1) + speed) * 4 + kind) | 0;
    const worth = climbLeft(-body.vy, body.jetFuel) + SPEED_WORTH * Math.abs(body.vx), before = best.get(key);
    if (before >= 0 && worth <= steps.worth[before] + detail.near / 4 + 1) return before;
    let cost = 0, h = Math.max(0, Math.min(HEAPS - 1, Math.floor(((worth + 200) / (highest + 200)) * HEAPS)));
    if (to) {
      if (parent >= 0) cost = steps.cost[parent] + ticks * (ACTIONS[action].jetpack ? 1 + THRUST_COST : 1) + (ACTIONS[action].jump ? JUMP_COST : 0) +
        ((steps.action[parent] & 31) === action ? 0 : CHANGE_COST);
      const rest = Math.min(...to.map((flag) => Math.hypot(flag.x - body.x, flag.y - body.y))) / TOP_SPEED;
      h = Math.max(0, WAY_HEAPS - 1 - Math.floor((cost + rest) / WAY_TICKS));
    }
    const step = steps.add(body, parent, action, ticks, key, worth, cost);
    best.set(key, step);
    heaps[h].push(step);
    heap = Math.max(heap, h);
    return step;
  };

  let missing = known?.landings.length ? known.landings.map((start) => start.cell) : undefined, hurt = false, found = 0;
  const body: SoldierBody = { x: 0, y: 0, vx: 0, vy: 0, grounded: false, onIce: false, jump: null, jetFuel: fuel, maxJetFuel: fuel };
  /** One tick with these keys after `step`; false when it kills him or takes him out of the map */
  const advance = (step: number, action: number): boolean => {
    const effect = moveSoldier(body, ACTIONS[action], ground, touch), cell = effect === KILLS ? -1 : reach.cellAt(body.x, body.y);
    reach.ticks++;
    if (cell < 0) return false;
    if (cells[cell] < 0) {
      cells[cell] = step;
      held[cell] = action;
      found++;
    }
    if (goal?.[cell]) arrivedIn = cell;
    if (effect === HURTS) hurt = true;
    if (body.grounded && missing?.includes(cell)) missing = missing.filter((to) => to !== cell);
    return true;
  };
  /** Holds the keys until he is somewhere else, and answers whether he got away from the place */
  const act = (step: number, action: number): boolean => {
    steps.load(step, body);
    const { x, y, grounded } = body, jumping = action >= HIGH && action <= HIGH_JETS;
    const limit = jumping ? jumpTicks(action) : action === REST ? STILL : grounded ? RUN_TICKS : AIR_TICKS;
    const least = grounded ? 1 : detail.air, size = sizeAt(x, y), column = Math.floor((x - left) / size), row = Math.floor((y - top) / size);
    let away = false, ticks = 0;
    hurt = false;
    while (ticks < limit) {
      if (!advance(step, action)) return true;
      ticks++;
      if (action === REST) continue;
      if (!grounded && body.grounded) break;
      away = Math.floor((body.x - left) / size) !== column || Math.floor((body.y - top) / size) !== row;
      if (away && !jumping && ticks >= least) break;
    }
    if (action === REST) {
      if (!body.grounded || hurt || Math.hypot(body.x - x, body.y - y) > 1) return false;
      ticks = Math.min(65535, Math.max(STILL, Math.ceil(fuel - body.jetFuel) + STILL));
      body.vx = body.vy = 0;
      body.jetFuel = fuel;
    }
    add(body, step, action, ticks);
    return away;
  };
  /** A whole jump with one key held until he lands: with little fuel the furthest ones, which joined states would cut short */
  const leap = (step: number, jump: number, steer: number) => {
    steps.load(step, body);
    const before = found, ticks = jumpTicks(jump);
    for (let tick = 0; tick < ticks; tick++) if (!advance(step, jump)) return;
    const off = steps.add(body, step, jump, ticks, 0, 0);
    let air = 0;
    while (air < LEAP_TICKS && advance(off, steer)) {
      air++;
      if (body.grounded) break;
    }
    if ((!body.grounded || add(body, off, steer, air) !== steps.length - 1) && found === before) steps.length = off;
  };

  const put = ({ x, y }: Point) => Object.assign(body, { x, y, vx: 0, vy: 0, grounded: false, onIce: false, jump: null, jetFuel: fuel });
  for (const { x, y } of starts) {
    if (!Number.isFinite(x + y)) continue;
    put({ x, y });
    const cell = reach.cellAt(x, y), step = add(body, -1, 0, 0), landing = { x, y, cell: -1 };
    if (cell >= 0 && cells[cell] < 0) cells[cell] = step;
    reach.landings.push(landing);
    for (let tick = 0; tick < LEAP_TICKS && body.y < y + NEAR_GROUND; tick++) {
      if (moveSoldier(body, ACTIONS[0], ground, touch) === KILLS) break;
      if (!body.grounded || body.onIce) continue;
      landing.cell = reach.cellAt(body.x, body.y);
      break;
    }
  }

  for (let search = 0, limit = maxTicks; ; ) {
    if (arrivedIn >= 0) {
      reach.arrived = stepsTo(arrivedIn);
      return reach;
    }
    while (heap >= 0 && !heaps[heap].length) heap--;
    if (heap < 0) {
      if (++search === searches.length || to || enough?.(reach)) break;
      detail = searches[search];
      limit = reach.ticks + maxTicks / 3;
      best.clear();
      heap = 0;
      for (let i = 0, end = steps.length; i < end; i++) {
        if ((steps.action[i] & 31) !== REST) continue;
        steps.load(i, body);
        add(body, steps.parent[i], REST, steps.ticks[i]);
      }
      continue;
    }
    const step = heaps[heap].pop()!;
    if (best.get(steps.key[step]) !== step) continue;
    if (missing?.length === 0) {
      reach.joined = known!;
      reach.complete = known!.complete;
      break;
    }
    if (reach.ticks > limit) {
      if (!search) reach.complete = false;
      break;
    }
    const action = steps.action[step] & 31, jets = steps.state[step * 5 + 4] >= 1;
    if (steps.action[step] & GROUNDED) {
      if (action !== REST) act(step, REST);
      for (let side = LEFT; side <= RIGHT; side++) if (!act(step, side)) act(step, CRAWL + side);
      act(step, 0);
      act(step, HIGH);
      act(step, SIDE_LEFT);
      act(step, SIDE_LEFT + 1);
      if (jets) act(step, HIGH_JETS);
      if (fuel < MUCH_FUEL && (action === REST || Math.abs(steps.state[step * 5 + 2]) >= SPEEDS.at(-1)!)) {
        for (let jump = HIGH; jump <= SIDE_LEFT + 1; jump++) for (let steer = 0; steer <= RIGHT; steer++) leap(step, jump, steer);
      }
    } else {
      act(step, LEFT);
      act(step, RIGHT);
      act(step, 0);
    }
    if (jets) for (let k = 0; k < 3; k++) act(step, JETS + k);
  }

  // The steps are longer than a cell: a gap between places he gets to is one he gets to as well
  const around = [-columns - 1, -columns, -columns + 1, -1, 1, columns - 1, columns, columns + 1];
  for (let round = 0; round < 2; round++) {
    const gaps: [cell: number, beside: number][] = [];
    for (let cell = columns + 1; cell < cells.length - columns - 1; cell++) {
      if (cells[cell] >= 0) continue;
      const beside = around.filter((to) => cells[cell + to] >= 0);
      if (beside.length < 5) continue;
      const { x, y } = middleOf(cell);
      put({ x, y });
      if (moveSoldier(body, ACTIONS[0], ground, touch) !== KILLS && Math.hypot(body.x - x, body.y - y) < 1) gaps.push([cell, cell + beside[0]]);
    }
    for (const [cell, beside] of gaps) {
      cells[cell] = cells[beside];
      held[cell] = held[beside];
    }
  }
  return reach;

  function middleOf(cell: number): Point {
    return { x: left + ((cell % columns) + 0.5) * REACH_CELL, y: top + (Math.floor(cell / columns) + 0.5) * REACH_CELL };
  }
  function stepsTo(cell: number): ReachStep[] {
    const way = steps.back(cells[cell]), { x, y } = middleOf(cell), action = held[cell];
    steps.load(cells[cell], body);
    // The last piece ends where he comes nearest
    let nearest = Math.hypot(body.x - x, body.y - y), last: ReachStep | undefined;
    for (let ticks = 1; ticks <= LEAP_TICKS && nearest > REACH_CELL / 2; ticks++) {
      if (moveSoldier(body, ACTIONS[action], ground, touch) === KILLS) break;
      const distance = Math.hypot(body.x - x, body.y - y);
      if (distance < nearest) {
        nearest = distance;
        last = { x: body.x, y: body.y, grounded: body.grounded, keys: ACTIONS[action], ticks };
      } else if (distance > nearest + 200) break;
    }
    return last ? [...way, last] : way;
  }
}

/** Polygons on which a flag comes to rest: those for soldiers or bullets only let it through */
const STOPS_FLAGS = new Set([0, 4, 5, 6, 7, 8, 9, 18, 19, 20, 23]);
/** Distance from the middle of the body at which a flag is taken */
const FLAG_GRIP = 14;

/** The cells from which this flag is taken, where it stands or anywhere on its fall to the ground */
function* flagCells(reach: SoldierReach, { map }: SoldierGround, flag: Point): Generator<number> {
  const below = map.polygons.filter((p) => STOPS_FLAGS.has(p.polyType) && Math.max(...p.vertices.map((v) => v.y)) >= flag.y &&
    Math.min(...p.vertices.map((v) => v.x)) <= flag.x && Math.max(...p.vertices.map((v) => v.x)) >= flag.x);
  const floor = reach.top + reach.rows * REACH_CELL;
  for (let y = flag.y; y < floor; y += REACH_CELL / 2) {
    for (let dy = -FLAG_GRIP; dy <= FLAG_GRIP; dy += REACH_CELL / 2) {
      for (let dx = -FLAG_GRIP; dx <= FLAG_GRIP; dx += REACH_CELL / 2) {
        const cell = Math.hypot(dx, dy) <= FLAG_GRIP ? reach.cellAt(flag.x + dx, y + dy) : -1;
        if (cell >= 0) yield cell;
      }
    }
    if (y > flag.y && below.some((p) => pointInTriInclusive(flag.x, y, ...p.vertices))) return;
  }
}

/** Can he take this flag? */
export function getsFlag(reach: SoldierReach, ground: SoldierGround, flag: Point): boolean {
  for (const cell of flagCells(reach, ground, flag)) if (reach.cells[cell] >= 0 || reach.joined?.cells[cell]! >= 0) return true;
  return false;
}

/** The way to one of these flags, or to a start from which others get there (`joined`): first a quick look, then
 * everything he can do */
export function wayToFlag(request: ReachRequest & { to: readonly Point[] }): SoldierReach {
  const { ground, to } = request, quick = exploreReach(request);
  if (quick.arrived || quick.joined) return quick;
  const all = exploreReach({ ...request, to: undefined, enough: (found) => to.some((flag) => getsFlag(found, ground, flag)) });
  for (const flag of to) {
    for (const cell of flagCells(all, ground, flag)) {
      if (all.cells[cell] < 0) continue;
      all.arrived = all.way(all.left + ((cell % all.columns) + 0.5) * REACH_CELL, all.top + (Math.floor(cell / all.columns) + 0.5) * REACH_CELL);
      return all;
    }
  }
  return all;
}

export interface TeamReach {
  /** 1 Alpha, 2 Bravo. Without starts of their own, and from a point where no wall tells the teams apart, one answer holds for everybody. */
  team: 1 | 2;
  everybody: boolean;
  reach: SoldierReach;
  /** Teams of the flags (5 Alpha, 6 Bravo, 14 the yellow one) that nobody of this team can get to */
  missedFlags: number[];
}

/** Where each team can get to, and to which flags: from all its starts, or from one point */
export function reachOfTeams(ground: SoldierGround, { from, maxTicks }: { from?: Point; maxTicks?: number } = {}): TeamReach[] {
  const { spawnpoints, polygons } = ground.map, of = (...teams: number[]) => spawnpoints.filter((s) => s.active && teams.includes(s.team));
  const walls = polygons.some((p) => p.polyType === 11 || p.polyType === 13), flags = of(5, 6, 14);
  const own = ([1, 2] as const).filter((team) => (from ? walls : of(team).length)), general = from ? [from] : of(0);
  let known: SoldierReach | undefined;
  return (own.length ? own : general.length ? ([1] as const) : []).map((team) => {
    const missed = (reach: SoldierReach) => [...new Set(flags.map((f) => f.team))].filter((flag) => !flags.some((f) => f.team === flag && getsFlag(reach, ground, f)));
    const reach = exploreReach({ ground, team, starts: from || !own.length ? general : of(team), known: walls ? undefined : known,
      enough: from ? undefined : (found) => !missed(found).length, maxTicks });
    known = reach;
    return { team, everybody: !own.length, reach, missedFlags: missed(reach) };
  });
}
