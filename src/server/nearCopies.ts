import fs from 'node:fs';
import path from 'node:path';
import { parsePmsFull, type PmsMapData } from '../shared/pmsParser';
import {
  findSimilarPairs, groupPairs, mapSignature, mapSimilarity, overlap, pauses, playType, RASTER_SIDE, type MapSignature, type SimilarityResult,
} from './copySignature';
import { CacheFile } from './cacheFile';
import { compareSprite, oversized, spriteSignature } from './mapVisualSignature';

import type { ResolvedAssetInfo } from '../shared/apiTypes';
import { mapChanges, pairSceneryFiles, sceneryBaseName, type RecordChanges } from '../shared/mapChanges';
import { mapFaults } from '../shared/mapFaults';
import { mapMove, type MapMove } from '../shared/mapMove';
import { keepOrder, reachesScore } from '../shared/nearCopyTypes';
import { POLY_TYPES, STEPS_NAMES, WEATHER_NAMES } from '../shared/soldatConstants';
import type {
  MapDifference, NearCopyCandidate, NearCopyGroup, NearCopyMember, NearCopyPair, NearCopyReport, OtherPicture, PairComparison, SelectedMaps,
} from '../shared/nearCopyTypes';
import { inEnglish, type TextKey } from '../shared/i18n';

const WORDS = (RASTER_SIDE * RASTER_SIDE) / 32;
// 5: the digest of the gameplay records covers polygon types, jet fuel and kits
const SIGNATURE_VERSION = 5;
interface Reading {
  /** Whether a map is of any use to a search, from its ground alone: most of the time goes into reading the rest of a signature */
  wanted?: (candidate: NearCopyCandidate, raster: Uint32Array, mirrored: Uint32Array) => boolean;
  /** Ends the reading; what was read by then stays in the cache */
  signal?: AbortSignal;
}

/** Signatures cached by path, size and modification time, so only new or changed maps are parsed again */
export class NearCopyStore {
  private readonly cache: CacheFile;

  constructor(cacheDir: string) {
    this.cache = new CacheFile(path.join(cacheDir, 'map-signatures.sqlite'), (db) => db.exec(`CREATE TABLE IF NOT EXISTS signature (
      path_key TEXT PRIMARY KEY, mtime_ms REAL NOT NULL, file_size INTEGER NOT NULL, version INTEGER NOT NULL,
      rasters BLOB NOT NULL, info TEXT NOT NULL) STRICT`));
  }

  close() {
    this.cache.close();
  }

  /** For maps that were looked at outside the library and do not come back */
  forget(files: readonly string[]) {
    const drop = this.cache.db.prepare('DELETE FROM signature WHERE path_key = ?');
    for (const file of files) drop.run(file.toLowerCase());
  }

  async signatures(candidates: NearCopyCandidate[], reading: Reading = {}): Promise<Array<MapSignature | null>> {
    try {
      return await this.readOrWork(candidates, reading);
    } catch (err) {
      reading.signal?.throwIfAborted();
      this.cache.renew(err);
      return this.readOrWork(candidates, reading);
    }
  }

