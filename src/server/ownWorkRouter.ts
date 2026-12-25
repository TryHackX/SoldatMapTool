import { Router, type RequestHandler } from 'express';
import type { IndexMetaResponse, OwnWorkNotice } from '../shared/apiTypes';
import { brokenStores } from './jsonStoreFile';
import type { OwnWork } from './ownWork';
import { WorkshopError } from './safeFileWriter';

/** The copies of the owner's work: what there is, the second folder, and putting one back. */
export function ownWorkRouter(work: OwnWork, app: {
  useFolder: (folder: string) => void;
  /** Reads again what the program keeps in memory */
  restored: () => Promise<IndexMetaResponse>;
}) {
  const router = Router();
  const answer = (handler: (body: { folder?: unknown; id?: unknown }) => unknown): RequestHandler => async (req, res) => {
    try { res.json(await handler(req.body ?? {})); }
    catch (error) {
      if (!(error instanceof WorkshopError)) console.error('[Soldat Map Studio] Copies of the own work:', error);
      res.status(error instanceof WorkshopError ? error.status : 500).json({ error: error instanceof Error ? error.message : String(error) });
    }
  };
  router.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  router.get('/', answer(() => work.status()));
  router.get('/notice', answer((): OwnWorkNotice => ({ copy: work.notice(), broken: brokenStores })));
  router.post('/folder', answer(async ({ folder }) => {
    await work.useFolder(typeof folder === 'string' ? folder.trim() : '', app.useFolder);
    return work.status();
  }));
  router.post('/restore', answer(async ({ id }) => {
    const result = work.restore(String(id));
    console.log(`[Soldat Map Studio] The copy ${id} of the own work was put back: ${result.after.records} ratings and categories, before ${result.before?.records ?? 'unreadable'}.`);
    brokenStores.length = 0;
    return { ...result, meta: await app.restored() };
  }));
  return router;
}
