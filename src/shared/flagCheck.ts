import type { MapAiMode } from './mapgen/api';
import type { Point } from './polygonGeometry';
import { SoldierGround, touchTable, type SoldierMap } from './soldierMotion';
import { wayToFlag, type SoldierReach } from './soldierReach';

/** Modes in which the search may say that a flag is out of reach. Measured on rated maps: on a climb players know ways that
 * the search does not. */
const JUDGED: ReadonlySet<MapAiMode> = new Set(['ctf', 'rscs', 'inf', 'trenchwars']);

/** What cannot be done on a map, and where. `take`: nobody of the team gets to that flag. `home`: he cannot bring it to
 * his own. `start`: from this start he does not get to it, from others he does. */
export interface FlagProblem extends Point {
  what: 'take' | 'home' | 'start';
  /** 1 Alpha, 2 Bravo */
  team: 1 | 2;
  /** 5 the flag of Alpha, 6 the one of Bravo */
  flag: 5 | 6;
}

/** So near to a start he counts as being there */
const NEAR_START = 14;

const flagsJudged = (map: Pick<SoldierMap, 'startJetGame' | 'spawnpoints'>, mode: MapAiMode) =>
  JUDGED.has(mode) && (map.startJetGame > 0 || mode === 'trenchwars') && [1, 2, 5, 6].every((team) => map.spawnpoints.some((s) => s.active && s.team === team));

/**
 * Can the map be played through? From every start of a team to the flag it has to take, and from there with the flag to
 * its own. Undefined where nothing can be said: another mode, no two teams with their flags, or a search that was cut off.
 */
export function flagProblems(map: SoldierMap, mode: MapAiMode): FlagProblem[] | undefined {
  if (!flagsJudged(map, mode)) return;
  const ground = new SoldierGround(map), types = new Set(map.polygons.map((p) => p.polyType));
  const of = (team: number) => map.spawnpoints.filter((s) => s.active && s.team === team);
  const [alpha, bravo] = ([1, 2] as const).map((team) => {
    const own = team === 1 ? 5 : 6, flag = team === 1 ? 6 : 5, stuck: { start: Point; reach: SoldierReach }[] = [];
    /** Starts from which he gets to the flag: who gets to one of them gets there too */
    const good: Point[] = [];
    let complete = true;
    for (const start of of(team)) {
      // Where one from another start came by without getting there, nobody else gets there either
      const reach = stuck.find((other) => other.reach.has(start.x, start.y))?.reach ?? wayToFlag({ ground, team, starts: [start], to: [...of(flag), ...good] });
      if (reach.arrived) good.push(start);
      else stuck.push({ start, reach });
      complete &&= !!reach.arrived || reach.complete;
    }
    // Who comes by a good start that was only looked at later gets there as well
    const closed = stuck.filter(({ reach }) => !good.some(({ x, y }) => reach.has(x, y, NEAR_START))).map(({ start }) => start);
    return { team, own, flag, good, closed, complete } as const;
  });
  const problems: FlagProblem[] = [];
  // In infiltration only Alpha takes a flag
  for (const [{ team, own, flag, good, closed, complete }, other] of mode === 'inf' ? [[alpha, bravo]] : [[alpha, bravo], [bravo, alpha]]) {
    if (closed.length && !complete) return;
    if (!good.length) {
      problems.push({ what: 'take', team, flag, x: of(flag)[0].x, y: of(flag)[0].y });
      continue;
    }
    for (const { x, y } of closed) problems.push({ what: 'start', team, flag, x, y });
    // Where the walls are the same for both, he goes on like the others from their starts
    const his = touchTable(team, true), theirs = touchTable(other.team, false), alike = [...types].every((type) => his[type] === theirs[type]);
    const back = wayToFlag({ ground, team, starts: of(flag), carryingFlag: true, to: [...of(own), ...(alike ? other.good : [])] });
    if (back.arrived) continue;
    if (!back.complete) return;
    problems.push({ what: 'home', team, flag, x: of(own)[0].x, y: of(own)[0].y });
  }
  return problems;
}