  private async readOrWork(candidates: NearCopyCandidate[], { wanted, signal }: Reading): Promise<Array<MapSignature | null>> {
    const { db } = this.cache;
    const read = db.prepare('SELECT mtime_ms, file_size, version, rasters, info FROM signature WHERE path_key = ?');
    const write = db.prepare(`INSERT INTO signature (path_key, mtime_ms, file_size, version, rasters, info) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(path_key) DO UPDATE SET mtime_ms = excluded.mtime_ms, file_size = excluded.file_size, version = excluded.version,
      rasters = excluded.rasters, info = excluded.info`);
    const out: Array<MapSignature | null> = [];
    const pause = pauses(signal);
    let open = true;
    db.exec('BEGIN');
    try {
      for (let i = 0; i < candidates.length; i++) {
        const c = candidates[i];
        const key = c.file.toLowerCase();
        const row = read.get(key) as { mtime_ms: number; file_size: number; version: number; rasters: Uint8Array; info: string } | undefined;
        if (row && row.version === SIGNATURE_VERSION && row.file_size === c.size && Math.abs(row.mtime_ms - c.mtimeMs) < 1) {
          const words = new Uint32Array(new Uint8Array(row.rasters).buffer), raster = words.slice(0, WORDS), mirrored = words.slice(WORDS);
          out.push(!wanted || wanted(c, raster, mirrored) ? { ...(JSON.parse(row.info) as Omit<MapSignature, 'raster' | 'mirrored'>), raster, mirrored } : null);
        } else {
          let signature: MapSignature | null = null;
          try {
            signature = mapSignature(parsePmsFull(fs.readFileSync(c.file)));
          } catch {
            signature = null;
          }
          out.push(signature);
          if (signature) {
            const { raster, mirrored, ...info } = signature;
            const rasters = new Uint32Array(WORDS * 2);
            rasters.set(raster);
            rasters.set(mirrored, WORDS);
            write.run(key, c.mtimeMs, c.size, SIGNATURE_VERSION, new Uint8Array(rasters.buffer), JSON.stringify(info));
          }
        }
        if (pause.due()) {
          // Somebody else may use the file meanwhile, so no transaction stays open
          db.exec('COMMIT');
          open = false;
          await pause.rest();
          db.exec('BEGIN');
          open = true;
        }
      }
      db.exec('COMMIT');
      open = false;
    } catch (error) {
      // SQLite may have rolled back by itself: the first error says what is wrong
      try { if (open) db.exec('ROLLBACK'); } catch { /* No open transaction */ }
      throw error;
    }
    return out;
  }
}

function memberOf(candidate: NearCopyCandidate, { polygons, props, gameplay: [, waypoints], gameplayKey }: MapSignature): NearCopyMember {
  return { ...candidate, polygons, props, waypoints, gameplay: gameplayKey, suggested: false };
}

export interface NearCopySearch {
  /** Whether the owner keeps both of the maps with these contents. Such pairs are left out, or with `all` only marked. */
  both?: (a: string, b: string) => boolean;
  all?: boolean;
  signal?: AbortSignal;
  /** The ground of each candidate (MapIndexEntry.ground): then only maps with exactly the same polygons belong together */
  grounds?: ReadonlyArray<string | undefined>;
}

/** All pairs of maps with the same ground, by their places in the list */
function groundPairs(grounds: ReadonlyArray<string | undefined>): Array<{ a: number; b: number }> {
  const same = new Map<string, number[]>();
  grounds.forEach((ground, i) => { if (ground) same.set(ground, [...same.get(ground) ?? [], i]); });
  return [...same.values()].flatMap((maps) => maps.flatMap((a, at) => maps.slice(at + 1).map((b) => ({ a, b }))));
}

/** So many groups the search by ground finds, without reading a map */
export function countGroundGroups(maps: ReadonlyArray<{ ground?: string; key: string }>, both: (a: string, b: string) => boolean): number {
  const pairs = groundPairs(maps.map(({ ground }) => ground)).filter(({ a, b }) => !both(maps[a].key, maps[b].key));
  return groupPairs(maps.length, pairs.map((pair) => ({ ...pair, score: 1 }))).length;
}

