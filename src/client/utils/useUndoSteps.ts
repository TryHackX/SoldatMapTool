import { useCallback, useRef, useState } from 'react';
import type { LibraryRestoreResult, LibraryUndo } from '@shared/apiTypes';
import { undoneText, type LibraryNote } from '../components/UndoBar';
import { t } from '../i18n';
import { undoRemoval } from './mapManagement';

/**
 * What he did with his map files, for the bar at the bottom edge and the keys that undo. One undo takes back the last step, the next
 * one the step before it, as long as the page is open. What is given to `inTurn` runs in the order he pressed the keys, because the
 * server moves files for one request at a time.
 */
export function useUndoSteps(onUndone: (result: LibraryRestoreResult, undo: LibraryUndo) => void) {
  const steps = useRef<LibraryNote[]>([]), line = useRef<Promise<unknown>>(Promise.resolve());
  const [made, setMade] = useState(steps.current);
  /** What the bar says; `fresh` when that is the last step itself */
  const [bar, setBar] = useState<{ text: string; fresh: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const after = useRef(onUndone);
  after.current = onUndone;

  const inTurn = useCallback(<T,>(work: () => Promise<T>): Promise<T> => {
    const next = line.current.then(work);
    line.current = next.catch(() => undefined);
    return next;
  }, []);
  const forget = useCallback((step?: LibraryNote) => setMade(steps.current = steps.current.filter((one) => one !== step)), []);

  /** A step that was made, or only something the bar has to say */
  const note = useCallback((step: LibraryNote) => {
    if (step.undo) setMade(steps.current = [...steps.current, step]);
    setBar({ text: step.text, fresh: !!step.undo });
    setProblem('');
  }, []);

  /** Takes the last step back. The answer is empty when that did not work at all; the bar says why, and so does `problem`. */
  const undo = useCallback(() => inTurn(async (): Promise<{ result?: LibraryRestoreResult; problem?: string }> => {
    const step = steps.current.at(-1);
    if (!step?.undo) return {};
    setBar({ text: step.text, fresh: true });
    setBusy(true);
    setProblem('');
    try {
      const result = await undoRemoval(step.undo), { failed, restored } = result, { step: ratings, marks, back } = step.undo;
      // Until every map is back it can be tried again
      const stuck = failed.length ? [...failed.map(({ name, error }) => `${name}: ${error}`),
        ...(restored.length && !back && (ratings !== undefined || marks?.length) ? [t('Until all maps are back, the copies that stayed keep the stars, categories and tags they took over.')] : [])].join('\n') : undefined;
      if (stuck) setProblem(stuck);
      else {
        forget(step);
        setBar({ text: undoneText(result, step.undo) || t('Taken back: {step}', { step: step.text }), fresh: false });
        step.undone?.(result.revision);
      }
      after.current(result, step.undo);
      return { result, problem: stuck };
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      // What it would bring back is gone for good or has come back in another way
      if ((err as { status?: number }).status === 410) {
        forget(step);
        setBar({ text: reason, fresh: false });
      } else setProblem(reason);
      return { problem: reason };
    } finally {
      setBusy(false);
    }
  }), [forget, inTurn]);

  /** Takes back the adding of a pack, also one from before the page was opened. Whoever asks says what went wrong. */
  const takeBack = useCallback((undo: LibraryUndo) => inTurn(async () => {
    const result = await undoRemoval(undo), last = steps.current.at(-1);
    if (!result.failed.length) {
      // A step further down stays: the lists of the windows count the steps
      if (last?.undo?.added === undo.added) forget(last);
      setBar({ text: undoneText(result, undo), fresh: false });
      setProblem('');
    }
    after.current(result, undo);
    return result;
  }), [forget, inTurn]);

  /** Closes the bar. A step that could not be undone is given up with it, or it would stand in the way of those before it. */
  const close = useCallback(() => {
    if (problem) forget(steps.current.at(-1));
    setProblem('');
    setBar(null);
  }, [forget, problem]);

  /** `depth`: so many steps can be undone, `last` first */
  return { last: made.at(-1), depth: made.length, bar, busy, problem, note, undo, takeBack, close, inTurn };
}
