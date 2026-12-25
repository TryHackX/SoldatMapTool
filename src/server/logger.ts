import fs from 'fs';
import path from 'path';
import { format } from 'util';
import type { Trouble } from '../shared/apiTypes';
import { plainReason } from './apiErrors';

const KEEP_LOG_DAYS = 14;
const MOST_TROUBLES = 100, LONGEST_DETAIL = 4000;

/** The last warnings and errors since the start, oldest first, for the page with the troubles (Settings) */
export const recentTroubles: Trouble[] = [];

/** One that comes again and again keeps one place, so that it does not push the others out. */
export function rememberTrouble(level: Trouble['level'], args: unknown[]): void {
  const detail = format(...args).slice(0, LONGEST_DETAIL), at = Date.now();
  const known = recentTroubles.findIndex((one) => one.detail === detail);
  if (known >= 0) {
    const [again] = recentTroubles.splice(known, 1);
    recentTroubles.push({ ...again, at, times: again.times + 1 });
    return;
  }
  const failure = args.findLast((arg) => arg instanceof Error);
  recentTroubles.push({ at, level, times: 1, detail, reason: failure && plainReason(failure) });
  if (recentTroubles.length > MOST_TROUBLES) recentTroubles.shift();
}

/**
 * Mirrors console output into `data/logs/server-YYYY-MM-DD.log` (one file per day, last 14 days kept), so a
 * problem on the user's machine can be diagnosed after the console window was closed. Warnings and errors are also kept
 * in memory (recentTroubles).
 * Console behaviour itself is unchanged; a failing log write never breaks the server.
 */
export function installFileLogger(logDir: string): void {
  try {
    fs.mkdirSync(logDir, { recursive: true });
    pruneOldLogs(logDir);
  } catch {
    // A folder that cannot be written: each line below fails quietly
  }

  // Synchronous appends: the server logs little, and a line written right before a crash or process.exit()
  // must already be on disk (a buffered stream would lose exactly the message needed for diagnosis)
  let currentDay = '';
  let fd: number | null = null;

  const write = (level: string, args: unknown[]) => {
    const now = new Date();
    const day = localDay(now);
    try {
      if (day !== currentDay || fd === null) {
        if (fd !== null) fs.closeSync(fd);
        fd = null;
        currentDay = day;
        fd = fs.openSync(path.join(logDir, `server-${day}.log`), 'a');
      }
      const time = now.toTimeString().slice(0, 8);
      fs.writeSync(fd, `${time} ${level} ${format(...args)}\n`);
    } catch {
      // Logging must never take the server down (disk full, file locked...)
    }
  };

  const wrap = (level: string, original: (...args: unknown[]) => void) =>
    (...args: unknown[]) => {
      original(...args);
      write(level, args);
      if (level !== 'INFO ') rememberTrouble(level === 'WARN ' ? 'warning' : 'error', args);
    };

  console.log = wrap('INFO ', console.log.bind(console));
  console.info = wrap('INFO ', console.info.bind(console));
  console.warn = wrap('WARN ', console.warn.bind(console));
  console.error = wrap('ERROR', console.error.bind(console));

  // Observes fatal errors without changing Node's default crash behaviour
  process.on('uncaughtExceptionMonitor', (err, origin) => {
    write('FATAL', [`${origin}:`, err instanceof Error ? err.stack ?? err.message : err]);
  });
}

function localDay(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function pruneOldLogs(logDir: string): void {
  const cutoff = Date.now() - KEEP_LOG_DAYS * 24 * 3600 * 1000;
  for (const name of fs.readdirSync(logDir)) {
    if (!/^server-\d{4}-\d{2}-\d{2}\.log$/.test(name)) continue;
    const full = path.join(logDir, name);
    try {
      if (fs.statSync(full).mtimeMs < cutoff) fs.rmSync(full, { force: true });
    } catch {
      // Ignore a log file locked by another instance
    }
  }
}
