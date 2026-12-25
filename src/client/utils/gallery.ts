/** The page's side of the gallery of drawings: what it is doing now, for the window and for the bar on top. */
import { useSyncExternalStore } from 'react';
import { MAP_AI_MODE_NAMES, type GalleryDrawings, type GalleryOrder, type GalleryState } from '@shared/mapgen/api';
import { t, tText } from '../i18n';
import { jobRequest, postJob } from './jobRequest';

const URL_BASE = '/api/editor/map-ai/gallery';
/** How often it is asked while maps are drawn, and otherwise */
const BUSY_MS = 3000, IDLE_MS = 20000;

let state: GalleryState | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

function lookLater() {
  clearTimeout(timer);
  if (listeners.size) timer = setTimeout(look, state?.total ? BUSY_MS : IDLE_MS);
}
function take(next: GalleryState): GalleryState {
  if (listeners.size) state = next;
  for (const listener of listeners) listener();
  lookLater();
  return next;
}
function look() {
  // A server that starts again is asked again later
  if (document.hidden) lookLater();
  else jobRequest<GalleryState>(URL_BASE).then(take, lookLater);
}
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  if (listeners.size === 1) look();
  return () => {
    listeners.delete(listener);
    if (!listeners.size) { clearTimeout(timer); state = undefined; }
  };
};
/** Undefined until the server has answered */
export const useGallery = () => useSyncExternalStore(subscribe, () => state, () => undefined);

const tell = (what: string, body: unknown = {}) => postJob<GalleryState>(`${URL_BASE}/${what}`, body).then(take);
export const orderDrawings = (order: GalleryOrder) => tell('order', order);
export const moreLike = (id: string, use: 'plan' | 'near', count: number) => tell('more', { id, use, count });
export const pauseGallery = (paused: boolean) => tell('pause', { paused });
export const clearQueue = () => tell('clear');
export const setGalleryRoom = (gb: number) => tell('room', { gb });
export const rateDrawing = (id: string, stars: number) => tell('rate', { id, stars });
export const binDrawings = (ids: string[], deleted: boolean) => tell('delete', { ids, deleted });
export const emptyGalleryBin = () => tell('empty');
export const fetchGallery = (signal?: AbortSignal) => jobRequest<GalleryDrawings>(URL_BASE + '/drawings', { signal });

/** What the gallery is doing, in one sentence */
export function galleryText(state: GalleryState): string {
  if (state.paused) return state.problem ? tText(state.problem) : t('paused');
  switch (state.hold) {
    case 'training': return t('waits_for_a_training_to_finish_and_goes');
    case 'room': return t('stopped_the_drawings_have_used_up');
    case 'model': return t('the_map_ai_has_not_been_trained_yet');
    case 'python': return t('python_with_pytorch_and_numpy_is_not_2');
  }
  if (!state.now) return t('goes_on_in_a_moment');
  return t('drawing_mode', { mode: t(MAP_AI_MODE_NAMES[state.now.mode]) }) + (state.now.progress ? ' · ' + t(state.now.progress.stage || 'starting') : '');
}

/** Set, the next New map window opens on the gallery */
export const galleryWanted = { now: false };
