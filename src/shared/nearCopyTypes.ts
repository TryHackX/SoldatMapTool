// Response types of GET /api/library/near-copies and /compare and of POST /selected under it (src/server/nearCopies.ts),
// and the group rules the server and the clean-up window share
import type { OwnedMap, OwnerRecord, RenamedMap } from './apiTypes';
import { hasRandomEnding, namesInAdvance } from './mapNames';
import { inEnglish, type TextKey } from './i18n';

/** A library map the near-copy search may look at */
export interface NearCopyCandidate {
  id: string;
  name: string;
  /** Absolute path of the .pms file */
  file: string;
  size: number;
  mtimeMs: number;
  /** Stands for the content of the file whatever its name is (auditKey): decisions about copies are kept by it */
  key?: string;
  /** The name it had before a clean archive cut it, when the map has a random ending and no map of the library has that name */
  firstName?: string;
  /** The owner's stars, category or exclusion of this map */
  record?: OwnerRecord;
  /** It came with the game */
  isVanillaMap?: true;
  /** How much of the owner's own work is in a map: 3 = stars or a category, 2 = excluded from training, 1 = favourite or
   * tagged. An excluded map must not push out one he rated, nor be traded for a copy that would train. */
  keep?: number;
}

export interface NearCopyMember extends NearCopyCandidate {
  polygons: number;
  props: number;
  /** Active bot waypoints */
  waypoints: number;
  /** Digest of jet fuel, kits, special polygons and the active spawn points, bot waypoints and colliders themselves:
   * equal only when the copies play the same */
  gameplay: string;
  /** The member the search proposes to keep: your ratings and favourites first, then no copy suffix, a name
   * that is not cut short (ctf_cs_militia rather than ctf_cs_mil), the newest file and the shortest name */
  suggested: boolean;
}

export interface NearCopyPair { a: string; b: string; score: number }

export interface NearCopyGroup {
  members: NearCopyMember[];
  pairs: NearCopyPair[];
  best: number;
  /** Members the owner decided to keep both of. They are in one group all the same when another map joins them. */
  both?: Array<[string, string]>;
}

/** What can be decided about two copies: both stay, the copy goes without the stars of the deleted one, the one that is
 * deleted stays deleted (with its own key twice: also without a copy), or the copy of an excluded map stays in the training */
export type CopyDecision = 'both' | 'stars' | 'deleted' | 'trains';

/** A removed map the owner had judged, and its copy in the library that has nothing of it. `keys` stand for the two files. */
export interface RatingLeft { from: string; name: string; to: string; toName: string; score: number; record: OwnerRecord; keys: [string, string] }

export interface NearCopyReport {
  threshold: number;
  maps: number;
  groups: NearCopyGroup[];
  extraCopies: number;
  ms: number;
  /** The groups have exactly the same polygons, and the threshold has no meaning */
  ground?: boolean;
  /** Pairs left out because the owner keeps both maps; with `all` they are in the groups like any other */
  hidden: number;
  all?: boolean;
  ratingsLeft?: RatingLeft[];
}

export interface MapDifference {
  /** English message with {placeholders}; the client translates it */
  message: TextKey | '{file}';
  params?: Record<string, string | number>;
}

export interface PairComparison {
  score: number;
  terrain: number;
  scenery: number;
  mirrored: boolean;
  identicalBytes: boolean;
  /** The part of the polygons of the larger map that the other one has in the same place, whatever their type and colour */
  shared: number;
  /** False for two maps with so little in common that they are hardly versions of one map */
  alike: boolean;
  differences: MapDifference[];
  /** The scenery files that do not have the same picture in both maps */
  otherPictures?: OtherPicture[];
}

/** From this similarity on two maps are copies of one another, not two versions */
export const SAME_MAP = 0.97;
/** A copy has half of the polygons in the same place, most have over 90 %. One that an editor saved a fraction of a pixel
 * aside may share fewer and still looks the same; a map turned over does not play the same. */
export const isCopy = ({ shared, score, mirrored }: Pick<PairComparison, 'shared' | 'score' | 'mirrored'>) => shared >= 0.5 || (score >= SAME_MAP && !mirrored);

/** A scenery file of the left map, the file in its stead in the right map, and the map with the larger, newer drawing of the same thing */
export interface OtherPicture { left: string; right: string; newer?: 'left' | 'right' }

/** A copy or a version of one map, for its details */
export interface CopyOfMap { id: string; name: string; score: number; record?: OwnerRecord }

