import type { PmsWaypoint } from './pmsParser';
import type { Point } from './polygonGeometry';
import { KILLS, moveSoldier, SoldierGround, touchTable, type SoldierBody, type SoldierKeys, type SoldierMap } from './soldierMotion';
import { wayToFlag, type ReachStep } from './soldierReach';

/** A bot holds the keys of the point it goes to until it comes this near. The game's own distance is not known for certain:
 * paths of rated maps are followed best with 40 to 75 units. A link is good when it works with all of these. */
const NEAR = [18, 40, 65];
/** The way is looked at in pieces of so many units; a link leads at most so many pieces and units on */
const PIECE = 24, PIECES = 14, LONGEST = 170;
/** So little over the floor a point is put onto it */
const LOW = 24;
/** The longest a bot is watched on one link, in ticks */
const WATCHED = 230;
/** How many different ways of coming to a piece are followed further */
const KEPT = 3;
/** In ticks: what a point costs, a tick of thrust more than one on foot, and a jump. The way is to be a plain one. */
const POINT_COST = 12, THRUST_COST = 1, JUMP_COST = 40;
/** And a link that a bot misses with one of the distances */
const MISS_COST = 400;
/** And one that works only with the speed of the bot who comes along, not for one who stands at the point before */
const RUN_UP_COST = 40;
/** A start this near to the path needs no way of its own to it */
const BESIDE = 40;
/** Where a way from a start joins the path, so many links on have to work, and so many places are tried */
const CHECKED = 3, JOINS = 3;
/** At most so many starts of a path get a way of their own */
const BRANCHES = 6;

const keys = (held: Partial<SoldierKeys>): SoldierKeys => ({ left: false, right: false, jump: false, crouch: false, jetpack: false, ...held });
const NOTHING = keys({});
const sameKeys = (a: SoldierKeys, b: SoldierKeys) =>
  a.left === b.left && a.right === b.right && a.jump === b.jump && a.crouch === b.crouch && a.jetpack === b.jetpack;
const alike = (a: readonly SoldierBody[], b: readonly SoldierBody[]) =>
  a.every((body, k) => Math.hypot(body.x - b[k].x, body.y - b[k].y) < 12 && Math.hypot(body.vx - b[k].vx, body.vy - b[k].vy) < 0.7);

/** The keys that could lead there: on foot, with a jump, with the jets, and those of the way itself */
function choices(dx: number, dy: number, jets: boolean, taken: SoldierKeys): SoldierKeys[] {
  const side = Math.abs(dx) < 10 ? {} : dx < 0 ? { left: true } : { right: true };
  const list = [keys(side), keys({ ...side, jump: true }), taken];
  if (jets) list.push(keys({ ...side, jetpack: true }), keys({ ...side, jump: true, jetpack: true }));
  if (dy < 0 && Math.abs(dx) >= 10 && Math.abs(dx) < 90) {
    list.push(keys({ jump: true }));
    if (jets) list.push(keys({ jetpack: true }), keys({ jump: true, jetpack: true }));
  }
  if (Math.abs(dx) >= 10) list.push(keys({ ...side, crouch: true }));
  return list.filter((held, i) => list.findIndex((other) => sameKeys(held, other)) === i);
}

const standing = ({ x, y }: Point, fuel: number): SoldierBody =>
  ({ x, y, vx: 0, vy: 0, grounded: false, onIce: false, jump: null, jetFuel: fuel, maxJetFuel: fuel });

/** One way of coming to a piece: the bots with each distance as they come there */
interface Come { bodies: SoldierBody[]; cost: number; from?: Come; at: Point; keys: SoldierKeys; proven: boolean }

