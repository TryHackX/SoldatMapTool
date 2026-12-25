import { useEffect, useRef, useState } from 'react';
import { RotateCcw, X } from 'lucide-react';
import type { ProgramState } from '@shared/apiTypes';
import { t, tText } from '../i18n';
import { fetchProgramState } from '../utils/useProgramState';
import { useModalDismiss } from '../utils/useModalDismiss';

const button = 'px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer disabled:opacity-40';
const PLAIN = button + ' bg-zinc-800 hover:bg-zinc-700 text-zinc-100', GO = button + ' bg-amber-600 hover:bg-amber-500 text-white';
/** A start with a new interface to build takes about half a minute. */
const LOOK_MS = 700, LONG_MS = 180_000;

/** Loads the page again. The question whether to leave has been answered in this window. */
function loadAgain() {
  window.addEventListener('beforeunload', (e) => e.stopImmediatePropagation(), { capture: true });
  window.location.reload();
}

/** Said above everything when the files on the disk are newer than what runs. */
export function NewVersionNotice({ onRestart, onClose, canRestart }: { onRestart: () => void; onClose: () => void; canRestart: boolean }) {
  return (
    <div role="status" className="bg-sky-950/90 border-b border-sky-700/60 px-4 py-2 text-xs text-sky-100 flex items-center justify-between gap-3">
      <span>{canRestart ? t('A new version is ready.') : t('A new version is ready. Close the window with the text of the program and start it as always.')}</span>
      <div className="flex items-center gap-2 shrink-0">
        {canRestart && (
          <button type="button" onClick={onRestart} className="px-2.5 py-1 rounded bg-sky-600 hover:bg-sky-500 text-white font-semibold flex items-center gap-1.5 cursor-pointer">
            <RotateCcw className="w-3.5 h-3.5" />{t('Restart')}
          </button>
        )}
        <button type="button" onClick={onClose} aria-label={t('Close')} title={t('Close')} className="text-sky-200 hover:text-white cursor-pointer"><X className="w-4 h-4" /></button>
      </div>
    </div>
  );
}

/** Restarts the program: asks about everything that would be lost, waits for the server and loads the page again. */
export function RestartDialog({ state, pageOnly, unsaved, onClose }: {
  state: ProgramState;
  /** The server runs the new version already, only the page is old */
  pageOnly?: boolean;
  /** The map in the editor has changes that are not saved */
  unsaved?: { name: string; saveFirst: () => void; keep: () => Promise<boolean> };
  onClose: () => void;
}) {
  const [step, setStep] = useState<'unsaved' | 'asking' | 'work' | 'waiting' | 'failed'>(unsaved ? 'unsaved' : 'asking');
  const [work, setWork] = useState<string[]>([]);
  const [writing, setWriting] = useState(false);
  const [long, setLong] = useState(false);
  const [error, setError] = useState('');
  const gone = useRef(false);
  const dismiss = useModalDismiss(true, onClose, step === 'waiting' || step === 'asking');

  const waitForServer = async () => {
    const since = Date.now();
    while (!gone.current) {
      await new Promise((done) => setTimeout(done, LOOK_MS));
      // Until it ends, the server of before answers as well
      const now = await fetchProgramState().catch(() => undefined);
      if (gone.current) return;
      if (now && now.started !== state.started) { loadAgain(); return; }
      if (Date.now() - since > LONG_MS) setLong(true);
    }
  };
  const ask = async (force: boolean) => {
    if (pageOnly) { loadAgain(); return; }
    setStep('asking');
    try {
      const response = await fetch('/api/system/restart', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ force }) });
      const answer = await response.json().catch(() => ({}));
      if (gone.current) return;
      if (response.status === 409 && Array.isArray(answer.running)) {
        setWork(answer.running);
        setStep('work');
      } else if (response.ok) {
        setWriting(answer.writing > 0);
        setStep('waiting');
        void waitForServer();
      } else throw new Error(answer.error || `HTTP ${response.status}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setStep('failed');
    }
  };
  const goOnUnsaved = async () => {
    setStep('asking');
    if (await unsaved!.keep()) await ask(false);
    else {
      setError(t('The map in the editor could not be put aside. Save it first.'));
      setStep('failed');
    }
  };
  useEffect(() => {
    gone.current = false;
    // Not at once: in development React opens every window twice
    const start = unsaved ? undefined : setTimeout(() => void ask(false));
    return () => { gone.current = true; clearTimeout(start); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div {...dismiss} aria-label={t('Restart')} className="fixed inset-0 z-[70] bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-md space-y-3 rounded-xl border border-zinc-700 bg-zinc-900 p-5 text-xs text-zinc-200 shadow-2xl">
        <h2 className="flex items-center gap-2 text-sm font-bold text-zinc-100"><RotateCcw className={`h-4 w-4 text-sky-400 ${step === 'waiting' ? 'animate-spin' : ''}`} />{t('Restart')}</h2>
        {step === 'unsaved' && <>
          <p role="alert" className="text-amber-200">{t('The map {name} in the editor has changes that are not saved. After the restart the program offers to open it again with them.', { name: unsaved!.name })}</p>
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" className={PLAIN} onClick={onClose}>{t('Go back')}</button>
            <button type="button" className={PLAIN} onClick={() => { onClose(); unsaved!.saveFirst(); }}>{t('Save first')}</button>
            <button type="button" className={GO} onClick={() => void goOnUnsaved()}>{t('Restart all the same')}</button>
          </div>
        </>}
        {step === 'work' && <>
          <p role="alert" className="text-amber-200">{t('A restart now would end:')}</p>
          <ul className="list-disc space-y-1 pl-5">{work.map((one) => <li key={one}>{tText(one)}</li>)}</ul>
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" className={PLAIN} onClick={onClose}>{t('Go back')}</button>
            <button type="button" className={GO} onClick={() => void ask(true)}>{t('Restart all the same')}</button>
          </div>
        </>}
        {(step === 'asking' || step === 'waiting') && <p role="status">
          {writing ? t('The program first finishes writing files. Then it starts again, and this page loads by itself.') : t('The program starts again. This page loads by itself in a moment.')}
        </p>}
        {long && <p role="alert" className="text-amber-200">{t('It takes longer than usual. Look at the window with the text of the program: it says what is wrong. If the window is gone, start the program as always.')}</p>}
        {step === 'failed' && <>
          <p role="alert" className="text-red-300">{error}</p>
          <div className="flex justify-end"><button type="button" className={PLAIN} onClick={onClose}>{t('Go back')}</button></div>
        </>}
      </div>
    </div>
  );
}
