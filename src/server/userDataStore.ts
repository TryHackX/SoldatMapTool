import { randomUUID } from 'node:crypto';
import fs from 'fs';
import path from 'path';
import { MapUserData, MapUserDataPatch } from '../shared/apiTypes';
import { cleanView, viewName, type SavedView } from '../shared/savedViews';
import { t } from './i18n';
import { readJsonStoreFile } from './jsonStoreFile';
import { writeFileAtomic, WorkshopError } from './safeFileWriter';

const MAX_TAGS_PER_MAP = 20;
const MAX_TAG_LENGTH = 32;
const MAX_VIEWS = 100;

/**
 * Favourites and user tags per map id and the saved views of the library, kept in `data/user-data.json` (survives browser data clearing and
 * index rebuilds). Every change is written atomically right away: the file is small and changes are rare.
 */
export class UserDataStore {
  private entries = new Map<string, MapUserData>();
  /** Filters, order and search text of the library under names of the owner */
  public views: readonly SavedView[] = [];

  constructor(private readonly filePath: string) {
    this.load();
  }

  /** Reads the file, at the start and after another one was put in its place */
  public load(): void {
    this.entries = new Map();
    const raw = readJsonStoreFile(this.filePath) as { maps?: Record<string, unknown>; views?: unknown } | null;
    const maps = raw && typeof raw.maps === 'object' && raw.maps ? raw.maps : {};
    for (const [mapId, value] of Object.entries(maps)) {
      const clean = normalizeUserData(value as MapUserDataPatch);
      if (clean) this.entries.set(mapId, clean);
    }
    this.views = (Array.isArray(raw?.views) ? raw.views : []).flatMap((view) => cleanView(view, view?.id) ?? []);
  }

  /** Keeps the view; one of the same name is replaced */
  public saveView(value: Record<string, unknown>): void {
    const same = this.views.find((view) => sameName(view.name, value.name)), view = cleanView(value, same?.id ?? randomUUID());
    if (!view) throw new WorkshopError(t('Give the view a name.'), 400);
    if (!same && this.views.length >= MAX_VIEWS) throw new WorkshopError(t('There are {n} saved views already. Remove one first.', { n: MAX_VIEWS }), 400);
    this.keepViews(same ? this.views.map((one) => (one === same ? view : one)) : [...this.views, view]);
  }

  public renameView(id: string, next: unknown): void {
    const name = viewName(next);
    if (!name) throw new WorkshopError(t('Give the view a name.'), 400);
    if (this.views.some((view) => view.id !== id && sameName(view.name, name))) throw new WorkshopError(t('Another view has this name.'), 409);
    this.keepViews(this.views.map((view) => (view.id === id ? { ...view, name } : view)));
  }

  public removeView(id: string): void {
    this.keepViews(this.views.filter((view) => view.id !== id));
  }

  private keepViews(views: readonly SavedView[]): void {
    this.save(this.entries, views);
    this.views = views;
  }

  public get(mapId: string): MapUserData | undefined {
    return this.entries.get(mapId);
  }

  public update(mapId: string, patch: MapUserDataPatch): MapUserData {
    const current = this.entries.get(mapId) ?? {};
    let tags = patch.tags !== undefined ? normalizeTags(patch.tags) : current.tags ?? [];
    if (patch.removeTags?.length) {
      const remove = new Set(normalizeTags(patch.removeTags).map((t) => t.toLowerCase()));
      tags = tags.filter((t) => !remove.has(t.toLowerCase()));
    }
    if (patch.addTags?.length) tags = [...tags, ...normalizeTags(patch.addTags)];
    const next = normalizeUserData({
      favorite: patch.favorite !== undefined ? patch.favorite : current.favorite,
      tags,
    });
    const updated = new Map(this.entries);
    if (next) updated.set(mapId, next);
    else updated.delete(mapId);
    this.save(updated);
    this.entries = updated;
    return next ?? {};
  }

  /** A map file that takes another name gets a new id: its favourite mark and tags move with it. Those another map left
   * under that name wait under `aside`. Returns what takes it back. */
  public move(fromId: string, toId: string, aside: string): () => void {
    const data = this.entries.get(fromId), there = this.entries.get(toId);
    if (fromId === toId || (!data && !there)) return () => undefined;
    const before = this.entries, updated = new Map(before);
    updated.delete(fromId);
    updated.delete(toId);
    if (there) updated.set(aside, there);
    if (data) updated.set(toId, data);
    this.save(updated);
    this.entries = updated;
    return () => {
      this.save(before);
      this.entries = before;
    };
  }

  public entriesList(): Array<[string, MapUserData]> {
    return Array.from(this.entries.entries());
  }

  private save(entries: Map<string, MapUserData>, views = this.views): void {
    const maps = Object.fromEntries(entries);
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    writeFileAtomic(this.filePath, Buffer.from(JSON.stringify({ version: 1, maps, ...(views.length && { views }) }, null, 1)));
  }
}

const sameName = (a: string, b: unknown): boolean => a.toLowerCase() === viewName(b).toLowerCase();

/** Trims tags, collapses spaces, drops duplicates (case-insensitive) and empty entries */
export function normalizeTags(tags: unknown): string[] {
  if (!Array.isArray(tags)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of tags) {
    if (typeof t !== 'string') continue;
    const clean = t.replace(/["\s]+/g, ' ').trim().slice(0, MAX_TAG_LENGTH);
    const key = clean.toLowerCase();
    if (!clean || seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= MAX_TAGS_PER_MAP) break;
  }
  return out;
}

function normalizeUserData(value: MapUserDataPatch | null | undefined): MapUserData | null {
  if (!value || typeof value !== 'object') return null;
  const favorite = value.favorite === true;
  const tags = normalizeTags(value.tags);
  if (!favorite && tags.length === 0) return null;
  const out: MapUserData = {};
  if (favorite) out.favorite = true;
  if (tags.length > 0) out.tags = tags;
  return out;
}
