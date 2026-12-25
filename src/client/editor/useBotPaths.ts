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
    const { polygons, spawnpoints, startJetGame, waypoints } = map, failed = () => { stop(); notify('error', t('this_could_not_be_calculated')); };
    try {
      job.current = startJob<PmsWaypoint[]>(new Worker(new URL('./botPaths.worker.ts', import.meta.url), { type: 'module' }), { polygons, spawnpoints, startJetGame }, (laid) => {
        const now = docRef.current?.getSnapshot().map;
        stop();
        if (!now) return;
        if (now.polygons !== polygons || now.spawnpoints !== spawnpoints || now.startJetGame !== startJetGame || now.waypoints !== waypoints) {
          notify('info', t('you_changed_the_map_meanwhile_so_no'));
        } else if (!laid.length) notify('info', t('no_paths_were_laid_they_need_the_flags'));
        else if (latest.current.openLayers(['waypoints']) && latest.current.commitMutation('lay_paths_for_bots', { ...now, waypoints: laid }, emptySelection(), undefined, { alone: true })) {
          notify('success', tp(laid.length, 'paths_for_bots_laid_with_points_they'));
        }
      }, failed);
    } catch { failed(); }
  }, [stop]);
  return useMemo(() => ({ laying, asking, lay, stop }), [laying, asking, lay, stop]);
}
export type BotPathsJob = ReturnType<typeof useBotPaths>;
