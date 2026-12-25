import { Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import type { ComputerResponse, IndexMetaResponse, OwnWorkNotice, ProgramState, TroublesResponse, WrongNow } from '../shared/apiTypes';
import { APP_VERSION } from '../shared/version';
import { recentTroubles } from './logger';
import type { PythonCheck } from './pythonCheck';

/** With less free space than this a drawing, a pack or a copy of the ratings may already fail. */
const LITTLE_SPACE = 2e9;

/** Drives with hardly any room left, each named once by the first of the folders on it */
export function fullDisks(folders: string[], stat = fs.statfsSync): WrongNow[] {
  const seen = new Set<number>();
  return folders.flatMap((folder) => {
    try {
      const { bavail, bsize } = stat(folder), { dev } = fs.statSync(folder);
      if (bavail * bsize >= LITTLE_SPACE || seen.has(dev)) return [];
      seen.add(dev);
      return [{ kind: 'disk' as const, path: folder, freeBytes: bavail * bsize }];
    } catch { return []; }
  });
}

/** What the page with the troubles, the dot at Settings and the notice about a new version ask for. */
export function systemRouter({ dataDir, clientDir, packageFile, canRestart, meta, failures, copies, python }: {
  dataDir: string;
  clientDir: string;
  packageFile: string;
  canRestart: () => boolean;
  meta: () => IndexMetaResponse;
  /** Trainings that ended without a result */
  failures: () => Array<Omit<Extract<WrongNow, { kind: 'training' }>, 'kind'>>;
  copies: () => OwnWorkNotice & { needsSecond: boolean };
  python: PythonCheck;
}) {
  const router = Router();
  const page = path.join(clientDir, 'index.html');
  /** Nothing while the interface is being built */
  const builtAt = () => fs.statSync(page, { throwIfNoEntry: false })?.mtimeMs;
  const versionOnDisk = () => {
    try { return String(JSON.parse(fs.readFileSync(packageFile, 'utf8')).version); } catch { return APP_VERSION; }
  };
  const started = `${process.pid}-${Date.now()}`, builtBefore = builtAt() ?? 0;

  function wrongNow(): WrongNow[] {
    const { soldatPath, validSoldatDir, incompatibleMapsCount, scanStatus } = meta();
    const { copy, broken, needsSecond } = copies(), scanned = !scanStatus.scanning;
    return [
      ...(scanned && !validSoldatDir ? [{ kind: 'game' as const, path: soldatPath }] : []),
      ...scanStatus.unavailableSources.map(({ label, path }) => ({ kind: 'source' as const, label, path })),
      ...(scanned && incompatibleMapsCount ? [{ kind: 'maps' as const, count: incompatibleMapsCount }] : []),
      ...fullDisks([dataDir, soldatPath]),
      ...broken.map((one) => ({ kind: 'file' as const, ...one })),
      ...(copy ? [{ kind: 'copy' as const, place: copy.place, reason: copy.message }] : needsSecond ? [{ kind: 'no-second-copy' as const }] : []),
      ...failures().map((one) => ({ kind: 'training' as const, ...one })),
    ];
  }

  router.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  router.get('/state', (_req, res) => {
    const version = versionOnDisk(), built = builtAt() ?? builtBefore;
    res.json({ started, built, version, newer: version !== APP_VERSION || built !== builtBefore, canRestart: canRestart(), wrong: wrongNow().filter(({ kind }) => kind !== 'no-second-copy').length } satisfies ProgramState);
  });
  router.get('/troubles', (_req, res) => { res.json({ now: wrongNow(), log: recentTroubles.toReversed() } satisfies TroublesResponse); });
  router.get('/computer', async (req, res) => {
    const { soldatPath, validSoldatDir } = meta();
    res.json({ game: { path: soldatPath, found: validSoldatDir }, python: await python.check(req.query.again === '1') } satisfies ComputerResponse);
  });
  return router;
}
