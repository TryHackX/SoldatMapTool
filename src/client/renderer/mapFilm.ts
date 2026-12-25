import type { PmsMapData } from '@shared/pmsParser';
import { t } from '../i18n';
import { loadSoldatObjectSprites } from './assetLoader';
import { renderMapOverlays } from './OverlayRenderer';
import { SoldatWebGLRenderer } from './SoldatWebGLRenderer';
import { anyOverlay, type RenderLayerVisibility } from './types';
import { WeatherFrame } from './weatherFrame';
import { loadWeatherTexture, type WeatherKind } from './weatherTexture';

interface Rect { left: number; right: number; top: number; bottom: number }

/** What the view above the map shows at this moment */
export interface ShownView {
  map: PmsMapData;
  bounds: Rect;
  layers: RenderLayerVisibility;
  outlineColor?: string;
  weather: WeatherKind | null;
}

const WIDEST = 1920, HIGHEST = 1080;
const PICTURES_PER_SECOND = 30;
/** Discord and most forums take files of 10 MB */
const FILM_BITS = 9.5 * 1024 * 1024 * 8;
const MOST_BITS_PER_SECOND = 8_000_000;
/** The height a walk shows, in units of the map; the game shows 480 */
const WALK_HEIGHT = 720;

/** The kind of WebM this browser can record, or nothing */
export function filmType(): string | undefined {
  if (typeof MediaRecorder === 'undefined' || !('captureStream' in HTMLCanvasElement.prototype)) return undefined;
  return ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find((type) => MediaRecorder.isTypeSupported(type));
}

/** The size of a film of this part of the map. An encoder takes only even numbers. */
export function filmSize({ left, right, top, bottom }: Rect) {
  const scale = Math.min(WIDEST / (right - left), HIGHEST / (bottom - top));
  const even = (length: number) => Math.max(16, 2 * Math.round(length * scale / 2));
  return { width: even(right - left), height: even(bottom - top) };
}

/**
 * The way of the camera from one end of the map to the other, from 0 to 1. It goes along the longer side and keeps to where the
 * players are: to the spawn points, flags and bonuses nearby. A long map is seen from farther away, so that the walk stays slow.
 */
export function walkAlong(map: Pick<PmsMapData, 'polyBounds' | 'spawnpoints'>, seconds: number): (progress: number) => Rect {
  const { left, right, top, bottom } = map.polyBounds;
  const across = right - left >= bottom - top;
  const [from, to, low, high] = across ? [left, right, top, bottom] : [top, bottom, left, right];
  const aspect = WIDEST / HIGHEST;
  const seen = Math.max(across ? WALK_HEIGHT * aspect : WALK_HEIGHT, (to - from) / (1 + seconds / 3));
  const beside = across ? seen / aspect : seen * aspect;
  const places = map.spawnpoints.filter((s) => s.active).map((s) => (across ? { along: s.x, side: s.y } : { along: s.y, side: s.x }));

  const sideAt = (along: number) => {
    if (!places.length || high - low <= beside) return (low + high) / 2;
    // The nearest place always has the weight 1, however far away it is
    const distance = places.map((p) => ((p.along - along) / (seen * 0.75)) ** 2), nearest = Math.min(...distance);
    let sum = 0, weights = 0;
    places.forEach((p, i) => {
      const weight = Math.exp((nearest - distance[i]) / 2);
      sum += weight * p.side;
      weights += weight;
    });
    return Math.max(low + beside / 2, Math.min(high - beside / 2, sum / weights));
  };
  return (progress) => {
    const along = to - from <= seen ? (from + to) / 2 : from + seen / 2 + (to - from - seen) * progress, side = sideAt(along);
    const [x, y, w, h] = across ? [along, side, seen, beside] : [side, along, beside, seen];
    return { left: x - w / 2, right: x + w / 2, top: y - h / 2, bottom: y + h / 2 };
  };
}