/** The most maps of the list that can be compared at once: every one is read and held against the others */
export const MOST_SELECTED = 30;

/** The maps selected on the list, in the order in which they are compared */
export interface SelectedMaps {
  /** Maps that are alike stand together, the oldest file first; those like no other selected map come last */
  members: NearCopyMember[];
  /** Pairs to step through, the older map first: neighbours of one group, or simply neighbours when no two maps are alike */
  steps: Array<[string, string]>;
  /** Names of the maps like no other selected one; empty when that is true of all of them */
  apart: string[];
  /** Names of the maps whose file could not be read */
  unreadable: string[];
}

/** Labels of the listed differences that change how a map plays: its kit and jet settings, what its polygons do and its gameplay records */
const PLAY_LABELS = new Set((['jet_fuel', 'grenades_2', 'medikits_2', 'polygon_types', 'bounce', 'walls_players_walk_through', 'spawn_points', 'colliders_2', 'waypoints_2'] satisfies TextKey[]).map((key) => inEnglish(key)));

/** A listed difference the players would meet: other kits or fuel, deadly ground, or another spawn point, collider or bot waypoint */
export const changesPlay = (difference: MapDifference): boolean => PLAY_LABELS.has(String(difference.params?.label ?? ''));

const NAME_LINES: Array<MapDifference['message']> = ['scenery_files_differ', '{file}', 'and_more_2'];

/** A listed difference in names alone: the title of the map, or the names of its texture and scenery files. Whether these files show the same is another question. */
export const isOnlyName = ({ message, params }: MapDifference): boolean =>
  params?.label === inEnglish('map_description') || params?.label === inEnglish('texture_2') || NAME_LINES.includes(message);

/** What sets two maps apart, as far as it helps to sort pairs of copies */
export interface PairKind {
  /** The maps are the same but for their names, or but for the pictures of the scenery and the ground */
  only?: 'name' | 'pictures';
  plays?: true;
  /** The map in which each of the other pictures is the newer drawing; missing when that is not one and the same map */
  newer?: 'left' | 'right';
}

/** What changes the game between the two maps: the labels of those listed differences, each once, in list order */
export const playLabels = (comparison?: Pick<PairComparison, 'differences'>): string[] =>
  [...new Set((comparison?.differences ?? []).filter(changesPlay).map((d) => String(d.params?.label)))];

/**
 * True when the two maps of a pair do not play the same, so the suggested one is not simply the better copy.
 * The comparison decides when there is one: it allows for a copy saved with the whole map moved, which the
 * gameplay digests of the search do not. Without it (the request failed) the digests decide, and a map
 * without a digest counts as different.
 */
export function playsDifferently(left: Pick<NearCopyMember, 'gameplay'>, right: Pick<NearCopyMember, 'gameplay'>,
  comparison?: Pick<PairComparison, 'differences'>): boolean {
  if (comparison) return comparison.differences.some(changesPlay);
  return !left.gameplay || left.gameplay !== right.gameplay;
}

export type CompareAction = 'left' | 'right' | 'both' | 'name' | 'undo' | 'previous' | 'next';
const COMPARE_KEYS: Record<string, CompareAction> =
  { ArrowLeft: 'left', ArrowRight: 'right', b: 'both', n: 'name', Backspace: 'undo', ArrowUp: 'previous', ArrowDown: 'next', ' ': 'next' };

/**
 * What a key does in the comparison of near copies. A decision takes a fresh press on a pair that has been seen: a held
 * key would otherwise go on deciding the pairs that follow, unseen. The way through the pairs decides nothing and may repeat.
 */
export function compareKeyAction(key: string, repeat: boolean, ready: boolean): CompareAction | undefined {
  const action = COMPARE_KEYS[key.length === 1 ? key.toLowerCase() : key];
  if (action === 'previous' || action === 'next') return action;
  return repeat || (!ready && action !== 'undo') ? undefined : action;
}

/** Pairs at or above this score are copies in all but name or scenery file variant */
export const CERTAIN_COPY = 0.995;
/** Scores are sums of fractions: a pair exactly on a threshold may come out a rounding step below it */
const SCORE_TOLERANCE = 1e-9;
export const reachesScore = (score: number, threshold: number) => score >= threshold - SCORE_TOLERANCE;

/** The groups with what some of their maps have taken over from a copy that was moved away */
export function withRecords(groups: NearCopyGroup[], taken: readonly OwnedMap[] = []): NearCopyGroup[] {
  const news = new Map(taken.map(({ id, ...record }) => [id, record]));
  return groups.map((g) => !g.members.some((m) => news.has(m.id)) ? g : { ...g, members: g.members.map((m) =>
    news.has(m.id) ? { ...m, record: { ...m.record, ...news.get(m.id) }, keep: Math.max(m.keep ?? 0, 3) } : m) });
}

