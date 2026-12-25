import { AlertTriangle, Loader2, Square } from 'lucide-react';
import { t } from '../../i18n';
import type { MapAiJobView } from '../useMapAiJob';

/** How far the Map AI is, for the windows and the tools that ask it for something. `step`: which of several drawings it is. */
export function MapAiProgressBar({ job, about, step }: { job: MapAiJobView; about: string; step?: string }) {
  const { progress, seconds } = job, share = progress && progress.total > 0 ? Math.min(1, progress.done / progress.total) : 0;
  return (
    <div className="space-y-1.5">
      <p role="status" className="text-cyan-100">{step && step + ' · '}{t(progress?.stage || 'starting')}</p>
      <div className="h-1.5 overflow-hidden rounded-full bg-zinc-800" role="progressbar" aria-valuemin={0} aria-valuemax={100}
        aria-valuenow={Math.round(share * 100)} aria-label={t('Progress')}>
        <div className="h-full rounded-full bg-cyan-400 transition-[width] duration-500" style={{ width: Math.max(3, share * 100) + '%' }} />
      </div>
      <p className="text-[11px] text-zinc-400">{t('{n} s', { n: seconds })} · {about}</p>
    </div>
  );
}

/** What the Map AI is doing for a tool of the editor, with the stop, or why it cannot do it. Nothing when it waits for work.
 * `about`: how long it takes. */
export function MapAiJobState({ job, about, step }: { job: MapAiJobView; about: string; step?: string }) {
  const { status, unreachable, checking, look, running, error, problem, stop } = job;
  if (running) {
    return (
      <div className="flex items-end gap-2">
        <Loader2 aria-hidden className="mb-0.5 h-4 w-4 shrink-0 animate-spin text-cyan-300" />
        <div className="min-w-0 flex-1"><MapAiProgressBar job={job} about={about} step={step} /></div>
        <button type="button" onClick={stop} className="flex items-center gap-1 rounded border border-zinc-600 px-2 py-1 hover:bg-zinc-800 cursor-pointer"><Square aria-hidden className="h-3 w-3" />{t('Stop')}</button>
      </div>
    );
  }
  return <>
    {error && <p role="alert" className="flex items-start gap-1.5 text-red-300"><AlertTriangle aria-hidden className="mt-px h-3.5 w-3.5 shrink-0" />{error}</p>}
    {problem && (
      <div className={'space-y-1.5 leading-snug ' + (checking && !status && !unreachable ? 'text-zinc-400' : 'text-amber-200')}>
        <p role="status">{problem}</p>
        {!checking && <div className="flex items-center gap-3">
          {status?.state === 'no-model' && <a href="/admin" target="_blank" rel="noopener noreferrer" className="text-cyan-300 underline">{t('Open the AI training')} ↗</a>}
          <button type="button" onClick={look} className="rounded border border-zinc-600 px-2 py-0.5 text-zinc-100 hover:bg-zinc-800 cursor-pointer">{t('Retry')}</button>
        </div>}
      </div>
    )}
  </>;
}