/** Plays the map for some seconds and records it. `onCanvas` gets the picture, to show it while it is recorded. */
export async function recordFilm(
  { map, layers, outlineColor, weather }: Omit<ShownView, 'bounds'>,
  { seconds, camera, signal, onCanvas, onTime }: {
    seconds: number;
    camera: (progress: number) => Rect;
    signal: AbortSignal;
    onCanvas?: (canvas: HTMLCanvasElement) => void;
    onTime?: (seconds: number) => void;
  }
): Promise<{ film: Blob; width: number; height: number }> {
  const mimeType = filmType();
  if (!mimeType) throw new Error(t('This browser cannot record films'));
  const { width, height } = filmSize(camera(0));
  const canvas = document.createElement('canvas'), marks = document.createElement('canvas');
  canvas.width = marks.width = width;
  canvas.height = marks.height = height;
  const ctx = canvas.getContext('2d')!, over = marks.getContext('2d')!;
  const stop = () => new DOMException(t('Export cancelled.'), 'AbortError');

  const gl = document.createElement('canvas');
  gl.width = width;
  gl.height = height;
  const renderer = new SoldatWebGLRenderer(gl);
  let recorder: MediaRecorder | undefined, stream: MediaStream | undefined;
  try {
    const sprites = anyOverlay(layers) ? await loadSoldatObjectSprites() : null;
    const falling = weather ? new WeatherFrame(weather, await loadWeatherTexture(weather)) : null;
    if (!(await renderer.loadMap(map, { preferClassicBmp: layers.preferClassicBmp }))) {
      throw new Error(t('Could not load the map onto the GPU (WebGL2 context lost).'));
    }
    if (signal.aborted) throw stop();

    let marked = '';
    const draw = (time: number) => {
      const bounds = camera(Math.min(1, time / seconds));
      falling?.update({ centerX: (bounds.left + bounds.right) / 2, centerY: (bounds.top + bounds.bottom) / 2, zoom: width / (bounds.right - bounds.left) },
        width, height, time * 1000);
      renderer.render(bounds, layers, { weather: falling, time });
      if (renderer.isContextLost()) throw new Error(t('The graphics card stopped working for a moment, so there is no film. Try again.'));
      ctx.drawImage(gl, 0, 0);
      if (!anyOverlay(layers)) return;
      const place = Object.values(bounds).join();
      if (place !== marked) {
        over.clearRect(0, 0, width, height);
        renderMapOverlays(over, width, height, map, { bounds, layers, sprites, outlineColor });
        marked = place;
      }
      ctx.drawImage(marks, 0, 0);
    };
    draw(0);
    onCanvas?.(canvas);

    stream = canvas.captureStream(PICTURES_PER_SECOND);
    recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: Math.min(MOST_BITS_PER_SECOND, FILM_BITS / seconds) });
    const parts: Blob[] = [];
    recorder.ondataavailable = ({ data }) => { if (data.size) parts.push(data); };
    const written = new Promise<void>((done) => { recorder!.onstop = () => done(); });

    await new Promise<void>((done, fail) => {
      let begun = -1, drawn = 0, frame = 0;
      const end = (error?: unknown) => {
        cancelAnimationFrame(frame);
        document.removeEventListener('visibilitychange', hidden);
        signal.removeEventListener('abort', cancel);
        if (error) fail(error);
        else done();
      };
      // A hidden page draws nothing: the film would stand still from there on
      const hidden = () => { if (document.hidden) end(new Error(t('The film was stopped because the page was hidden. Keep it in sight until the film is finished.'))); };
      const cancel = () => end(stop());
      document.addEventListener('visibilitychange', hidden);
      signal.addEventListener('abort', cancel);
      recorder!.onerror = () => end(new Error(t('The browser could not record the film.')));
      const next = (now: number) => {
        if (begun < 0) begun = drawn = now;
        const time = (now - begun) / 1000;
        if (time >= seconds) return end();
        frame = requestAnimationFrame(next);
        // A screen with 60 pictures a second comes a little early now and then
        if (now - drawn < 1000 / PICTURES_PER_SECOND - 4) return;
        drawn = now;
        try { draw(time); } catch (error) { return end(error); }
        onTime?.(time);
      };
      recorder!.start();
      frame = requestAnimationFrame(next);
    });
    recorder.stop();
    await written;
    if (!parts.length) throw new Error(t('The browser could not record the film.'));
    return { film: new Blob(parts, { type: mimeType }), width, height };
  } finally {
    if (recorder && recorder.state !== 'inactive') recorder.stop();
    stream?.getTracks().forEach((track) => track.stop());
    renderer.destroy(true);
  }
}
