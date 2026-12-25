import fs from 'node:fs';
import path from 'node:path';

/** So long nothing may happen in a folder before its new files are read, and so long they wait at most while more keep coming */
const QUIET_MS = 1000, AT_MOST_MS = 5000;
/** With more changed files than this at once nobody asks about each of them */
const MANY = 1000;
/** A folder that cannot be watched, or is not there, is looked for again */
const LOOK_AGAIN_MS = 60_000;
/** Between two scans the program rests so many times as long as the last one took */
const REST = 5, REST_AT_LEAST_MS = 2000;

export interface WatchedFolder { dir: string; recursive: boolean }
/** What is new: a map file, or a picture, after which every map has to be looked at */
export type News = 'maps' | 'pictures';

/**
 * Notices files that are added, changed or removed in the folders of the library while the program runs. The events only say
 * where to look: what the library knows already is no news, so files the game or this program writes start no scan twice.
 */
export class FolderWatch {
  private readonly watchers = new Map<string, fs.FSWatcher>();
  /** Folders that are there but cannot be watched: what is new in them shows after "Refresh" */
  private readonly refused = new Set<string>();
  /** The states of files that have led to a scan. The library need not know a file by itself, for example one of two with one name. */
  private readonly seen = new Map<string, string>();
  /** Files something happened to since the last look */
  private readonly touched = new Set<string>();
  /** Everything may have changed */
  private all = false;
  private since = 0;
  private restUntil = 0;
  private timer?: NodeJS.Timeout;
  private again?: NodeJS.Timeout;
  private scanning = false;
  private folders: WatchedFolder[] = [];

  constructor(private readonly options: {
    /** Whether the library does not know this state of a file yet; without `stat` it is gone */
    news: (file: string, stat?: fs.Stats) => News | undefined;
    /** Reads the folders again; the pictures too when one of them has changed */
    scan: (pictures: boolean) => Promise<unknown>;
    /** Something else is moving files of the library now */
    busy: () => boolean;
    watch?: typeof fs.watch;
  }) {}

  /** New files were noticed, and the library does not show them yet */
  public get pending(): boolean {
    return this.scanning || this.all || this.touched.size > 0;
  }

  /** Watches these folders from now on, and none any more without any */
  public follow(folders: readonly WatchedFolder[]): void {
    this.folders = [...folders];
    this.refused.clear();
    const wanted = new Set(folders.map(({ dir, recursive }) => dir + '|' + recursive));
    for (const [key, watcher] of this.watchers) if (!wanted.has(key)) {
      this.watchers.delete(key);
      watcher.close();
    }
    if (!folders.length) {
      this.touched.clear();
      this.all = false;
      this.since = 0;
      clearTimeout(this.timer);
    }
    this.lookAgain(false);
  }

  public close(): void {
    this.follow([]);
  }

  /** Begins to watch what is not watched yet. A folder that has come back is read once as a whole. */
  private lookAgain(news = true): void {
    clearTimeout(this.again);
    for (const folder of this.folders) {
      const key = folder.dir + '|' + folder.recursive;
      if (this.watchers.has(key) || this.refused.has(key) || !fs.existsSync(folder.dir)) continue;
      try {
        const watcher = (this.options.watch ?? fs.watch)(folder.dir, { recursive: folder.recursive, persistent: false }, (_event, name) => {
          if (name) this.touch(path.join(folder.dir, String(name)));
          else this.everything();
        });
        this.watchers.set(key, watcher);
        // The folder was removed, or the drive with it. One that is still there has more files than the system can watch.
        watcher.on('error', () => {
          if (this.watchers.get(key) !== watcher) return;
          this.watchers.delete(key);
          watcher.close();
          if (fs.existsSync(folder.dir)) this.refused.add(key);
          this.everything();
        });
        if (news) this.everything();
      } catch {
        this.refused.add(key);
      }
    }
    if (this.folders.length) {
      this.again = setTimeout(() => this.lookAgain(), LOOK_AGAIN_MS);
      this.again.unref();
    }
  }

  private touch(file: string): void {
    if (this.touched.size >= MANY) this.everything();
    else if (!this.all) {
      this.touched.add(file);
      this.plan();
    }
  }

  private everything(): void {
    this.all = true;
    this.touched.clear();
    this.plan();
  }

  private plan(): void {
    const now = Date.now();
    this.since ||= now;
    this.wait(Math.max(Math.min(now + QUIET_MS, this.since + AT_MOST_MS), this.restUntil) - now);
  }

  private wait(ms: number): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.look(), Math.max(0, ms));
    this.timer.unref();
  }

  private newsOf(file: string): News | undefined {
    let stat: fs.Stats | undefined;
    // Windows refuses to say anything of a file that is being deleted
    try { stat = fs.statSync(file, { throwIfNoEntry: false }); } catch { /* It counts as gone */ }
    const state = stat ? [stat.size, stat.mtimeMs, stat.ctimeMs].join() : 'gone';
    if (this.seen.get(file) === state) return undefined;
    const news = this.options.news(file, stat);
    if (news) {
      if (this.seen.size >= 10 * MANY) this.seen.clear();
      this.seen.set(file, state);
    } else this.seen.delete(file);
    return news;
  }

  private async look(): Promise<void> {
    if (this.scanning || this.options.busy()) {
      this.wait(QUIET_MS);
      return;
    }
    const news = this.all ? ['pictures' as const] : [...this.touched].flatMap((file) => this.newsOf(file) ?? []);
    this.touched.clear();
    this.all = false;
    this.since = 0;
    if (!news.length) return;
    this.scanning = true;
    const begun = Date.now();
    try {
      await this.options.scan(news.includes('pictures'));
    } catch (err) {
      console.error('[Soldat Map Studio] New files could not be read:', err);
    } finally {
      this.scanning = false;
      this.restUntil = Date.now() + Math.max(REST_AT_LEAST_MS, REST * (Date.now() - begun));
      if (this.touched.size || this.all) this.plan();
    }
  }
}