/** Groups of maps that are copies or close variants of each other, the most certain groups first */
export async function findNearCopies(store: NearCopyStore, candidates: NearCopyCandidate[], threshold: number, { both, all = false, signal, grounds }: NearCopySearch = {}): Promise<NearCopyReport> {
  const started = Date.now(), searched = candidates.length;
  const twins = grounds && groundPairs(grounds), used = twins && [...new Set(twins.flatMap(({ a, b }) => [a, b]))];
  if (used) candidates = used.map((i) => candidates[i]);
  const read = await store.signatures(candidates, { signal });
  const index = read.flatMap((s, i) => (s ? [i] : []));
  const signatures = index.map((i) => read[i]!), map = (i: number) => candidates[index[i]];
  const keepsBoth = (a: NearCopyCandidate, b: NearCopyCandidate) => !!both && !!a.key && !!b.key && both(a.key, b.key);
  const place = new Map(used?.map((i, at) => [i, index.indexOf(at)]));
  const found = twins ? twins.flatMap(({ a, b }) => {
    const [i, j] = [place.get(a)!, place.get(b)!];
    return i < 0 || j < 0 ? [] : [{ a: i, b: j, score: mapSimilarity(signatures[i], signatures[j]).score }];
  }) : await findSimilarPairs(signatures, threshold, { signal }), open = found.filter((p) => !keepsBoth(map(p.a), map(p.b)));
  const pairs = all ? found : open, together = groupPairs(signatures.length, pairs);
  const groupOf = new Map(together.flatMap((group, at) => group.map((i): [number, number] => [i, at]))), pairsOf = together.map((): NearCopyPair[] => []);
  for (const { a, b, score } of pairs) pairsOf[groupOf.get(a)!].push({ a: map(a).id, b: map(b).id, score });
  const groups = together.map((group, at): NearCopyGroup => {
    const unsorted = group.map((i) => memberOf(map(i), signatures[i]));
    const members = unsorted.sort(keepOrder(unsorted));
    members[0].suggested = true;
    const decided = members.flatMap((a, i) => members.slice(i + 1).filter((b) => keepsBoth(a, b)).map((b): [string, string] => [a.id, b.id]));
    const own = pairsOf[at].sort((x, y) => y.score - x.score);
    return { members, pairs: own, best: own[0]?.score ?? 0, ...(decided.length && { both: decided }) };
  }).sort((x, y) => y.best - x.best || y.members.length - x.members.length);
  return {
    threshold, ...(grounds && { ground: true }), maps: grounds ? searched : signatures.length, groups, hidden: found.length - open.length, ...(all && { all }),
    extraCopies: groups.reduce((sum, g) => sum + g.members.length - 1, 0), ms: Date.now() - started,
  };
}

/** The copies in the library of maps outside it (deleted ones): for every id of those that has any, the most similar first */
export async function copiesInLibrary(store: NearCopyStore, outside: NearCopyCandidate[], library: NearCopyCandidate[], threshold: number, signal?: AbortSignal) {
  const found = new Map<string, Array<{ id: string; score: number }>>();
  if (!outside.length) return found;
  const all = [...outside, ...library], signatures = await store.signatures(all, { signal });
  const index = all.flatMap((_, i) => (signatures[i] ? [i] : []));
  const pairs = await findSimilarPairs(index.map((i) => signatures[i]!), threshold, { signal, outside: index.findIndex((i) => i >= outside.length) });
  for (const { a, b, score } of pairs) {
    const { id } = all[index[Math.min(a, b)]];
    found.set(id, [...(found.get(id) ?? []), { id: all[index[Math.max(a, b)]].id, score }]);
  }
  for (const copies of found.values()) copies.sort((x, y) => y.score - x.score);
  return found;
}

/** The maps of the library that reach `threshold` beside a map, the most similar first. `always` keeps one below it too. */
async function mapsLike(store: NearCopyStore, map: NearCopyCandidate, library: NearCopyCandidate[], threshold: number, always: (copy: NearCopyCandidate) => boolean) {
  const [own] = await store.signatures([map]);
  if (!own) return;
  // The ground counts half of the score, so with this much less of it in common everything else cannot make up for it
  const signatures = await store.signatures(library, { wanted: (copy, raster, mirrored) =>
    always(copy) || reachesScore((5 * Math.max(overlap(own.raster, raster), overlap(own.raster, mirrored)) + 5) / 10, threshold) });
  const found = library.flatMap((copy, i) => {
    const signature = signatures[i], score = signature ? mapSimilarity(own, signature).score : 0;
    return signature && (reachesScore(score, threshold) || always(copy)) ? [{ copy, signature, score }] : [];
  });
  return { own, found: found.sort((x, y) => y.score - x.score) };
}

