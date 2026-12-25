import type { PmsMapData } from './pmsParser';

/**
 * Objects of the map that the editor handles as one thing. Each of them names its group in the field `group`: edits take
 * the fields of an object along, so it stays in its group wherever it moves in the lists of the map.
 */
export interface ObjectGroup {
  id: number;
  name: string;
  hidden?: true;
  locked?: true;
}

/** Objects by their places in the lists of a map, as in a selection */
export interface ObjectPlaces {
  polygons: number[];
  props: number[];
  spawns: number[];
  colliders: number[];
  waypoints: number[];
}

/** A group as a project file keeps it: a .pms has no room for the field `group` */
export interface StoredGroup extends ObjectPlaces {
  name: string;
  hidden?: true;
  locked?: true;
}

type Member = { group?: number };
type Kind = keyof ObjectPlaces;
/** The kinds of objects as a selection names them, and their lists in the map */
export const OBJECT_LISTS = [['polygons', 'polygons'], ['props', 'props'], ['spawns', 'spawnpoints'], ['colliders', 'colliders'], ['waypoints', 'waypoints']] as const;
export const GROUP_NAME_LENGTH = 60;

const membersIn = (map: PmsMapData, kind: Kind): readonly Member[] => map[OBJECT_LISTS.find(([name]) => name === kind)![1]];
const places = (find: (kind: Kind) => number[]) => Object.fromEntries(OBJECT_LISTS.map(([kind]) => [kind, find(kind)])) as unknown as ObjectPlaces;
const placesOf = (map: PmsMapData, wanted: (group: number | undefined, place: number, kind: Kind) => boolean) => places((kind) =>
  membersIn(map, kind).flatMap(({ group }, i) => (wanted(group, i, kind) ? [i] : [])));

export const objectsOfGroup = (map: PmsMapData, id: number): ObjectPlaces => placesOf(map, (group) => group === id);
export const groupById = (map: PmsMapData, id: number | null | undefined) => map.editorGroups?.find((group) => group.id === id);

/** How many of these objects are in each group; all objects of the map without `among` */
function countByGroup(map: PmsMapData, among?: ObjectPlaces): Map<number, number> {
  const counts = new Map<number, number>();
  const count = ({ group }: Member = {}) => { if (group !== undefined) counts.set(group, (counts.get(group) ?? 0) + 1); };
  if (map.editorGroups?.length) for (const [kind] of OBJECT_LISTS) {
    const list = membersIn(map, kind);
    if (among) for (const i of among[kind]) count(list[i]);
    else list.forEach(count);
  }
  return counts;
}

const countObjects = (among: ObjectPlaces) => OBJECT_LISTS.reduce((sum, [kind]) => sum + among[kind].length, 0);

/** The groups some of these objects are in */
export function groupsAmong(map: PmsMapData, among: ObjectPlaces): ObjectGroup[] {
  const found = countByGroup(map, among);
  return found.size ? map.editorGroups!.filter(({ id }) => found.has(id)) : [];
}

/** The groups that are among these objects with all they have */
export function wholeGroupsAmong(map: PmsMapData, among: ObjectPlaces): ObjectGroup[] {
  const found = countByGroup(map, among);
  if (!found.size) return [];
  const all = countByGroup(map);
  return map.editorGroups!.filter(({ id }) => found.has(id) && found.get(id) === all.get(id));
}

/** The group these objects are, when they are exactly one */
export function groupFormedBy(map: PmsMapData, among: ObjectPlaces): ObjectGroup | undefined {
  const [group, another] = groupsAmong(map, among);
  return group && !another && countObjects(among) === countByGroup(map).get(group.id) ? group : undefined;
}

/** The selection with all objects of the groups it touches. Those of the group `open` are taken one by one. */
export function withWholeGroups<T extends ObjectPlaces>(map: PmsMapData, chosen: T, open: number | null = null): T {
  const touched = countByGroup(map, chosen);
  if (open !== null) touched.delete(open);
  if (!touched.size) return chosen;
  return { ...chosen, ...places((kind) => {
    const taken = new Set(chosen[kind]);
    return membersIn(map, kind).flatMap(({ group }, i) => (taken.has(i) || (group !== undefined && touched.has(group)) ? [i] : []));
  }) };
}

