import { useEffect, useState, useSyncExternalStore, type RefObject } from 'react';

/** Whether animated GIF scenery moves: one choice for the main preview, the editor, the comparisons and the ratings window */
const KEY = 'soldat-map-studio.scenery-motion.v1';
const lessMotion = typeof window === 'undefined' ? undefined : window.matchMedia?.('(prefers-reduced-motion: reduce)');
const listeners = new Set<() => void>();
let chosen = storedChoice();

function storedChoice(): boolean | undefined {
  try {
    const saved = window.localStorage.getItem(KEY);
    return saved === null ? undefined : saved === '1';
  } catch { return undefined; }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  lessMotion?.addEventListener('change', listener);
  return () => {
    listeners.delete(listener);
    lessMotion?.removeEventListener('change', listener);
  };
}

const wantsLess = () => Boolean(lessMotion?.matches);
/** True while the system asks for less motion */
export const useLessMotion = () => useSyncExternalStore(subscribe, wantsLess, wantsLess);

const moves = () => chosen ?? !wantsLess();
/** The scenery moves until it is turned off. A system that asks for less motion is heard as long as nobody has chosen. */
export const useSceneryMotion = () => useSyncExternalStore(subscribe, moves, moves);

export function setSceneryMotion(on: boolean): void {
  chosen = on;
  try { window.localStorage.setItem(KEY, on ? '1' : '0'); } catch { /* The choice then lasts until the page closes. */ }
  listeners.forEach((listener) => listener());
}

/** False while nobody can see the canvas: the page is hidden, or the canvas is scrolled or cut away */
export function useInView(active: boolean, target: RefObject<HTMLCanvasElement | null>): boolean {
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const node = target.current;
    if (!active || !node) return;
    let visible = true;
    const refresh = () => setSeen(!document.hidden && visible);
    const observer = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      refresh();
    });
    observer?.observe(node);
    document.addEventListener('visibilitychange', refresh);
    refresh();
    return () => {
      document.removeEventListener('visibilitychange', refresh);
      observer?.disconnect();
    };
  }, [active, target]);
  return active && seen;
}

/** A longer break between two pictures is a pause: a covered window, a hidden page, another map */
const PAUSE_MS = 250;
let played = 0;
let lastFrame = 0;

/**
 * The time of the GIF scenery in seconds, for a picture drawn now. The page has one clock, so two maps next to each
 * other stay in step and a file that both use is decoded once. It stands while nothing plays and never goes back,
 * because a GIF can only be decoded forward.
 */
export function sceneryTime(now: number): number {
  played += Math.min(PAUSE_MS, Math.max(0, now - lastFrame));
  lastFrame = Math.max(lastFrame, now);
  return played / 1000;
}

/** Called when a map appears: its GIFs start from their first pictures, as in the game */
export function restartScenery(): void {
  played = 0;
}

/**
 * Draws a map in the next frame, and while `moving` again whenever one of its GIFs has another picture to show.
 * Returns what stops it.
 */
export function playScenery(
  renderer: { hasAnimations(): boolean; hasNextPicture(time?: number): boolean },
  moving: boolean,
  draw: (time?: number) => void
): () => void {
  let drawn = false;
  let frame = requestAnimationFrame(function next(now: number) {
    const time = moving ? sceneryTime(now) : undefined;
    if (!drawn || renderer.hasNextPicture(time)) draw(time);
    drawn = true;
    if (moving && renderer.hasAnimations()) frame = requestAnimationFrame(next);
  });
  return () => cancelAnimationFrame(frame);
}
