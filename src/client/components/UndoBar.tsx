import { useEffect } from 'react';
import { Loader2, Undo2, X } from 'lucide-react';
import type { LibraryRestoreResult, LibraryUndo } from '@shared/apiTypes';
import { locale, t, tp } from '../i18n';
import type { useUndoSteps } from '../utils/useUndoSteps';

/** What was just done to the files of the library, with the way to take it back */
export interface LibraryNote {
  text: string;
  undo?: LibraryUndo;
  /** For a step of the ratings: their revision after it */
  revision?: number;
  /** Called when it was taken back, with the revision of the ratings since */
  undone?: (revision?: number) => void;
}

/** What an undo has done, for the bar */
export function undoneText({ restored, moved, renamed, takenProblem, left, changed }: LibraryRestoreResult, { decided, folder, back, added }: LibraryUndo = {}): string {
  return [
    decided && !folder && !back ? t('This pair will come up again.') : '',
    restored.length === 1 ? restored[0].old ? t('{old} is back in the library as {name}: another map has its name now.', { old: restored[0].old, name: restored[0].name })
      : t('{name} is back in the library.', { name: restored[0].name })
      : restored.length ? tp(restored.length, '{n} map is back in the library.', '{n} maps are back in the library.') : '',
    // The maps of a swap have left again, whatever they are called now
    back ? '' : renamed?.length === 1 ? t('The map is called {name} again.', { name: renamed[0].name })
      : renamed ? tp(renamed.length, '{n} map has its name from before again.', '{n} maps have their names from before again.') : '',
    added && left?.length ? tp(left.length, '{n} added map is out of the library again.', '{n} added maps are out of the library again.', { n: left.length.toLocaleString(locale) }) : '',
    changed ? t('These stay, because they were changed since: {names}', { names: changed.join(', ') }) : '',
    moved ? tp(moved, '{n} map is in the backups again.', '{n} maps are in the backups again.') : '',
    takenProblem ? t('The stars and categories the other maps took over stay with them: {reason}', { reason: takenProblem }) : '',
  ].filter(Boolean).join(' ');
}

/** The bar at the bottom edge after maps were deleted or put back. It lies over every window and stays until the next such
 * step, so that a wrong key can be taken back wherever it was pressed. */
export function UndoBar({ steps: { last, bar, busy, problem, undo, close } }: { steps: ReturnType<typeof useUndoSteps> }) {
  useEffect(() => {
    if (!bar || last) return;
    const timer = setTimeout(close, 6000);
    return () => clearTimeout(timer);
  }, [bar, last, close]);
  if (!bar) return null;
  return <div className="fixed bottom-2 left-1/2 z-[70] flex max-w-[min(90vw,40rem)] -translate-x-1/2 items-center gap-3 rounded-lg border border-zinc-600 bg-zinc-800 px-3 py-1.5 text-xs text-zinc-100 shadow-2xl">
    <div role="status" className="min-w-0">
      <span className="break-words">{bar.text}</span>
      {problem && <p className="max-h-32 overflow-y-auto whitespace-pre-line break-words text-red-300">{problem}</p>}
    </div>
    {last && <button type="button" disabled={busy} title={last.text + ' (Backspace)'} onClick={() => void undo()}
      className="inline-flex min-w-0 shrink-0 items-center gap-1.5 rounded-md bg-cyan-700 px-2.5 py-1 font-semibold text-white hover:bg-cyan-600 disabled:opacity-50">
      {busy ? <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin"/> : <Undo2 className="h-3.5 w-3.5 shrink-0"/>}
      <span className="max-w-60 truncate">{bar.fresh ? t('Undo') : t('Undo: {step}', { step: last.text })}</span>
    </button>}
    <button type="button" aria-label={t('Close')} title={t('Close')} onClick={close}
      className="shrink-0 rounded p-1 text-zinc-400 hover:bg-zinc-700 hover:text-zinc-100"><X className="h-3.5 w-3.5"/></button>
  </div>;
}
