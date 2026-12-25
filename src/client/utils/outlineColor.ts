import { useSyncExternalStore } from 'react';

/** The colour of the terrain outline: that of each polygon type, or `color` for all of it */
interface OutlineColor { byType: boolean; color: string }

/** One choice for the main preview, the editor, the comparisons, the ratings window and screenshots */
const KEY = 'soldat-map-studio.outline-color.v1';
const listeners = new Set<() => void>();
let chosen = storedChoice();

function storedChoice(): OutlineColor {
  try {
    const saved = JSON.parse(window.localStorage.getItem(KEY)!);
    if (/^#[0-9a-f]{6}$/i.test(saved.color)) return { byType: saved.byType !== false, color: saved.color };
  } catch { /* Nothing readable was stored */ }
  return { byType: true, color: '#ffffff' };
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

const current = () => chosen;
export const useOutlineColor = () => useSyncExternalStore(subscribe, current, current);

/** What the drawing takes: the one colour, or nothing while every side has the colour of its polygon type */
export function useDrawnOutlineColor(): string | undefined {
  const { byType, color } = useOutlineColor();
  return byType ? undefined : color;
}

export function setOutlineColor(next: OutlineColor): void {
  chosen = next;
  try { window.localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* The choice then lasts until the page closes. */ }
  listeners.forEach((listener) => listener());
}
