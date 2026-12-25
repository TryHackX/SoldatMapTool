import { keepsBoth, type NearCopyGroup } from '@shared/nearCopyTypes';
import type { PairSide } from './stageCamera';

/** The two maps of a group on screen. The map on the side `held` stays while the others come up beside it. */
export interface ShownPair { left: string; right: string; held: PairSide }

const beside = (held: PairSide, map: string, other: string): ShownPair => held === 'left' ? { left: map, right: other, held } : { left: other, right: map, held };
/** The other maps of the group, without those the owner keeps beside this one. `all`: he wants to see these as well. */
const others = ({ members, ...group }: NearCopyGroup, id: string, all: boolean) =>
  members.filter((m) => m.id !== id && (all || !keepsBoth({ members, ...group }, id, m.id))).map((m) => m.id);
const has = (group: NearCopyGroup, id: string) => group.members.some((m) => m.id === id);

export const isPairOf = (group: NearCopyGroup, { left, right }: ShownPair): boolean => left !== right && has(group, left) && has(group, right);

/** The suggested map of a group and the first one beside it */
export function firstPair(group: NearCopyGroup, all = false): ShownPair {
  const [{ id }] = group.members;
  return beside('left', id, others(group, id, all)[0] ?? group.members[1].id);
}

/** The last pair of a group, where the way back from the next one leads */
export function lastPair(group: NearCopyGroup, all = false): ShownPair {
  let shown = firstPair(group, all);
  for (let next: ShownPair | undefined = shown; next; next = stepPair(group, shown, 1, all)) shown = next;
  return shown;
}

/** The next or the previous pair of the same group, if there is one */
export function stepPair(group: NearCopyGroup, shown: ShownPair, by: 1 | -1, all = false): ShownPair | undefined {
  const order = group.members.map((m) => m.id), map = shown[shown.held], at = order.indexOf(shown[shown.held === 'left' ? 'right' : 'left']);
  const next = by > 0 ? others(group, map, all).find((id) => order.indexOf(id) > at) : others(group, map, all).findLast((id) => order.indexOf(id) < at);
  return next === undefined ? undefined : beside(shown.held, map, next);
}

/**
 * Where the comparison goes on after the pair `shown` of `group` was decided, in the groups as they are then. `stays` is
 * the map it goes on with, by the id it has now, on the side `held`: only maps come up beside it that had not come up yet.
 * After them the next group; its number is that of the end when there is none.
 */
export function afterDecision(groups: NearCopyGroup[], index: number, group: NearCopyGroup, shown: ShownPair, stays: string, held: PairSide, all = false): { index: number; shown?: ShownPair } {
  const order = group.members.map((m) => m.id), passed = order.indexOf(shown[shown.held === 'left' ? 'right' : 'left']), at = groups.findIndex((g) => has(g, stays));
  const next = at < 0 ? undefined : others(groups[at], stays, all).find((id) => order.indexOf(id) > passed);
  if (next !== undefined) return { index: at, shown: beside(held, stays, next) };
  const to = at < 0 ? index : at + 1;
  return { index: to, shown: groups[to] && firstPair(groups[to], all) };
}
