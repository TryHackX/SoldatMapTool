import type { OwnerRecord } from '@shared/apiTypes';
import { keepOrder, keepsBoth, type NearCopyGroup, type NearCopyMember, type PairKind } from '@shared/nearCopyTypes';

/** The small filters over the list of near copies: what sets the maps of a pair apart, or that he has rated one of them */
export type PairFilter = 'pictures' | 'name' | 'plays' | 'rated';
/** What the server found out about pairs, by `pairKey`; null for a pair that could not be compared */
export type PairKinds = ReadonlyMap<string, PairKind | null>;

const contentOf = ({ key, id }: NearCopyMember) => key ?? id;
export const pairKey = (left: NearCopyMember, right: NearCopyMember) => contentOf(left) + '|' + contentOf(right);

/** The pairs the comparison goes through: the suggested map and each of the others, without those he keeps beside it. `all`: with those too. */
export const pairsOf = (group: NearCopyGroup, all = false): Array<[NearCopyMember, NearCopyMember]> => {
  const [stays, ...others] = group.members;
  return others.filter((map) => all || !keepsBoth(group, stays.id, map.id)).map((map) => [stays, map]);
};

function fits(filter: PairFilter, left: NearCopyMember, right: NearCopyMember, kinds: PairKinds): boolean {
  if (filter === 'rated') return !left.record?.rating !== !right.record?.rating;
  const kind = kinds.get(pairKey(left, right));
  return filter === 'plays' ? !!kind?.plays : kind?.only === filter;
}

export function countPairs(groups: readonly NearCopyGroup[], kinds: PairKinds, all = false): Record<PairFilter, number> {
  const count = { pictures: 0, name: 0, plays: 0, rated: 0 };
  for (const group of groups) for (const [left, right] of pairsOf(group, all)) {
    for (const filter of Object.keys(count) as PairFilter[]) if (fits(filter, left, right, kinds)) count[filter]++;
  }
  return count;
}

/** The groups with only the maps that make such a pair with the suggested one */
export function filterGroups(groups: NearCopyGroup[], filter: PairFilter | undefined, kinds: PairKinds, all = false): NearCopyGroup[] {
  if (!filter) return groups;
  return groups.flatMap((group) => {
    const pairs = pairsOf(group, all).filter(([left, right]) => fits(filter, left, right, kinds));
    if (!pairs.length) return [];
    const members = [group.members[0], ...pairs.map(([, right]) => right)], ids = new Set(members.map(({ id }) => id));
    const own = group.pairs.filter(({ a, b }) => ids.has(a) && ids.has(b));
    return [{ ...group, members, pairs: own, best: own.length ? Math.max(...own.map(({ score }) => score)) : group.best }];
  });
}

/** Maps that go in one step, and the one of their group that stays */
export interface Removal { group: NearCopyGroup; stays: NearCopyMember; go: NearCopyMember[] }

/** Of two maps he judged differently he chooses himself: other stars, another category, or only one of them is excluded */
function judgedApart(a: OwnerRecord = {}, b: OwnerRecord = {}): boolean {
  return !!a.excluded !== !!b.excluded || (!!a.rating && !!b.rating && a.rating !== b.rating) || (!!a.category && !!b.category && a.category !== b.category);
}

/**
 * The easy pairs, for one button. `name`: the suggested map stays, and copies that are the same but for their names go.
 * `pictures`: the map with the new scenery stays, suggested or not. When several have newer pictures than the suggested one,
 * nobody has compared those with each other, so only it goes, and the others stay in the list.
 */
export function easyRemovals(groups: readonly NearCopyGroup[], what: 'name' | 'pictures', kinds: PairKinds): Removal[] {
  return groups.flatMap((group) => {
    const pairs = pairsOf(group).filter(([left, right]) => kinds.get(pairKey(left, right))?.only === what), suggested = group.members[0];
    const newerIs = (side: 'left' | 'right') => pairs.filter(([left, right]) => kinds.get(pairKey(left, right))!.newer === side).map(([, right]) => right);
    const better = what === 'pictures' ? newerIs('right') : [], stays = [...better].sort(keepOrder(group.members)).find((map) => !judgedApart(map.record, suggested.record)) ?? suggested;
    if (better.length && stays === suggested) return [];
    const go: NearCopyMember[] = [];
    // One map takes over the records of all that go, so those must agree with each other too
    for (const map of [...(stays === suggested ? [] : [suggested]), ...(what === 'pictures' ? newerIs('left') : pairs.map(([, right]) => right))]) {
      if (![stays, ...go].some(({ record }) => judgedApart(map.record, record)) && !keepsBoth(group, stays.id, map.id)) go.push(map);
    }
    return go.length ? [{ group, stays, go }] : [];
  });
}