const NONE: ReadonlySet<number> = new Set();
const known = new WeakMap<readonly ObjectGroup[], { hidden: ReadonlySet<number>; closed: ReadonlySet<number> }>();
function closedIn({ editorGroups }: PmsMapData) {
  if (!editorGroups) return { hidden: NONE, closed: NONE };
  let found = known.get(editorGroups);
  if (!found) {
    const ids = (of: (group: ObjectGroup) => unknown) => new Set(editorGroups.filter(of).map(({ id }) => id));
    known.set(editorGroups, (found = { hidden: ids(({ hidden }) => hidden), closed: ids(({ hidden, locked }) => hidden || locked) }));
  }
  return found;
}
/** Whether the group of this object is hidden, and whether it is hidden or locked: then nothing on the map picks or changes it */
export const isHiddenByGroup = (map: PmsMapData, object: Member | undefined) => object?.group !== undefined && closedIn(map).hidden.has(object.group);
export const isClosedByGroup = (map: PmsMapData, object: Member | undefined) => object?.group !== undefined && closedIn(map).closed.has(object.group);

/** These objects without those of hidden and locked groups; the same ones when there are none */
export function withoutClosedGroups<T extends ObjectPlaces>(map: PmsMapData, chosen: T): T {
  if (!closedIn(map).closed.size) return chosen;
  const open = places((kind) => chosen[kind].filter((i) => !isClosedByGroup(map, membersIn(map, kind)[i])));
  return countObjects(open) === countObjects(chosen) ? chosen : { ...chosen, ...open };
}

/** The map as it is seen, without the objects of hidden groups; the same map when none is hidden */
export function withoutHiddenGroups(map: PmsMapData): PmsMapData {
  if (!closedIn(map).hidden.size) return map;
  const seen = <T extends Member>(list: T[]) => (list.some((object) => isHiddenByGroup(map, object)) ? list.filter((object) => !isHiddenByGroup(map, object)) : list);
  return { ...map, polygons: seen(map.polygons), props: seen(map.props), spawnpoints: seen(map.spawnpoints), colliders: seen(map.colliders), waypoints: seen(map.waypoints) };
}

/** Gives each of these objects another group, or none. The bytes an object has from its file stay: it is the same for the game. */
function regroup(map: PmsMapData, chosen: ObjectPlaces, groupFor: (group: number | undefined) => number | undefined): PmsMapData {
  const next = { ...map } as PmsMapData & Record<(typeof OBJECT_LISTS)[number][1], Member[]>;
  let changed = false;
  for (const [kind, name] of OBJECT_LISTS) {
    const list: Member[] = [...map[name]];
    let touched = false;
    for (const i of chosen[kind]) {
      if (!list[i]) continue;
      const { group, ...object } = list[i], wanted = groupFor(group);
      if (wanted === group) continue;
      list[i] = wanted === undefined ? object : { ...object, group: wanted };
      touched = true;
    }
    if (touched) next[name] = list as never;
    changed ||= touched;
  }
  return changed ? next : map;
}

/** The map without groups that lost their last object; the same map when all have one */
export function withoutEmptyGroups(map: PmsMapData): PmsMapData {
  if (!map.editorGroups) return map;
  const counts = countByGroup(map), left = map.editorGroups.filter(({ id }) => counts.has(id));
  return left.length && left.length === map.editorGroups.length ? map : { ...map, editorGroups: left.length ? left : undefined };
}

/** The name, with the next free number when a group has it already */
export function freeGroupName(groups: readonly ObjectGroup[], name: string): string {
  const taken = new Set(groups.map((group) => group.name)), base = name.replace(/ \d+$/, '');
  if (!taken.has(name)) return name;
  let n = 2;
  while (taken.has(`${base} ${n}`)) n++;
  return `${base} ${n}`;
}

function addGroup(groups: ObjectGroup[], like: Omit<ObjectGroup, 'id'>): number {
  const id = Math.max(0, ...groups.map((group) => group.id)) + 1;
  groups.push({ ...like, id, name: freeGroupName(groups, like.name) });
  return id;
}

/** Makes these objects one group. A single whole group among them takes the others in and keeps its name. */
export function joinToGroup(map: PmsMapData, chosen: ObjectPlaces, name: string): { map: PmsMapData; id: number } {
  const [group, another] = wholeGroupsAmong(map, chosen), groups = [...(map.editorGroups ?? [])];
  const id = group && !another ? group.id : addGroup(groups, { name });
  return { map: withoutEmptyGroups(regroup({ ...map, editorGroups: groups }, chosen, () => id)), id };
}

/** Takes these objects out of their groups. */
export const leaveGroups = (map: PmsMapData, chosen: ObjectPlaces): PmsMapData => withoutEmptyGroups(regroup(map, chosen, () => undefined));