/** What makes one of two maps the better one to keep, the strongest reason first: above 0 for `b` */
function preference(members: NearCopyMember[]): Array<(a: NearCopyMember, b: NearCopyMember) => number> {
  const suffix = (m: NearCopyMember) => (hasRandomEnding(m.name) ? 1 : 0);
  // A name that another member continues mid-word was cut short (ctf_cs_mil → ctf_cs_militia).
  // A name continued after a separator is a variant, not a cut (ctf_cs_militia → ctf_cs_militia_p).
  const names = members.map((m) => m.name.toLowerCase());
  const cut = (m: NearCopyMember) => {
    const own = m.name.toLowerCase();
    return names.some((n) => n.length > own.length && n.startsWith(own) && /[a-z0-9]/.test(n[own.length])) ? 1 : 0;
  };
  return [
    (a, b) => (b.keep ?? 0) - (a.keep ?? 0), (a, b) => suffix(a) - suffix(b), (a, b) => cut(a) - cut(b),
    (a, b) => b.mtimeMs - a.mtimeMs, (a, b) => a.name.length - b.name.length,
  ];
}

/** Sort order of a group: the member to keep first */
export function keepOrder(members: NearCopyMember[]) {
  const rules = preference(members);
  return (a: NearCopyMember, b: NearCopyMember) => rules.reduce((order, rule) => order || rule(a, b), 0) || a.name.localeCompare(b.name);
}

/** Why the search proposes to keep the suggested map of a group and not the next best one, as a message for t() */
export function suggestionReason(members: NearCopyMember[]): TextKey | undefined {
  const kept = members.find((m) => m.suggested), [next] = members.filter((m) => m !== kept).sort(keepOrder(members));
  if (!kept || !next) return undefined;
  const rule = preference(members).findIndex((better) => better(kept, next) !== 0);
  if (rule >= 0 && preference(members)[rule](kept, next) > 0) return 'you_kept_it_just_now';
  return rule === 0 ? (kept.keep === 3 ? 'you_rated_it_or_gave_it_a_category' : kept.keep === 2 ? 'you_excluded_it_from_training' : 'it_is_a_favourite_or_has_your_tags')
    : ([undefined, 'its_name_has_no_random_ending', 'its_name_is_not_cut_short', 'its_file_is_newer', 'its_name_is_shorter'] satisfies Array<TextKey | undefined>)[rule];
}

/**
 * The maps "Keep the suggested map" may move away. A group is joined through any chain of pairs, so its best
 * score says nothing about a given member: each one needs its own certain pair with the suggested map and the
 * same gameplay records. The suggested map itself always stays.
 */
export function bulkRemovals(groups: NearCopyGroup[]): NearCopyMember[] {
  const out: NearCopyMember[] = [];
  for (const g of groups) {
    const keeper = g.members.find((m) => m.suggested);
    if (!keeper || g.members.length < 2) continue;
    for (const m of g.members) {
      if (m.id === keeper.id || !m.gameplay || m.gameplay !== keeper.gameplay || keepsBoth(g, keeper.id, m.id)) continue;
      const direct = g.pairs.some((p) => ((p.a === keeper.id && p.b === m.id) || (p.a === m.id && p.b === keeper.id)) &&
        reachesScore(p.score, CERTAIN_COPY));
      if (direct) out.push(m);
    }
  }
  return out;
}

const folderOf = (file: string) => file.replace(/[^\\/]*$/, '');

/** The names chosen in advance for the suggested maps when the maps `going` are moved away: [map that stays, its new name] */
export function normalNames(groups: NearCopyGroup[], going: ReadonlySet<string>): Array<[string, string]> {
  const maps = groups.map(({ members }) => {
    const stays = members.find((m) => m.suggested)!;
    // In another folder the name does not become free
    return { ...stays, go: members.filter((m) => going.has(m.id) && folderOf(m.file) === folderOf(stays.file)).map((m) => m.name) };
  });
  return namesInAdvance(maps).flatMap((name, i): Array<[string, string]> => name === maps[i].name ? [] : [[maps[i].id, name]]);
}

/** A group with only these members and pairs. It falls apart when nothing joins two of them any more; each part gets its
 * own best score and suggested map. `keptId` is the map the owner just chose to keep: it is the suggestion of its part. */