/** Points along a way that was found, from piece to piece with the plainest keys that bring a bot there */
function pointsAlong(ground: SoldierGround, touch: Uint8Array, way: readonly ReachStep[]): Come[] {
  const fuel = Math.max(0, ground.map.startJetGame), jets = fuel >= 1, pieces: (Point & { body: SoldierBody; keys: SoldierKeys })[] = [];
  const guide = standing(way[0], fuel);
  const mark = (held: SoldierKeys) => {
    // Low over the floor the point lies on it: whoever runs there comes by as well
    const low = { ...guide, vx: 0, vy: 0, jump: null };
    for (let tick = 0; tick < 40 && !low.grounded && low.y < guide.y + LOW; tick++) if (moveSoldier(low, NOTHING, ground, touch) === KILLS) break;
    const at = low.grounded && low.y < guide.y + LOW ? low : guide;
    pieces.push({ x: at.x, y: at.y, body: { ...guide }, keys: held });
  };
  mark(way[0].keys);
  for (const { keys: held, ticks, x, y } of way.slice(1)) {
    for (let tick = 0; tick < ticks; tick++) {
      moveSoldier(guide, held, ground, touch);
      if (Math.hypot(guide.x - pieces.at(-1)!.body.x, guide.y - pieces.at(-1)!.body.y) >= PIECE) mark(held);
    }
    // The search let him rest for a moment
    if (Math.hypot(guide.x - x, guide.y - y) > 1) Object.assign(guide, { x, y });
  }
  mark(way.at(-1)!.keys);

  const come: Come[][] = pieces.map(() => []);
  come[0].push({ bodies: NEAR.map(() => ({ ...pieces[0].body })), cost: 0, at: pieces[0], keys: NOTHING, proven: true });
  let furthest = 0;
  for (let i = 0; i < pieces.length - 1; i++) {
    for (const now of come[i]) {
      const trials: { held: SoldierKeys; trails: SoldierBody[][] }[] = [];
      const waiting = standing(now.at, fuel);
      for (let j = i + 1; j < pieces.length && j <= i + PIECES; j++) {
        const to = pieces[j], dx = to.x - now.at.x, dy = to.y - now.at.y;
        if (Math.hypot(dx, dy) > LONGEST) continue;
        for (const held of choices(dx, dy, jets, pieces[i + 1].keys)) {
          let trial = trials.find((one) => sameKeys(one.held, held));
          if (!trial) trials.push((trial = { held, trails: [...now.bodies, waiting].map((body) => trail(body, held, ground, touch)) }));
          let slowest = 0, missed = 0, got: SoldierBody | undefined;
          const came = NEAR.map((near, k) => {
            const bodies = trial.trails[k];
            const tick = bodies.findIndex(({ x, y }) => Math.hypot(x - to.x, y - to.y) < near);
            if (tick < 0) missed++;
            else slowest = Math.max(slowest, tick);
            return tick < 0 ? undefined : (got = bodies[tick]);
          });
          if (!got) continue;
          const cost = now.cost + POINT_COST + slowest * (held.jetpack ? 1 + THRUST_COST : 1) + (held.jump ? JUMP_COST : 0) + missed * MISS_COST +
            (trial.trails[NEAR.length].some(({ x, y }) => Math.hypot(x - to.x, y - to.y) < NEAR[1]) ? 0 : RUN_UP_COST);
          // One who missed it goes on from where another one came
          const list = come[j], bodies = came.map((body) => body ?? got!), twin = list.findIndex((other) => sameKeys(other.keys, held) && alike(other.bodies, bodies));
          if (twin >= 0 ? cost >= list[twin].cost : list.length === KEPT && cost >= list[KEPT - 1].cost) continue;
          if (twin >= 0) list.splice(twin, 1);
          list.push({ bodies, cost, from: now, at: to, keys: held, proven: !missed });
          list.sort((a, b) => a.cost - b.cost);
          list.length = Math.min(KEPT, list.length);
          furthest = Math.max(furthest, j);
        }
      }
    }
    if (furthest > i) continue;
    // Nobody gets any further: from the next piece on as the way itself went
    const from = come[i][0], to = pieces[i + 1];
    come[i + 1].push({ bodies: NEAR.map(() => to.body), cost: from.cost + NEAR.length * MISS_COST, from, at: to, keys: to.keys, proven: false });
    furthest = i + 1;
  }
  const points: Come[] = [];
  for (let c: Come | undefined = come.at(-1)![0]; c; c = c.from) points.push(c);
  return points.reverse();
}

/** Tick by tick where he comes while he holds these keys */
function trail(from: SoldierBody, held: SoldierKeys, ground: SoldierGround, touch: Uint8Array): SoldierBody[] {
  const body = { ...from }, bodies = [from];
  for (let tick = 0, still = 0; tick < WATCHED && still < 30; tick++) {
    const { x, y } = body;
    if (moveSoldier(body, held, ground, touch) === KILLS || Math.hypot(body.x - from.x, body.y - from.y) > LONGEST + NEAR.at(-1)!) break;
    still = Math.hypot(body.x - x, body.y - y) < 0.05 ? still + 1 : 0;
    bodies.push({ ...body });
  }
  return bodies;
}

/** On a map without two flags the paths go round between places this far apart, at most so many */
const STOPS = 6, STOPS_APART = 250;

/** Places among the starts as far from each other as possible, in an order that makes a short round */
function stopsAmong(starts: readonly Point[]): Point[] {
  const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
  const chosen: Point[] = [], left = [...starts].sort((a, b) => a.x - b.x || a.y - b.y);
  while (left.length && chosen.length < STOPS) {
    const alone = (p: Point) => Math.min(...chosen.map((c) => distance(p, c)));
    const next = chosen.length ? left.reduce((a, b) => (alone(b) > alone(a) ? b : a)) : left[0];
    if (chosen.length && alone(next) < STOPS_APART) break;
    chosen.push(next);
  }
  const round = chosen.splice(0, 1);
  while (chosen.length) {
    const nearest = chosen.reduce((a, b) => (distance(b, round.at(-1)!) < distance(a, round.at(-1)!) ? b : a));
    round.push(...chosen.splice(chosen.indexOf(nearest), 1));
  }
  return round;
}