/** A map outside the library (a deleted one) and after it the most similar ones of the library, the best first. A map with
 * the same name is always among them. */
export async function nearestCopies(store: NearCopyStore, outside: NearCopyCandidate, library: NearCopyCandidate[], threshold = 0.6, most = 8): Promise<NearCopyMember[]> {
  const like = await mapsLike(store, outside, library, threshold, (copy) => copy.name.toLowerCase() === outside.name.toLowerCase());
  return like ? [memberOf(outside, like.own), ...like.found.slice(0, most).map(({ copy, signature }) => memberOf(copy, signature))] : [];
}

/** From this score on another map counts as a copy or a version of the open one. Variants of one layout with other scenery score 0.8 to 0.95 */
const VERSION_OF_A_MAP = 0.8;

/** The copies and versions of a map of the library, the most similar first; none for a map without ground */
export async function copiesOfMap(store: NearCopyStore, map: NearCopyCandidate, library: NearCopyCandidate[], threshold = VERSION_OF_A_MAP): Promise<Array<{ copy: NearCopyCandidate; score: number }>> {
  const like = await mapsLike(store, map, library.filter((copy) => copy.id !== map.id), threshold, () => false);
  return like?.own.polygons ? like.found.filter(({ signature }) => signature.polygons > 0).map(({ copy, score }) => ({ copy, score })) : [];
}

/**
 * Two maps made from one another: much the same picture, or a quarter of the polygons of the smaller one in both.
 * A map that grew at one end has little of the picture left and nearly all of its polygons. Of 5,500 pairs of
 * unrelated maps two in a thousand pass.
 */
const looksAlike = ({ score }: SimilarityResult, move: () => MapMove | undefined) => score >= 0.6 || !!move();

/**
 * How the right map lies from the left one. Two maps with little in common may look mirrored by chance, so the polygons
 * they share have the last word: of 131 pairs in a large library that looked mirrored, three were.
 */
function laidOver(left: PmsMapData['polygons'], right: PmsMapData['polygons'], looksMirrored: boolean): { move?: MapMove; mirrored: boolean } {
  const straight = mapMove(left, right), turned = looksMirrored ? mapMove(left, right, true) : undefined;
  return turned && turned.share > (straight?.share ?? 0) ? { move: turned, mirrored: true } : { move: straight, mirrored: false };
}

const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** The maps the owner selected, versions of one map together and from the oldest to the newest, to be compared in pairs */
export async function compareSelection(candidates: NearCopyCandidate[]): Promise<SelectedMaps> {
  const maps: Array<{ member: NearCopyMember; signature: MapSignature; polygons: PmsMapData['polygons'] }> = [];
  const unreadable: string[] = [];
  let groups: number[][] = [];
  const byAge = [...candidates].sort((a, b) => a.mtimeMs - b.mtimeMs || byName.compare(a.name, b.name));
  for (const candidate of byAge) {
    let map: PmsMapData;
    try {
      map = parsePmsFull(await fs.promises.readFile(candidate.file));
    } catch {
      unreadable.push(candidate.name);
      continue;
    }
    const signature = mapSignature(map), { polygons } = map;
    // The map joins every group with a map like it; the version before it is the most likely one
    const alike = groups.filter((group) => group.findLast((i) => {
      const similarity = mapSimilarity(maps[i].signature, signature);
      return looksAlike(similarity, () => laidOver(maps[i].polygons, polygons, similarity.mirrored).move);
    }) !== undefined);
    groups = [...groups.filter((group) => !alike.includes(group)), [...alike.flat().sort((a, b) => a - b), maps.length]];
    maps.push({ member: memberOf(candidate, signature), signature, polygons });
  }
  const versions = groups.filter((group) => group.length > 1).sort((a, b) => b.length - a.length || a[0] - b[0]);
  const single = groups.filter((group) => group.length === 1).flat().sort((a, b) => a - b);
  const member = (i: number) => maps[i].member;
  return {
    members: [...versions.flat(), ...single].map(member),
    steps: (versions.length ? versions : [single]).flatMap((group) => group.slice(1).map((i, n): [string, string] => [member(group[n]).id, member(i).id])),
    apart: versions.length ? single.map((i) => member(i).name) : [],
    unreadable,
  };
}

