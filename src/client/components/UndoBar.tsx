import { useEffect, useState, type RefObject } from 'react';
import { Loader2, Undo2, X } from 'lucide-react';
import type { LibraryRestoreResult, LibraryUndo } from '@shared/apiTypes';
import { t, tp } from '../i18n';
import { undoRemoval } from '../utils/mapManagement';

/** What was just done to the files of the library, with the way to take it back */
export interface LibraryNote {
  text: string;
  undo?: LibraryUndo;
}

/** What an undo has done, for the bar */
export function undoneText({ restored, moved, renamed, takenProblem }: LibraryRestoreResult, { decided, folder, back }: LibraryUndo = {}): string {
  return [
    decided && !folder && !back ? t('This pair will come up again.') : '',
    restored.length === 1 ? restored[0].old ? t('{old} is back in the library as {name}: another map has its name now.', { old: restored[0].old, name: restored[0].name })
      : t('{name} is back in the library.', { name: restored[0].name })
      : restored.length ? tp(restored.length, '{n} map is back in the library.', '{n} maps are back in the library.') : '',
    // The maps of a swap have left again, whatever they are called now
    back ? '' : renamed?.length === 1 ? t('The map is called {name} again.', { name: renamed[0].name })
      : renamed ? tp(renamed.length, '{n} map has its name from before again.', '{n} maps have their names from before again.') : '',
    moved ? tp(moved, '{n} map is in the backups again.', '{n} maps are in the backups again.') : '',
    takenProblem ? t('The stars and categories the other maps took over stay with them: {reason}', { reason: takenProblem }) : '',
  ].filter(Boolean).join(' ');
}

/** The bar at the bottom edge after maps were deleted or put back. It lies over every window and stays until the next such
 * step, so that a wrong key can be taken back wherever it was pressed. */
export function UndoBar({ note, undoRef, onUndone, onClose }: {
  note: LibraryNote;
  /** Gets what the button does, for a key of the window the bar lies over */
  undoRef?: RefObject<(() => void) | undefined>;
  onUndone: (result: LibraryRestoreResult, undo: LibraryUndo) => void;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  useEffect(() => {
    setProblem('');
    if (note.undo) return;
    const timer = setTimeout(onClose, 6000);
    return () => clearTimeout(timer);
  }, [note, onClose]);

  async function undo() {
    if (!note.undo || busy) return;
    setBusy(true);
    setProblem('');
    try {
      const result = await undoRemoval(note.undo);
      onUndone(result, note.undo);
      const { step, marks, back } = note.undo, some = result.failed.length > 0 && result.restored.length > 0;
      setProblem([...result.failed.map(({ name, error }) => `${name}: ${error}`),
        ...(some && !back && (step !== undefined || marks?.length) ? [t('Until all maps are back, the copies that stayed keep the stars, categories and tags they took over.')] : [])].join('\n'));
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (!undoRef) return;
    undoRef.current = () => void undo();
    return () => { undoRef.current = undefined; };
  });

  return <div className="fixed bottom-2 left-1/2 z-[70] flex max-w-[min(90vw,40rem)] -translate-x-1/2 items-center gap-3 rounded-lg border border-zinc-600 bg-zinc-800 px-3 py-1.5 text-xs text-zinc-100 shadow-2xl">
    <div role="status" className="min-w-0">
      <span className="break-words">{note.text}</span>
      {problem && <p className="max-h-32 overflow-y-auto whitespace-pre-line break-words text-red-300">{problem}</p>}
    </div>
    {note.undo && <button type="button" disabled={busy} onClick={() => void undo()}
      className="inline-flex shrink-0 items-center gap-1.5 rounded-md bg-cyan-700 px-2.5 py-1 font-semibold text-white hover:bg-cyan-600 disabled:opacity-50">
      {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin"/> : <Undo2 className="h-3.5 w-3.5"/>}{t('Undo')}
    </button>}
    <button type="button" aria-label={t('Close')} title={t('Close')} onClick={onClose}
      className="shrink-0 rounded p-1 text-zinc-400 hover:bg-zinc-700 hover:text-zinc-100"><X className="h-3.5 w-3.5"/></button>
  </div>;
}