export interface BotPaths {
  waypoints: PmsWaypoint[];
  /** Links, and how many of them a bot follows whatever its distance */
  links: number;
  proven: number;
}

/**
 * Paths for bots. On a map with the flags of two teams path 1 goes from the flag of Alpha to the one of Bravo and path 2
 * back; without them both go round between the starts, one each way. From every start a way leads to the path. As on
 * hand-made maps a point carries the keys that lead to it, the links go one way, and whoever has taken a flag comes home
 * on the other path. Undefined where no way was found at all.
 */
export function layBotPaths(map: SoldierMap): BotPaths | undefined {
  const ground = new SoldierGround(map), points: { come: Come; path: 1 | 2; to: number[] }[] = [];
  const of = (...teams: number[]) => map.spawnpoints.filter((s) => s.active && teams.includes(s.team));
  const flags = of(5).length > 0 && of(6).length > 0, round = flags ? [] : stopsAmong(of(0, 1, 2, 3, 4));
  if (!flags && round.length < 2) return;
  let links = 0, proven = 0;
  const link = (from: number, to: number, good: boolean) => {
    points[from].to.push(to);
    links++;
    if (good) proven++;
  };
  /** Adds the points and their links behind the point `after`, and answers the last one */
  const add = (chain: readonly Come[], path: 1 | 2, after = -1) => {
    for (const come of chain) {
      points.push({ come, path, to: [] });
      if (after >= 0) link(after, points.length - 1, come.proven);
      after = points.length - 1;
    }
    return after;
  };
  for (const path of [1, 2] as const) {
    const touch = touchTable(path, false), first = points.length;
    const stops: Point[][] = flags ? [of(path + 4), of(7 - path)] : [...(path === 1 ? round : round.toReversed()), round.at(path === 1 ? 0 : -1)!].map((stop) => [stop]);
    let last = -1, from = stops[0];
    for (const to of stops.slice(1)) {
      const leads = (starts: Point[]) => (starts.length ? wayToFlag({ ground, team: path, starts, to }).arrived : undefined);
      const way = leads(from) ?? (flags ? leads(of(path)) : undefined);
      if (!way) continue;
      last = add(pointsAlong(ground, touch, way).slice(last < 0 ? 0 : 1), path, last);
      from = to;
    }
    if (last < 0) continue;
    if (!flags && from === stops.at(-1) && points[first].to.length) link(last, points[first].to[0], true);

    /** How many of the links from a point on a bot follows who comes there from elsewhere */
    const goesOn = (come: Come, at: number) => {
      let { bodies } = come, n = 0;
      for (let [next] = points[at].to; n < CHECKED && next !== undefined; [next] = points[next].to) {
        const { at: to, keys: held } = points[next].come;
        const came = bodies.map((body, k) => trail(body, held, ground, touch).find(({ x, y }) => Math.hypot(x - to.x, y - to.y) < NEAR[k]));
        if (came.includes(undefined)) return n;
        bodies = came as SoldierBody[];
        n++;
      }
      return CHECKED;
    };
    const starts = flags && of(path).length ? of(path) : of(0, 1, 2, 3, 4);
    let branches = 0;
    for (const start of starts) {
      const mine = points.map((_, n) => n).slice(first);
      const goals = new Set(mine.filter((n) => points[n].come.bodies[1].grounded));
      if ([...goals].some((n) => Math.hypot(points[n].come.at.x - start.x, points[n].come.at.y - start.y) < BESIDE)) continue;
      let best: { chain: Come[]; join: number; on: number } | undefined;
      for (let round = 0; round < JOINS && goals.size && (best?.on ?? 0) < CHECKED; round++) {
        const way = wayToFlag({ ground, team: path, starts: [start], to: [...goals].map((n) => points[n].come.at) }).arrived;
        if (!way) break;
        const end = way.at(-1)!, far = (n: number) => Math.hypot(points[n].come.at.x - end.x, points[n].come.at.y - end.y);
        const join = [...goals].reduce((a, b) => (far(b) < far(a) ? b : a)), chain = pointsAlong(ground, touch, way), on = goesOn(chain.at(-1)!, join);
        if (!best || on > best.on) best = { chain, join, on };
        goals.delete(join);
      }
      // The last point of his way is the one it joins
      if (!best || best.chain.length < 2) continue;
      link(add(best.chain.slice(0, -1), path), best.join, best.on > 0 && best.chain.at(-1)!.proven);
      if (++branches === BRANCHES) break;
    }
  }
  if (!points.length) return;
  const waypoints = points.map(({ come: { at, keys: held }, path, to }, i): PmsWaypoint => ({
    index: i + 1, active: true, id: i + 1, x: Math.round(at.x), y: Math.round(at.y), left: held.left, right: held.right,
    up: held.jump, down: held.crouch, jetpack: held.jetpack, pathNum: path, action: 0, connections: to.map((n) => n + 1),
  }));
  return { waypoints, links, proven };
}