/** Puts those of these objects that are in no group into this one. */
export const addToGroup = (map: PmsMapData, chosen: ObjectPlaces, id: number): PmsMapData => regroup(map, chosen, (group) => group ?? id);

export function changeGroup(map: PmsMapData, id: number, change: { name?: string; hidden?: boolean; locked?: boolean }): PmsMapData {
  return { ...map, editorGroups: map.editorGroups?.map((group) => {
    if (group.id !== id) return group;
    const { name, hidden, locked } = { ...group, ...change };
    return { id, name, ...(hidden && { hidden }), ...(locked && { locked }) };
  }) };
}

/**
 * Mirror images are made with all fields of their originals and still name the groups of those. `targets` says into which
 * group the images of each group go; null: into none, undefined: into a new one with the same name and a number.
 */
export function addMirroredGroups(mirrored: PmsMapData, images: ObjectPlaces, targets: ReadonlyMap<number, number | null | undefined>): PmsMapData {
  const map = withoutEmptyGroups(mirrored), groups = [...(map.editorGroups ?? [])], found = new Map(targets);
  for (const group of groupsAmong(map, images)) if (found.get(group.id) === undefined) found.set(group.id, addGroup(groups, group));
  return withoutEmptyGroups(regroup({ ...map, editorGroups: groups }, images, (group) => (group === undefined ? undefined : found.get(group) ?? undefined)));
}

/** Mirrored copies beside their originals: the groups that were copied as a `whole` become new ones, and the copy of a part stays in its group. */
export const groupCopies = (copied: PmsMapData, copies: ObjectPlaces, whole: readonly ObjectGroup[]): PmsMapData =>
  addMirroredGroups(copied, copies, new Map(groupsAmong(copied, copies).map(({ id }) => [id, whole.some((group) => group.id === id) ? undefined : id])));

/** Puts new objects into new groups with these names: `members[k]` are the objects of the k-th one. */
export function withNewGroups(map: PmsMapData, names: readonly string[], members: readonly ObjectPlaces[]): PmsMapData {
  const groups = [...(map.editorGroups ?? [])], ids = names.map((name) => addGroup(groups, { name }));
  return withoutEmptyGroups(ids.reduce<PmsMapData>((next, id, k) => regroup(next, members[k], () => id), { ...map, editorGroups: groups }));
}

/** The locked groups in which an edit changed, added or removed an object */
export function lockedGroupsChanged(before: PmsMapData, after: PmsMapData, same: (a: object, b: object) => boolean): ObjectGroup[] {
  const locked = before.editorGroups?.filter((group) => group.locked) ?? [];
  if (!locked.length || OBJECT_LISTS.every(([, list]) => before[list] === after[list])) return [];
  return locked.filter(({ id }) => OBJECT_LISTS.some(([kind, list]) => {
    if (before[list] === after[list]) return false;
    const [was, now] = [before, after].map((map) => membersIn(map, kind).filter(({ group }) => group === id));
    return was.length !== now.length || was.some((object, i) => object !== now[i] && !same(object, now[i]));
  }));
}

export function storedGroups(map: PmsMapData): StoredGroup[] | undefined {
  return withoutEmptyGroups(map).editorGroups?.map(({ id, ...group }) => ({ ...group, ...objectsOfGroup(map, id) }));
}

/** The groups of a project file; what is none is left out, because the map is worth more than its groups. */
export function readStoredGroups(value: unknown): StoredGroup[] | undefined {
  if (!Array.isArray(value)) return;
  const groups = value.flatMap((raw: Record<string, unknown> | null) => {
    const name = typeof raw?.name === 'string' ? raw.name.trim().slice(0, 2 * GROUP_NAME_LENGTH) : '';
    if (!raw || !name) return [];
    const objects = places((kind) => (Array.isArray(raw[kind]) ? raw[kind].filter((i) => Number.isInteger(i) && i >= 0) : []));
    return [{ name, ...(raw.hidden === true && { hidden: true as const }), ...(raw.locked === true && { locked: true as const }), ...objects }];
  });
  return groups.length ? groups : undefined;
}

export function restoreGroups(map: PmsMapData, stored: readonly StoredGroup[] | undefined): PmsMapData {
  if (!stored) return map;
  const groups = stored.map(({ name, hidden, locked }, i) => ({ id: i + 1, name, ...(hidden && { hidden }), ...(locked && { locked }) }));
  return withoutEmptyGroups(stored.reduce<PmsMapData>((next, group, i) => regroup(next, group, (now) => now ?? i + 1), { ...map, editorGroups: groups }));
}