/** From this part of the polygons on, a move is one of the whole map: a map widened in the middle has only one half moved */
const WHOLE_MAP = 0.75;

/**
 * The polygons that do something else in the game: those with another type in the same place, and the special ones that
 * one map has more of. Left type, right type (`—` for none) and how many, the most frequent first.
 */
function typeChanges(left: PmsMapData['polygons'], right: PmsMapData['polygons'], { changed, onlyLeft, onlyRight }: RecordChanges): Array<[string, string, number]> {
  const name = (type: number) => (POLY_TYPES[type] ? inEnglish(POLY_TYPES[type].nameKey) : String(type)), found = new Map<string, [string, string, number]>();
  const add = (from: string, to: string, count: number) => {
    const line = found.get(from + '|' + to) ?? [from, to, 0];
    line[2] += count;
    found.set(from + '|' + to, line);
  };
  for (const [i, j] of changed) {
    const from = playType(left[i].polyType), to = playType(right[j].polyType);
    if (from !== to) add(name(from), name(to), 1);
  }
  const more = new Map<number, number>();
  const count = (type: number, by: number) => { if (type && !POLY_TYPES[type]?.isBackground) more.set(type, (more.get(type) ?? 0) + by); };
  for (const i of onlyLeft) count(left[i].polyType, -1);
  for (const j of onlyRight) count(right[j].polyType, 1);
  for (const [type, n] of more) if (n) add(n < 0 ? name(type) : '—', n < 0 ? '—' : name(type), Math.abs(n));
  return [...found.values()].sort((x, y) => y[2] - x[2]);
}

const colourText = (c: PmsMapData['bgColorTop']) => `#${[c.r, c.g, c.b].map((v) => (v & 255).toString(16).padStart(2, '0')).join('')}`;

