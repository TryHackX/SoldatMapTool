import { useCallback, useDeferredValue, useMemo, useState } from 'react';
import type { ImageTraceMode } from '@shared/imageTracer';
import type { PmsPolygon } from '@shared/pmsParser';
import {
  cornerOnMap, DEFAULT_TRACE, dragPlace, grabPlace, polygonsOnMap, resizePicture, tracePicture,
  type PictureDrag, type PicturePlace, type PictureSource, type PlacedPicture, type TraceSettings,
} from './placedPicture';
import type { EditorPlacementDefaults } from './types';
import type { StepName } from './EditorDocument';

/** So large the picture is at first, in pixels on the screen at the most, and so many map units for each of its pixels */
const FIRST_PX = 480, FIRST_SCALE = 1.5;

/** The picture that lies over the map and becomes polygons when it is put in. */
export function usePlacedPicture({ placement, texture, zoom, getViewCenter, insert }: {
  placement: EditorPlacementDefaults;
  texture: { w: number; h: number };
  zoom: number;
  getViewCenter: () => { x: number; y: number } | null;
  /** False when the map did not take them; a message says why */
  insert: (polygons: PmsPolygon[], label: StepName) => boolean;
}) {
  const [picture, setPicture] = useState<PlacedPicture | null>(null);
  const [settings, setSettings] = useState<TraceSettings>(DEFAULT_TRACE);
  // A slider goes on moving while the trace of the last step is still calculated
  const wanted = useDeferredValue(settings), source = picture?.source;
  const traced = useMemo(() => (source ? tracePicture(source, wanted) : null), [source, wanted]);

  /** Another picture takes the place of the one that is there. */
  const show = (next: PictureSource, mode: ImageTraceMode) => {
    const scale = Math.min(FIRST_SCALE, FIRST_PX / Math.max(0.02, zoom) / Math.max(next.width, next.height));
    const at = picture ?? getViewCenter() ?? { x: 0, y: 0 };
    setSettings((now) => ({ ...now, mode, ...(picture ? {} : { polyType: placement.polyType, color: placement.polyColor }) }));
    setPicture({ source: next, x: at.x, y: at.y, width: next.width * scale, height: next.height * scale, set: !!picture?.set });
  };
  const drop = useCallback(() => setPicture(null), []);
  const change = useCallback((patch: Partial<TraceSettings>) => setSettings((now) => ({ ...now, ...patch })), []);
  const place = useCallback((patch: Partial<PicturePlace>) => setPicture((now) => now && { ...now, ...patch }), []);

  /** True when the map has them. What is put in is always what the settings ask for, also while the picture on the map is still the one before. */
  const putIn = (): boolean => {
    if (!picture) return false;
    const { polygons } = wanted === settings && traced ? traced : tracePicture(picture.source, settings);
    const made = polygonsOnMap(polygons, picture, settings.polyType, texture);
    if (!insert(made, ['trace_image_to_polygons', { n: made.length }])) return false;
    setPicture(null);
    return true;
  };

  /** A press on the map: it sets the picture down, or takes hold of it. Undefined beside it. */
  const press = useCallback((x: number, y: number, at: number): PictureDrag | undefined => {
    if (!picture) return undefined;
    const lying = picture.set ? picture : { ...picture, x, y, set: true };
    if (!picture.set) setPicture(lying);
    const held = grabPlace(lying, x, y, at);
    return held && { ...held, kind: 'picture' };
  }, [picture]);
  const follow = useCallback((x: number, y: number) => setPicture((now) => (now && !now.set ? { ...now, x, y } : now)), []);
  const drag = useCallback((held: PictureDrag, x: number, y: number, free: boolean) => setPicture(dragPlace(held, x, y, free)), []);
  const restore = useCallback((held: PictureDrag) => setPicture(held.start), []);
  const resize = useCallback((factor: number) => setPicture((now) => now && resizePicture(now, factor)), []);

  const overlay = useMemo(() => picture && traced && { picture, polygons: traced.polygons, place: cornerOnMap(picture) }, [picture, traced]);
  return { picture, settings, traced, overlay, show, drop, change, place, putIn, press, follow, drag, restore, resize };
}

/** With what the editor does around it: other tools rest, and the picture can stay as something to draw after */
export type PlacedPictureTool = ReturnType<typeof usePlacedPicture> & { pin: () => void };
