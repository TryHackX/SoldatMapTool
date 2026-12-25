import type { MapCompactEntry, MapQueryRequest, MapQueryResponse } from '@shared/apiTypes';
import { queryMapsPage, reasonOf } from './mapCache';

export const PAGE_SIZE = 400;

/** Where the list has to scroll to. Every new object is a new wish. */
export interface ListJump { to: 'top' | 'active' }

interface Listener {
  /** Something the list shows has changed */
  changed: () => void;
  /** The library on the server is no longer the one these rows are from */
  outdated: () => void;
  /** Rows that arrived */
  rows: (items: MapCompactEntry[]) => void;
  /** No map is open, so the first one of the list is */
  open: (id: string) => void;
}

/** The same filters and order. A tick more or less in the view of the selected maps makes no new list of it. */
const sameList = (a: MapQueryRequest, b: MapQueryRequest): boolean =>
  JSON.stringify({ ...a, packMapIds: undefined }) === JSON.stringify({ ...b, packMapIds: undefined });

/**
 * The map list, which arrives in pages as it is scrolled. The rows of before stay until the new ones are complete, so
 * that nothing on the screen turns grey after a deletion or a scan.
 */
export class MapPages {
  total = 0;
  error: string | null = null;
  /** The place of the open map, -1 when the list does not hold it or it is not known yet */
  activeIndex = -1;
  jump: ListJump = { to: 'active' };
  /** The open map, kept up to date from outside */
  activeId: string | null = null;

  private rows = new Map<number, MapCompactEntry>();
  private loaded = new Set<number>();
  private loading = new Set<number>();
  private failed = new Set<number>();
  /** The list the rows are from */
  private shown?: MapQueryRequest;
  private query: MapQueryRequest = {};
  /** The state of the library on the server the rows are from: rows of another one stand in other places */
  private index?: string;
  /** The state of the ratings these rows follow, when they do. A map he rates stays in its place, also when the filter shows only maps without stars. */
  snapshot?: number;
  private range: [number, number] = [0, 0];
  /** Answers to questions of an earlier list are dropped */
  private generation = 0;
  private reading?: AbortController;

  constructor(private readonly on: Listener, private readonly load: typeof queryMapsPage = queryMapsPage) {}

  readonly at = (index: number): MapCompactEntry | undefined => this.rows.get(index);

  /**
   * Reads the list from its first page. Another filter or order starts at the top; the same list keeps its place, or goes
   * to the open map with `showActive`, as the first list does.
   */
  async read(query: MapQueryRequest, showActive = false): Promise<void> {
    const generation = ++this.generation, change = !!this.shown && !sameList(this.shown, query), same = !!this.shown && !change;
    this.reading?.abort();
    const reading = this.reading = new AbortController(), located = this.activeId;
    this.query = query;
    const pages = [...new Set([0, ...(same ? this.pagesOf(...this.range) : [])])];
    this.loading = new Set(pages);
    const answers = await Promise.all(pages.map((page) => this.load(
      { ...query, offset: page * PAGE_SIZE, limit: PAGE_SIZE, ...(page === 0 && located ? { locateId: located } : {}) }, reading.signal,
    ).catch((error: unknown) => ({ error }))));
    if (generation !== this.generation) return;
    this.loading.clear();

    const start = answers[0];
    if ('error' in start) {
      if (!same) this.forget();
      this.error = reasonOf(start.error);
      this.on.changed();
      return;
    }
    if (answers.some((answer) => !('error' in answer) && (answer.index !== start.index || answer.snapshot !== start.snapshot))) {
      this.generation++;
      this.on.outdated();
      return;
    }
    const empty = !this.total;
    this.forget();
    this.shown = query;
    this.index = start.index;
    this.snapshot = start.snapshot;
    this.total = start.totalFiltered;
    pages.forEach((page, i) => this.keep(page, answers[i]));
    // Another map may have been opened while the list was on its way
    this.activeIndex = this.activeId === located && located ? start.locatedIndex ?? -1 : this.placeOf(this.activeId);
    if (change) this.jump = { to: 'top' };
    // At the start the library may still be empty
    else if (showActive || empty) this.jump = { to: 'active' };
    const top = this.rows.get(0);
    if (!this.activeId && top) {
      this.select(top.id, 0);
      this.on.open(top.id);
    } else this.on.changed();
    // The rows on the screen may have moved on meanwhile
    if (same) this.ensure(...this.range);
  }

