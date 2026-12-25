import { useEffect, useRef, useState } from 'react';

export type TrainingState = { revision: number; modelStamp?: string; index?: string;
  /** Files of the library have changed and are being read: the list will be another one in a moment */
  changing?: boolean };

/** A finished recognition run publishes a new model stamp; labels saved in another window raise the revision.
 * Either one changes AI category counts and which maps a loaded page holds. The first reading only sets the base. */
export function trainingStateChanged(previous: TrainingState | undefined, next: TrainingState): boolean {
  return !!previous && (previous.revision !== next.revision || (previous.modelStamp ?? '') !== (next.modelStamp ?? ''));
}

/**
 * Calls `onChange` when the training labels or the recognition model change behind the library (background
 * training, another window), checked on focus and every 20 s like the training window does. While `paused` (that
 * window is open and refreshes the library when it closes) the base still follows, so its own edits are not
 * reported again afterwards.
 * Calls `onLibraryChange` instead when the server has another list of maps than the one shown here (`shownIndex`):
 * maps were deleted, added or renamed elsewhere, or the server was started again.
 * Answers a function for the revision after an edit of the library itself, which is no change behind it.
 */
export function useTrainingStateWatch(paused: boolean, onChange: () => void, shownIndex?: string, onLibraryChange?: () => void) {
  const last = useRef<TrainingState | undefined>(undefined);
  const [own] = useState(() => (revision: number) => {
    // With another edit in between the list has to be read all the same
    if (last.current?.revision === revision - 1) last.current = { ...last.current, revision };
  });
  const latest = useRef(onChange);
  latest.current = onChange;
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const library = useRef({ shownIndex, onLibraryChange });
  library.current = { shownIndex, onLibraryChange };
  useEffect(() => {
    const controller = new AbortController();
    let busy = false, soon: ReturnType<typeof setTimeout> | undefined;
    async function check() {
      if (document.hidden || busy) return;
      busy = true;
      try {
        const res = await fetch('/api/library/training/revision', { signal: controller.signal, cache: 'no-store' });
        if (!res.ok) return;
        const next = (await res.json()) as TrainingState;
        if (controller.signal.aborted || !Number.isFinite(next?.revision)) return;
        const changed = trainingStateChanged(last.current, next);
        last.current = next;
        clearTimeout(soon);
        if (next.changing) soon = setTimeout(check, 1500);
        if (pausedRef.current) return;
        const { shownIndex, onLibraryChange } = library.current;
        if (next.index && shownIndex && next.index !== shownIndex) onLibraryChange?.();
        else if (changed) latest.current();
      } catch {
        // A restarting server is checked again on the next tick
      } finally {
        busy = false;
      }
    }
    void check();
    const timer = window.setInterval(check, 20000);
    window.addEventListener('focus', check);
    return () => {
      controller.abort();
      clearTimeout(soon);
      window.clearInterval(timer);
      window.removeEventListener('focus', check);
    };
  }, []);
  return own;
}
