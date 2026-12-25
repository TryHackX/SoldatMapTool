import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { oneOfEachPair } from '@shared/bothHalves';
import { isClosedByGroup } from '@shared/objectGroups';
import type { PmsMapData, PmsPolygon } from '@shared/pmsParser';
import type { Point } from '@shared/polygonGeometry';
import type { FloorsToSmooth, SmoothedFloors } from '@shared/stuckPlaces';
import { t, tp } from '../i18n';
import { emptySelection } from './EditorDocument';
import type { EditorCore } from './useEditorCore';
import { startJob } from './workerJob';

/** The search starts when the map has not changed for this many milliseconds. */
const DELAY = 600;
const NONE: Point[] = [];
/** Ground in a locked or hidden group stays as it is, so the places on it are not offered. Undefined when there is none. */
const openGround = (map: PmsMapData) => {
  const open = map.polygons.flatMap((p, i) => (isClosedByGroup(map, p) ? [] : [i]));
  return open.length < map.polygons.length ? open : undefined;
};
const work = (request: FloorsToSmooth, answered: (floors: SmoothedFloors) => void, failed: () => void) =>
  startJob<SmoothedFloors>(new Worker(new URL('./smoothFloors.worker.ts', import.meta.url), { type: 'module' }), request, (floors, worker) => {
    worker.terminate();
    answered(floors);
  }, failed);

/** The places where the ground holds a soldier and laying it anew helps, looked for in a worker while the checks are open
 * (`asked`), and "Smooth the floors", which does it in one step of the undo history. */
export function useSmoothFloors(core: Pick<EditorCore, 'docRef' | 'openLayers' | 'commitMutation' | 'notify'>, map: PmsMapData | null, asked: boolean, solidTexture: boolean) {
  const latest = useRef({ ...core, solidTexture });
  latest.current = { ...core, solidTexture };
  const [found, setFound] = useState<{ polygons: readonly PmsPolygon[]; closed: string; places: Point[] } | null>(null);
  const [smoothing, setSmoothing] = useState(false);
  const job = useRef<Worker | null>(null);
  const polygons = map?.polygons, closed = map?.editorGroups?.filter(({ locked, hidden }) => locked || hidden).map(({ id }) => id).join() ?? '';
  const known = !!polygons && found?.polygons === polygons && found.closed === closed;
  const shown = useRef(map);
  shown.current = map;
  useEffect(() => {
    if (!asked || !polygons || known) return;
    let worker: Worker | undefined;
    const timer = setTimeout(() => {
      // Without an answer there are no hints
      try { worker = work({ polygons, selected: openGround(shown.current!) }, ({ places }) => setFound({ polygons, closed, places }), () => {}); } catch { /* No worker, no hints */ }
    }, DELAY);
    return () => { clearTimeout(timer); worker?.terminate(); };
  }, [asked, polygons, closed, known]);

  const stop = useCallback(() => {
    job.current?.terminate();
    job.current = null;
    setSmoothing(false);
  }, []);
  /** Of the selected polygons, or of the whole map when none are selected. While both halves are edited, one half is smoothed and
   * the other one gets the same. */
  const smooth = useCallback(() => {
    const { docRef, openLayers, notify } = latest.current, snapshot = docRef.current?.getSnapshot();
    if (!snapshot || !openLayers(['polygons'])) return;
    stop();
    setSmoothing(true);
    const { map: { polygons }, mirror } = snapshot, { selection } = snapshot, wanted = selection.polygons.length ? selection.polygons : openGround(snapshot.map);
    const chosen = mirror ? oneOfEachPair(snapshot.map, mirror, wanted ?? polygons.map((_, i) => i)) : wanted, failed = () => { stop(); notify('error', t('this_could_not_be_calculated')); };
    try {
      job.current = work({ polygons, seeThrough: !latest.current.solidTexture, selected: chosen }, (floors) => {
        const current = docRef.current?.getSnapshot(), now = current?.map;
        stop();
        if (!now) return;
        if (now.polygons !== polygons || current?.mirror !== mirror) notify('info', t('you_changed_the_map_meanwhile_so'));
        else if (!floors.places.length) {
          notify('info', floors.before ? t('nothing_was_changed_where_a_soldier_gets') : t('nothing_to_smooth_a_soldier_does_not_get'));
        } else if (latest.current.openLayers(['polygons']) &&
          latest.current.commitMutation('smooth_the_floors', { ...now, polygons: floors.polygons.map((p) => typeof p === 'number' ? polygons[p] : p) }, emptySelection())) {
          notify('success', tp(floors.before, 'a_soldier_got_stuck_at_places_now', { after: floors.after }));
        }
      }, failed);
    } catch { failed(); }
  }, [stop]);
  const places = known ? found!.places : NONE;
  return useMemo(() => ({ places, smoothing, smooth, stop }), [places, smoothing, smooth, stop]);
}
