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
          {t('generated_maps_do_not_use_this_picture')} {tp(use.count, 'pictures_are_left_out_in_all')}
        </p>
      ) : undo ? <p role="status" className="leading-snug text-zinc-400">{t('generated_maps_may_use_this_picture')}</p> : null}
      <div className="flex flex-wrap gap-1.5">
        {undo ? (
          <button type="button" disabled={busy} onClick={() => say(!use.barred, undo)} className={BUTTON}><Undo2 className="w-3.5 h-3.5" />{t('undo')}</button>
        ) : use?.barred ? (
          <button type="button" disabled={busy} onClick={() => say(false)} className={BUTTON}>{t('allow_it_again')}</button>
        ) : (
          <button type="button" disabled={busy} onClick={() => say(true)} title={t('the_map_ai_leaves_this_picture')} className={BUTTON}>
            <Ban className="w-3.5 h-3.5 text-amber-400 shrink-0" />{t('never_use_this_picture_in_generated_maps')}
          </button>
        )}
        {use?.barred && onRemake && (
          <button type="button" disabled={busy} title={t('makes_the_map_of_this_drawing_again')}
            onClick={() => run(async () => setError(await onRemake() ?? ''))} className={BUTTON}>{t('make_this_map_again_without_it')}</button>
        )}
      </div>
      {error && <p role="alert" className="text-red-300">{error}</p>}
    </div>
  );
}