  /** Loads the pages of these rows that are not there yet */
  readonly ensure = (from: number, to: number): void => {
    this.range = [from, to];
    // A new list begins with its first page and brings this range itself
    if (this.loading.has(0)) return;
    const generation = this.generation;
    for (const page of this.pagesOf(from, to)) {
      if (this.loaded.has(page) || this.loading.has(page)) continue;
      this.loading.add(page);
      void this.load({ ...this.query, snapshot: this.snapshot, offset: page * PAGE_SIZE, limit: PAGE_SIZE }).catch((error: unknown) => ({ error })).then((answer) => {
        if (generation !== this.generation) return;
        this.loading.delete(page);
        if (!('error' in answer) && !this.fits(answer)) return;
        this.keep(page, answer);
        this.on.changed();
      });
    }
  };

  /** The ids of a range, also of rows that were never on the screen; nothing when the library has changed meanwhile */
  async ids(from: number, to: number): Promise<string[] | undefined> {
    const near: string[] = [];
    for (let i = from; i <= to; i++) {
      const row = this.rows.get(i);
      if (!row) break;
      near.push(row.id);
    }
    if (near.length === to - from + 1) return near;
    const ids: string[] = [];
    // The server gives at most 2000 rows at once
    for (let offset = from; offset <= to; offset += 2000) {
      const limit = Math.min(2000, to - offset + 1);
      const answer = await this.load({ ...this.query, snapshot: this.snapshot, offset, limit }), { items } = answer;
      if (!this.fits(answer)) return undefined;
      ids.push(...items.map((item) => item.id));
      if (items.length < limit) break;
    }
    return ids;
  }

  /** A map was opened from its row */
  select(id: string, index: number): void {
    this.activeId = id;
    this.activeIndex = index;
    this.on.changed();
  }

  /** A map was opened from elsewhere: the list goes to it. False when its place is not known and the list has to be read. */
  show(id: string): boolean {
    this.select(id, this.placeOf(id));
    if (this.activeIndex < 0) return false;
    this.jump = { to: 'active' };
    return true;
  }

  /** Changes one map in place, as its favourite mark or its stars */
  patch(id: string, change: (entry: MapCompactEntry) => MapCompactEntry): void {
    for (const [index, entry] of this.rows) if (entry.id === id) this.rows.set(index, change(entry));
    this.on.changed();
  }

  stop(): void {
    this.generation++;
    this.reading?.abort();
    this.loading.clear();
  }

  placeOf(id: string | null): number {
    for (const [index, entry] of this.rows) if (entry.id === id) return index;
    return -1;
  }

  private pagesOf(from: number, to: number): number[] {
    const first = Math.max(0, Math.floor(from / PAGE_SIZE)), last = Math.max(0, Math.floor(to / PAGE_SIZE));
    return Array.from({ length: last - first + 1 }, (_, i) => first + i);
  }

  private keep(page: number, answer: Awaited<ReturnType<typeof queryMapsPage>> | { error: unknown }): void {
    if ('error' in answer) {
      this.failed.add(page);
      this.error = reasonOf(answer.error);
      return;
    }
    this.loaded.add(page);
    if (this.failed.delete(page) && !this.failed.size) this.error = null;
    answer.items.forEach((item, i) => {
      this.rows.set(page * PAGE_SIZE + i, item);
      if (item.id === this.activeId) this.activeIndex = page * PAGE_SIZE + i;
    });
    this.on.rows(answer.items);
  }

  private fits({ index, snapshot }: MapQueryResponse): boolean {
    if (index === this.index && snapshot === this.snapshot) return true;
    this.generation++;
    this.on.outdated();
    return false;
  }

  private forget(): void {
    this.rows.clear();
    this.loaded.clear();
    this.failed.clear();
    this.total = 0;
    this.error = null;
  }
}