/** What differs between two maps, in a few lines the owner can read before choosing one */
export function compareMaps(bytesA: Uint8Array, bytesB: Uint8Array): PairComparison {
  const a = parsePmsFull(bytesA), b = parsePmsFull(bytesB);
  const similarity = mapSimilarity(mapSignature(a), mapSignature(b));
  const identicalBytes = bytesA.length === bytesB.length && bytesA.every((v, i) => v === bytesB[i]);
  const differences: MapDifference[] = [];
  for (const [label, x, y] of [
    ['map_description', a.mapName, b.mapName], ['texture_2', a.texture, b.texture],
    ['top_background_colour', colourText(a.bgColorTop), colourText(b.bgColorTop)],
    ['bottom_background_colour', colourText(a.bgColorBtm), colourText(b.bgColorBtm)],
    ['jet_fuel', a.startJet, b.startJet], ['grenades_2', a.grenadePacks, b.grenadePacks], ['medikits_2', a.medikits, b.medikits],
  ] satisfies [TextKey, unknown, unknown][]) {
    if (x !== y) differences.push({ message: 'label_left_right', params: { label: inEnglish(label), left: String(x), right: String(y) } });
  }
  for (const [label, names, x, y] of [['weather_2', WEATHER_NAMES, a.weather, b.weather], ['steps', STEPS_NAMES, a.steps, b.steps]] satisfies [TextKey, Record<number, TextKey>, number, number][]) {
    const name = (n: number) => (names[n] ? inEnglish(names[n]) : String(n));
    if (x !== y) differences.push({ message: 'label_from_to', params: { label: inEnglish(label), from: name(x), to: name(y) } });
  }
  // The comparison window draws a copy saved in another size as large as the other map, so the list must say it
  const sizeA = a.polyBounds, sizeB = b.polyBounds, sizeText = (s: typeof sizeA) => `${Math.round(s.width)} × ${Math.round(s.height)}`;
  if (Math.abs(sizeA.width - sizeB.width) > 1 || Math.abs(sizeA.height - sizeB.height) > 1) {
    differences.push({ message: 'label_left_right', params: { label: inEnglish('map_size'), left: sizeText(sizeA), right: sizeText(sizeB) } });
  }
  const { move, mirrored } = laidOver(a.polygons, b.polygons, similarity.mirrored);
  // The records of a mirrored copy all lie on the other side, which is no move of the map
  if (move && !mirrored && (move.dx || move.dy)) {
    differences.push({ message: move.share >= WHOLE_MAP ? 'whole_map_moved_by_dx_dy_px' : 'part_of_the_map_moved_by_dx_dy_px', params: { dx: move.dx, dy: move.dy } });
  }
  // The records themselves, not only their number: a moved flag changes how the map plays. They are paired by their
  // place, so one that was added or removed does not make all that follow it look changed.
  const found = mapChanges(a, b, move ?? { dx: 0, dy: 0 }, mirrored);
  const tell = (name: TextKey, x: readonly object[], y: readonly object[], { same, changed, onlyLeft, onlyRight }: RecordChanges, orderCounts = false) => {
    const label = inEnglish(name);
    // The game ignores a record that is switched off, so only the number of those counts
    const alike = Math.min(x.length - changed.length - onlyLeft.length, y.length - changed.length - onlyRight.length);
    if (x.length !== y.length) {
      differences.push(x.length && y.length ? { message: 'label_left_right_same_unchanged', params: { label, left: x.length, right: y.length, same: alike } }
        : { message: 'label_left_right', params: { label, left: x.length, right: y.length } });
    } else if (alike < x.length) differences.push({ message: 'label_of_total_changed', params: { label, count: x.length - alike, total: x.length } });
    // What is drawn later covers what was drawn before
    else if (orderCounts && same.some(([, j], n) => n > 0 && j < same[n - 1][1])) differences.push({ message: 'label_in_another_order', params: { label } });
  };
  tell('polygons_2', a.polygons, b.polygons, found.polygons, true);
  for (const [from, to, count] of typeChanges(a.polygons, b.polygons, found.polygons)) {
    differences.push({ message: 'label_from_to_2', params: { label: inEnglish('polygon_types'), from, to, count } });
  }
  const bounce = [...found.polygons.same, ...found.polygons.changed].filter(([i, j]) => a.polygons[i].polyType === 18 &&
    b.polygons[j].polyType === 18 && Math.abs(a.polygons[i].bounciness - b.polygons[j].bounciness) > 0.01).length;
  const { walls: passedA = 0, gaps: gapsA = 0 } = mapFaults(a) ?? {}, { walls: passedB = 0, gaps: gapsB = 0 } = mapFaults(b) ?? {};
  if (passedA !== passedB) differences.push({ message: 'label_left_right', params: { label: inEnglish('walls_players_walk_through'), left: passedA, right: passedB } });
  if (gapsA !== gapsB) differences.push({ message: 'label_left_right', params: { label: inEnglish('gaps_inside_walls'), left: gapsA, right: gapsB } });
  if (bounce) differences.push({ message: 'label_of_total_changed', params: { label: inEnglish('bounce'), count: bounce, total: a.polygons.filter((p) => p.polyType === 18).length } });
  tell('sceneries_placed', a.props, b.props, found.scenery, true);
  tell('spawn_points', a.spawnpoints, b.spawnpoints, found.spawns);
  tell('colliders_2', a.colliders, b.colliders, found.colliders);
  tell('waypoints_2', a.waypoints, b.waypoints, found.waypoints);
  const renamed = a.scenery.flatMap(({ filename }, i) => {
    const other = b.scenery[found.files[i]]?.filename ?? '—';
    return filename.toLowerCase() === other.toLowerCase() ? [] : [`${filename} → ${other}`];
  });
  b.scenery.forEach(({ filename }, i) => { if (!found.files.includes(i)) renamed.push(`— → ${filename}`); });
  if (renamed.length) {
    differences.push({ message: 'scenery_files_differ', params: { count: renamed.length } });
    for (const line of renamed.slice(0, 8)) differences.push({ message: '{file}', params: { file: line } });
    if (renamed.length > 8) differences.push({ message: 'and_more_2', params: { count: renamed.length - 8 } });
  }
  const { same, changed } = found.polygons, shared = (same.length + changed.length) / Math.max(a.polygons.length, b.polygons.length, 1);
  return { ...similarity, mirrored, identicalBytes, shared, alike: looksAlike(similarity, () => move), differences };
}

