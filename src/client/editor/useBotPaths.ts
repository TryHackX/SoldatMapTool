import { useCallback, useMemo, useRef, useState } from 'react';
import type { PmsWaypoint } from '@shared/pmsParser';
import { t, tp } from '../i18n';
import { emptySelection } from './EditorDocument';
import type { EditorCore } from './useEditorCore';
import { startJob } from './workerJob';

/** "Lay paths for bots": worked out in a worker, then one step of the undo history. Points that are there are only
 * replaced after a question. */
export function useBotPaths(core: Pick<EditorCore, 'docRef' | 'openLayers' | 'commitMutation' | 'notify'>) {
  // The answer comes later, when the locks may be others
  const latest = useRef(core);
  latest.current = core;
  const [laying, setLaying] = useState(false);
  const [asking, setAsking] = useState(false);
  const job = useRef<Worker | null>(null);
  const stop = useCallback(() => {
    job.current?.terminate();
    job.current = null;
    setLaying(false);
    setAsking(false);
  }, []);
  const lay = useCallback((replace = false) => {
    const { docRef, openLayers, notify } = latest.current, map = docRef.current?.getSnapshot().map;
    if (!map || !openLayers(['waypoints'])) return;
    stop();
    if (map.waypoints.length && !replace) { setAsking(true); return; }
    setLaying(true);
    const { polygons, spawnpoints, startJetGame, waypoints } = map, failed = () => { stop(); notify('error', t('This could not be calculated.')); };
    try {
      job.current = startJob<PmsWaypoint[]>(new Worker(new URL('./botPaths.worker.ts', import.meta.url), { type: 'module' }), { polygons, spawnpoints, startJetGame }, (laid) => {
        const now = docRef.current?.getSnapshot().map;
        stop();
        if (!now) return;
        if (now.polygons !== polygons || now.spawnpoints !== spawnpoints || now.startJetGame !== startJetGame || now.waypoints !== waypoints) {
          notify('info', t('You changed the map meanwhile, so no paths were laid. Try again.'));
        } else if (!laid.length) notify('info', t('No paths were laid: they need the flags of both teams or starts that lie apart, and a way between them.'));
        else if (latest.current.openLayers(['waypoints']) && latest.current.commitMutation('Lay paths for bots', { ...now, waypoints: laid }, emptySelection(), undefined, { alone: true })) {
          notify('success', tp(laid.length, 'Paths for bots laid with {n} point. They are a rough start: try the map with bots and improve them.', 'Paths for bots laid with {n} points. They are a rough start: try the map with bots and improve them.'));
        }
      }, failed);
    } catch { failed(); }
  }, [stop]);
  return useMemo(() => ({ laying, asking, lay, stop }), [laying, asking, lay, stop]);
}
export type BotPathsJob = ReturnType<typeof useBotPaths>;
