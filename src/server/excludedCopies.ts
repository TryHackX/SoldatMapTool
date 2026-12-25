/** Maps of the library that are copies of a map the owner excluded from training and are still learned from. */
import fs from 'node:fs';
import path from 'node:path';
import type { MapIndexEntry } from '../shared/apiTypes';
import { SAME_MAP, type NearCopyCandidate } from '../shared/nearCopyTypes';
import { auditKey, fileOfKey } from './climbCollections';
import type { RemovedMap } from './leftOutMaps';
import { copiesInLibrary, copiesOfMap, type NearCopyStore } from './nearCopies';
import type { Excluded } from './trainingStore';

/** So many new exclusions are quicker held against the library one by one than all together */
const FEW = 10;

export class ExcludedCopies {
  /** By the file key of an excluded map the file keys of the library maps like it */
  private readonly alike = new Map<string, string[]>();
  /** The library files every one of those maps was held against */
  private readonly compared = new Set<string>();
  private running: Promise<unknown> = Promise.resolve();

  constructor(private readonly store: NearCopyStore, private readonly decided: () => (excluded: string, copy: string) => boolean,
    private readonly now: () => Promise<{ entries: readonly MapIndexEntry[]; excluded: Excluded; removed: readonly RemovedMap[] }>) {}

  /** The library maps like this excluded one, as far as the last search knows */
  public like(excluded: string): readonly string[] {
    return this.alike.get(excluded) ?? [];
  }

  /** Whether the owner wants the copy to stay in the training. Asked once for many maps. */
  public kept(): (excluded: string, copy: string) => boolean {
    return this.decided();
  }

  /** Looks for copies as similar as SAME_MAP. Only what is new since the last search is compared, so it is quick except for the first one. */
  public search(): Promise<void> {
    const next = this.running.then(async () => {
      const { entries, excluded, removed } = await this.now();
      await this.compare(entries, excluded, removed);
    });
    this.running = next.catch(() => undefined);
    return next;
  }

  private async compare(entries: readonly MapIndexEntry[], excluded: Excluded, removed: readonly RemovedMap[]): Promise<void> {
    const library = entries.map((e): NearCopyCandidate => ({ id: auditKey(e), name: e.baseName, file: e.fullPath, size: e.fileSize, mtimeMs: e.mtimeMs }));
    const all = new Map(entries.flatMap((e, i): Array<[string, NearCopyCandidate]> => excluded(e) ? [[library[i].id, library[i]]] : []));
    for (const { path: file, file: key } of removed) {
      if (all.has(key) || !excluded(fileOfKey(key))) continue;
      const stat = fs.statSync(file, { throwIfNoEntry: false });
      if (stat) all.set(key, { id: key, name: path.basename(file), file, size: stat.size, mtimeMs: stat.mtimeMs });
    }
    const come = library.filter(({ id }) => !this.compared.has(id)), before = [...all.values()].filter(({ id }) => this.alike.has(id)), fresh = [...all.values()].filter(({ id }) => !this.alike.has(id));
    const found = new Map(fresh.map(({ id }): [string, string[]] => [id, []]));
    const add = (id: string, copies: string[]) => found.set(id, [...new Set([...found.get(id) ?? this.like(id), ...copies])]);
    if (fresh.length > FEW) for (const [id, copies] of await copiesInLibrary(this.store, fresh, library, SAME_MAP)) add(id, copies.map((copy) => copy.id));
    else for (const map of fresh) add(map.id, (await copiesOfMap(this.store, map, library, SAME_MAP)).map(({ copy }) => copy.id));
    if (come.length && before.length) for (const [id, copies] of await copiesInLibrary(this.store, before, come, SAME_MAP)) add(id, copies.map((copy) => copy.id));
    for (const [id, copies] of found) this.alike.set(id, copies);
    for (const { id } of come) this.compared.add(id);
  }
}