function regroup(group: NearCopyGroup, members: NearCopyMember[], pairs: NearCopyPair[], keptId?: string): NearCopyGroup[] {
  const parent = new Map(members.map((m) => [m.id, m.id]));
  const find = (id: string): string => {
    const up = parent.get(id)!;
    if (up === id) return id;
    const root = find(up);
    parent.set(id, root);
    return root;
  };
  for (const p of pairs) parent.set(find(p.a), find(p.b));
  const parts = new Map<string, NearCopyMember[]>();
  for (const m of members) {
    const root = find(m.id);
    parts.set(root, [...(parts.get(root) ?? []), m]);
  }
  const split: NearCopyGroup[] = [];
  for (const part of parts.values()) {
    if (part.length < 2) continue;
    const ids = new Set(part.map((m) => m.id)), both = group.both?.filter(([a, b]) => ids.has(a) && ids.has(b));
    const partPairs = pairs.filter((p) => ids.has(p.a)).sort((x, y) => y.score - x.score);
    const sorted = part.map((m) => ({ ...m, suggested: false })).sort(keepOrder(part));
    const kept = sorted.findIndex((m) => m.id === keptId);
    if (kept > 0) sorted.unshift(...sorted.splice(kept, 1));
    sorted[0].suggested = true;
    split.push({ members: sorted, pairs: partPairs, best: partPairs[0]?.score ?? 0, ...(both?.length && { both }) });
  }
  // The part with the map just kept stays where the group was, so a comparison open on it carries on
  return split.sort((x, y) => Number(y.members[0].id === keptId) - Number(x.members[0].id === keptId) || y.best - x.best);
}

/** The groups after some members left the library */
export function withoutMembers(groups: NearCopyGroup[], removed: ReadonlySet<string>, keptId?: string): NearCopyGroup[] {
  return groups.flatMap((g) => !g.members.some((m) => removed.has(m.id)) ? [g]
    : regroup(g, g.members.filter((m) => !removed.has(m.id)), g.pairs.filter((p) => !removed.has(p.a) && !removed.has(p.b)), keptId));
}

const samePair = (a: string, b: string) => ([x, y]: readonly [string, string]) => (x === a && y === b) || (x === b && y === a);
export const keepsBoth = (group: NearCopyGroup, a: string, b: string): boolean => !!group.both?.some(samePair(a, b));

/** The groups once the owner keeps both of two maps. The pair is gone; a third map may still join the two. */
export function withoutPair(groups: NearCopyGroup[], a: string, b: string): NearCopyGroup[] {
  return groups.flatMap((g) => !(g.members.some((m) => m.id === a) && g.members.some((m) => m.id === b)) ? [g]
    : regroup({ ...g, both: [...g.both ?? [], [a, b]] }, g.members, g.pairs.filter((p) => !samePair(a, b)([p.a, p.b])), g.members.find((m) => m.suggested)?.id));
}

/** The groups while all pairs are shown: the decision about one of them is only marked */
export const withDecision = (groups: NearCopyGroup[], a: string, b: string, both: boolean): NearCopyGroup[] =>
  groups.map((g) => !(g.members.some((m) => m.id === a) && g.members.some((m) => m.id === b)) ? g
    : { ...g, both: [...(g.both ?? []).filter((pair) => !samePair(a, b)(pair)), ...(both ? [[a, b] as [string, string]] : [])] });

/** The groups after some maps got another name */
export function withNames(groups: NearCopyGroup[], renamed: readonly RenamedMap[] = []): NearCopyGroup[] {
  const news = new Map(renamed.map((map) => [map.from, map])), idOf = (id: string) => news.get(id)?.id ?? id;
  // A first name that is given is free for no other map
  const given = new Set(renamed.map(({ name }) => name.toLowerCase())), free = ({ firstName }: NearCopyMember) => firstName && !given.has(firstName.toLowerCase()) ? firstName : undefined;
  return groups.map((g) => !g.members.some((m) => news.has(m.id) || free(m) !== m.firstName) ? g : { ...g,
    members: g.members.map((m) => ({ ...m, id: idOf(m.id), name: news.get(m.id)?.name ?? m.name, file: news.get(m.id)?.file ?? m.file, firstName: news.has(m.id) ? undefined : free(m) })),
    pairs: g.pairs.map((p) => ({ ...p, a: idOf(p.a), b: idOf(p.b) })), ...(g.both && { both: g.both.map(([a, b]): [string, string] => [idOf(a), idOf(b)]) }) });
}