/** At least so alike, two pictures of about one size are one picture, saved again. Below the second number they show another thing. */
const SAME_PICTURE = 0.97, OTHER_THING = 0.35;
/** A picture with so many times the pixels is the newer drawing. The new ones in the archives mostly have over eight times as many. */
const NEWER_DRAWING = 2;

/**
 * The scenery files whose picture is not the same in the right map. Many a map lies about twice, with the small old
 * drawings and with the large new ones under the same names, and the owner keeps the copy with the new ones. The names do
 * not tell: archives give their files new names, and the game shows a PNG in the place of a BMP. So both are looked at.
 */
export async function otherPictures(left: readonly ResolvedAssetInfo[], right: readonly ResolvedAssetInfo[]): Promise<OtherPicture[]> {
  return (await comparePictures(left, right)).found;
}

type Drawing = Pick<ResolvedAssetInfo, 'referencedName' | 'pngOverrideFullPath' | 'diskFullPath'>;
const sameName = (left: Drawing, right: Drawing) => sceneryBaseName(left.referencedName) === sceneryBaseName(right.referencedName);

/** Whether two files show the same. If not: whether they show the same thing, and which of the two is the newer drawing of it.
 * Undefined when nobody can say it, because a file is missing or cannot be looked at. */
export async function comparePicture(left?: Drawing, right?: Drawing): Promise<{ same: boolean; sameThing: boolean; newer?: 'left' | 'right' } | undefined> {
  const paths = [left, right].map((one) => one?.pngOverrideFullPath || one?.diskFullPath || undefined), same = { same: true, sameThing: true };
  if (!left || !right || !paths[0] || !paths[1]) return paths[0] === paths[1] && (!left || !right || sameName(left, right)) ? same : undefined;
  if (paths[0] === paths[1]) return same;
  const [a, b] = await Promise.all([spriteSignature(paths[0]), spriteSignature(paths[1])]);
  // Of a picture too large to be looked at only the size is known
  const [sizeA, sizeB] = [a ?? await oversized(paths[0]), b ?? await oversized(paths[1])];
  if (!sizeA || !sizeB) return undefined;
  const alike = a && b ? compareSprite(a, b) : undefined, times = (sizeA.width * sizeA.height) / (sizeB.width * sizeB.height);
  const newer = times >= NEWER_DRAWING ? 'left' : times <= 1 / NEWER_DRAWING ? 'right' : undefined, named = sameName(left, right);
  if (alike === undefined && (!newer || !named)) return undefined;
  if (!newer && alike! >= SAME_PICTURE) return same;
  const sameThing = named || alike! >= OTHER_THING;
  return { same: false, sameThing, ...(sameThing && newer && { newer }) };
}

/** The same, and whether there is a picture of which nobody can say it */
export async function comparePictures(left: readonly ResolvedAssetInfo[], right: readonly ResolvedAssetInfo[]): Promise<{ found: OtherPicture[]; unknown: boolean }> {
  const names = (assets: readonly ResolvedAssetInfo[]) => assets.map((asset) => asset.referencedName);
  const files = pairSceneryFiles(names(left), names(right)), found: OtherPicture[] = [];
  let unknown = false;
  for (const [i, asset] of left.entries()) {
    const other = right[files[i]], [seen, seenToo] = [asset, other].map((one) => one?.usedCount ? one : undefined), difference = await comparePicture(seen, seenToo);
    if (!difference) unknown = true;
    else if (!difference.same) found.push({ left: asset.referencedName, right: other.referencedName, ...(difference.newer && { newer: difference.newer }) });
  }
  return { found, unknown };
}
