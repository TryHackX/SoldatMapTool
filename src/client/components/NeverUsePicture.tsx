import { useEffect, useState } from 'react';
import { Ban, Undo2 } from 'lucide-react';
import type { PictureUse } from '@shared/sceneryReview';
import { t, tp } from '../i18n';
import { jobRequest, postJob } from '../utils/jobRequest';
import { reasonOf } from '../utils/mapCache';

const URL_BASE = '/api/editor/scenery-labels/picture';
const BUTTON = 'flex items-center justify-center gap-1.5 rounded bg-zinc-800 px-2 py-1 text-[11px] text-zinc-200 hover:bg-zinc-700 disabled:opacity-60 cursor-pointer';

export const barPicture = (file: string, barred: boolean, undo?: PictureUse['undo']) => postJob<PictureUse>(URL_BASE, { file, barred, undo });

/** Keeps a scenery picture out of generated maps, wherever the owner sees it on a map. `file` is the name the map gives it.
 * `onRemake`: makes the open map again, for a map of the Map AI; it answers why that did not work. */
export function NeverUsePicture({ file, onRemake }: { file: string; onRemake?: () => Promise<string | void> }) {
  const [state, setState] = useState<{ file: string; use: PictureUse }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const use = state?.file === file ? state.use : undefined;
  useEffect(() => {
    const request = new AbortController();
    setError('');
    // Without an answer the button stands there all the same, and says what is wrong when it is pressed
    jobRequest<PictureUse>(URL_BASE + '?file=' + encodeURIComponent(file), { signal: request.signal })
      .then((next) => { if (!request.signal.aborted) setState({ file, use: next }); }).catch(() => undefined);
    return () => request.abort();
  }, [file]);

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try { await work(); } catch (failure) { setError(reasonOf(failure)); } finally { setBusy(false); }
  };
  const say = (barred: boolean, undo?: PictureUse['undo']) => run(async () => {
    setState({ file, use: await barPicture(file, barred, undo) });
  });

  const undo = use?.undo;
  return (
    <div className="space-y-1.5 text-[11px]">
      {use?.barred ? (
        <p role="status" className="leading-snug text-amber-200">
          {t('Generated maps do not use this picture.')} {tp(use.count, '{n} picture is left out in all.', '{n} pictures are left out in all.')}
        </p>
      ) : undo ? <p role="status" className="leading-snug text-zinc-400">{t('Generated maps may use this picture.')}</p> : null}
      <div className="flex flex-wrap gap-1.5">
        {undo ? (
          <button type="button" disabled={busy} onClick={() => say(!use.barred, undo)} className={BUTTON}><Undo2 className="w-3.5 h-3.5" />{t('Undo')}</button>
        ) : use?.barred ? (
          <button type="button" disabled={busy} onClick={() => say(false)} className={BUTTON}>{t('Allow it again')}</button>
        ) : (
          <button type="button" disabled={busy} onClick={() => say(true)} title={t('The Map AI leaves this picture and its identical copies out of new maps. Your maps stay as they are.')} className={BUTTON}>
            <Ban className="w-3.5 h-3.5 text-amber-400 shrink-0" />{t('Never use this picture in generated maps')}
          </button>
        )}
        {use?.barred && onRemake && (
          <button type="button" disabled={busy} title={t('Makes the map of this drawing again and leaves the picture out. What you changed on it since then is lost; Undo in the editor brings it back.')}
            onClick={() => run(async () => setError(await onRemake() ?? ''))} className={BUTTON}>{t('Make this map again without it')}</button>
        )}
      </div>
      {error && <p role="alert" className="text-red-300">{error}</p>}
    </div>
  );
}
