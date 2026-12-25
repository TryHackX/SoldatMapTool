import { Router, json, type Request, type Response } from 'express';
import { sendError } from './apiErrors';
import type { UserDataStore } from './userDataStore';

/** The saved views of the library. Every answer is the whole list. */
export function savedViewsRouter(store: UserDataStore) {
  const router = Router();
  const route = (work: (body: Record<string, unknown>, id: string) => void) => (req: Request, res: Response) => {
    try {
      work((req.body ?? {}) as Record<string, unknown>, String(req.params.id ?? ''));
      res.set('Cache-Control', 'no-store').json({ views: store.views });
    } catch (err) {
      sendError(res, err);
    }
  };
  router.use(json({ limit: '1mb' }));
  router.get('/', route(() => {}));
  router.post('/', route((body) => store.saveView(body)));
  router.post('/:id', route(({ name }, id) => store.renameView(id, name)));
  router.delete('/:id', route((_body, id) => store.removeView(id)));
  return router;
}
