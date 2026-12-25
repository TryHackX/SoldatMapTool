import { useCallback, useEffect, useMemo, useState } from 'react';
import { overlayCorners, type MapOverlay } from '@shared/mapOverlay';
import type { PmsSpawnpoint } from '@shared/pmsParser';
import type { Backdrop } from '../renderer/backdrop';
import { t } from '../i18n';
import { reasonOf } from '../utils/mapCache';
import { resized } from '../utils/pictureFile';
import { overlayOfPicture } from './drawingOverlay';
import { emptySelection, gestureId, withUpdatedBounds } from './EditorDocument';
import { inkCatch, outlineCatch, type Ink } from './overlayCatch';
import { dragOverlay, grabOverlay, type OverlayDrag } from './overlayHandles';
import type { PicturePlace } from './placedPicture';
import type { EditorCore } from './useEditorCore';

/** So large a picture of his own is at first, in pixels on the screen */
const FIRST_PX = 900;
/** The lines of a drawing are looked for in at most so many pixels a side */
const INK_SIZE = 2048;

/** The pixels of the picture, as soon as the browser has read them */
function usePicture(address: string | undefined): HTMLImageElement | undefined {
  const [read, setRead] = useState<HTMLImageElement>();
  useEffect(() => {
    if (!address) { setRead(undefined); return; }
    const image = new Image();
    image.onload = () => setRead(image);
    image.src = address;
    return () => { image.onload = null; };
  }, [address]);
  return address && read?.src === address ? read : undefined;
}

function inkOf(picture: HTMLImageElement): Ink {
  const { naturalWidth, naturalHeight } = picture, scale = Math.min(1, INK_SIZE / Math.max(naturalWidth, naturalHeight));
  const width = Math.max(1, Math.round(naturalWidth * scale)), height = Math.max(1, Math.round(naturalHeight * scale));
  const { data } = resized(picture, naturalWidth, naturalHeight, width, height)!.getImageData(0, 0, width, height), alpha = new Uint8Array(width * height);
  for (let i = 0; i < alpha.length; i++) alpha[i] = data[i * 4 + 3];
  return { alpha, width, height };
}

/** The picture he draws after: it belongs to the open map, and every change of it is a step that can be undone. */
export function useMapOverlay({ docRef, snapshot, commitMutation, openLayers, notify }: EditorCore, { selecting, zoom, getViewCenter }: {
  /** The tool whose clicks may take hold of it */
  selecting: boolean;
  zoom: number;
  getViewCenter: () => { x: number; y: number } | null;
}) {
  const overlay = snapshot?.map.editorOverlay, draftId = snapshot?.draftId;
  const [shown, setShown] = useState(true);
  useEffect(() => setShown(true), [draftId]);
  const picture = usePicture(overlay?.picture);
  const free = !!overlay && shown && !overlay.locked && selecting;

  /** The open map with a change of its overlay; undefined when it has none */
  const changed = (patch: Partial<MapOverlay>) => {
    const map = docRef.current?.getSnapshot().map;
    return map?.editorOverlay && { ...map, editorOverlay: { ...map.editorOverlay, ...patch } };
  };
  const set = (patch: Partial<MapOverlay>, transactionId?: string) => {
    const next = changed(patch);
    if (next) commitMutation('change_the_overlay', next, undefined, transactionId, { alone: true });
  };

  /** Lays a picture over the open map, in the place of one that lies there. The spawn points come with it onto the map. */
  const lay = (next: MapOverlay, spawnpoints: readonly PmsSpawnpoint[] = []): boolean => {
    const map = docRef.current?.getSnapshot().map;
    if (!map || (spawnpoints.length && !openLayers(['spawns', 'flags', 'bonuses']))) return false;
    const first = map.spawnpoints.length, added = spawnpoints.map((spawn, i) => ({ ...spawn, index: first + i }));
    const taken = commitMutation('lay_an_overlay_over_the_map', withUpdatedBounds({ ...map, editorOverlay: next, spawnpoints: [...map.spawnpoints, ...added] }),
      added.length ? { ...emptySelection(), spawns: added.map(({ index }) => index) } : undefined, undefined, { alone: true });
    if (taken) setShown(true);
    return !!taken;
  };

  /** Lays a picture of his own over the map: where it lies already, or in the middle of the view to be put into its place. */
  const layPicture = async (canvas: HTMLCanvasElement, name: string, place?: PicturePlace) => {
    const doc = docRef.current, scale = FIRST_PX / Math.max(0.02, zoom) / Math.max(canvas.width, canvas.height);
    const { x, y, width, height } = place ?? { ...(getViewCenter() ?? { x: 0, y: 0 }), width: canvas.width * scale, height: canvas.height * scale };
    try {
      const next = await overlayOfPicture(canvas, name, { x, y, width, height, angle: 0 });
      if (docRef.current === doc) lay({ ...next, locked: !!place });
    } catch (error) { notify('error', t('the_overlay_could_not_be_made_error', { error: reasonOf(error) })); }
  };

  const press = useCallback((x: number, y: number, at: number): OverlayDrag | undefined =>
    (free ? grabOverlay(overlay, { x, y }, at, gestureId('overlay')) : undefined), [free, overlay]);
  const drag = useCallback((held: OverlayDrag, x: number, y: number, step: boolean) => {
    const next = changed(dragOverlay(held, { x, y }, step));
    if (next) commitMutation('move_the_overlay', next, undefined, held.txId, { alone: true, fromStart: true });
  }, [commitMutation]);

  const byInk = !!overlay?.snap && !overlay.outline, ink = useMemo(() => (byInk && picture ? inkOf(picture) : null), [byInk, picture]);
  const caught = useMemo(() => (!overlay?.snap || !shown ? null : overlay.outline ? outlineCatch(overlay) : ink && inkCatch(overlay, ink)), [overlay, shown, ink]);
  const painted = useMemo(() => (overlay && shown ? { place: overlay, picture: overlay.behind ? undefined : picture, free } : null), [overlay, shown, picture, free]);
  const backdrop = useMemo<Backdrop | null>(() => (overlay?.behind && shown && picture
    ? { image: picture, opacity: overlay.opacity, corners: Float32Array.from(overlayCorners(overlay).flatMap(({ x, y }) => [x, y])) } : null), [overlay, shown, picture]);

  return {
    overlay, shown, setShown, free, lay, layPicture, set, press, drag, caught, painted, backdrop,
    home: () => { if (overlay) set(overlay.home); },
    remove: () => {
      const map = docRef.current?.getSnapshot().map;
      if (map) commitMutation('remove_the_overlay', { ...map, editorOverlay: undefined }, undefined, undefined, { alone: true });
    },
  };
}

