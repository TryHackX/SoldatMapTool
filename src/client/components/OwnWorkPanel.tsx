import { useEffect, useState } from 'react';
import { Archive } from 'lucide-react';
import type { IndexMetaResponse, OwnWorkCopy, OwnWorkStatus } from '@shared/apiTypes';
import { locale, t } from '../i18n';
import { jobRequest, postJob } from '../utils/jobRequest';
import { pickSystemFolder } from '../utils/mapCache';
import { counted } from './MissingRatings';

const button = 'px-3 py-1.5 rounded-md bg-zinc-800 hover:bg-zinc-700 text-zinc-100 font-medium cursor-pointer disabled:opacity-40';
export const copyTime = (at: number) => new Date(at).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' });
const placeOf = (copy: OwnWorkCopy) =>
  copy.from ? t('from another installation') : copy.here && copy.second ? t('on both disks') : copy.here ? t('on the disk of the program') : t('only in the second folder');
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Settings: the daily copies of the ratings and everything else only the owner can make, the second folder for them, and putting one back. */
export function OwnWorkPanel({ onRestored }: { onRestored: (meta: IndexMetaResponse) => void }) {
  const [status, setStatus] = useState<OwnWorkStatus>();
  const [chosen, setChosen] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [restored, setRestored] = useState<number>();
  useEffect(() => { jobRequest<OwnWorkStatus>('/api/own-work').then(setStatus, (err) => setError(messageOf(err))); }, []);

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(undefined);
    try { await work(); } catch (err) { setError(messageOf(err)); } finally { setBusy(false); }
  };
  const useFolder = (folder: string) => run(async () => setStatus(await postJob<OwnWorkStatus>('/api/own-work/folder', { folder })));
  const putBack = (copy: OwnWorkCopy) => run(async () => {
    const { meta } = await postJob<{ meta: IndexMetaResponse }>('/api/own-work/restore', { id: copy.id });
    setRestored(copy.at);
    setChosen(undefined);
    onRestored(meta);
    setStatus(await jobRequest<OwnWorkStatus>('/api/own-work'));
  });

  const last = status?.copies.find((copy) => !copy.from), copy = status?.copies.find(({ id }) => id === chosen);
  return (
    <section aria-label={t('Copies of your work')} className="pt-3 border-t border-zinc-800 space-y-2">
      <h3 className="flex items-center gap-1.5 font-semibold text-zinc-200">
        <Archive className="w-4 h-4 text-emerald-400" />
        {t('Copies of your work')}
      </h3>
      <p className="text-[11px] text-zinc-400">
        {t('Your ratings, categories, exclusions, corrections, tags and settings are copied before the first change of a day, every two hours while you work, when the program ends and before every training.')}
      </p>
      {status && <>
        <p className="text-zinc-300 tabular-nums">
          {last ? <>{t('Last copy: {time}', { time: copyTime(last.at) })} · {counted(last.count)}</> : t('There is no copy yet. The first one is made before your next change.')}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-zinc-300">{t('Second copy:')}</span>
          {status.folder && <code className="min-w-0 truncate text-zinc-200" title={status.folder}>{status.folder}</code>}
          <button type="button" className={button} disabled={busy} onClick={async () => {
            const folder = await pickSystemFolder(t('Choose a folder on another disk for the second copy'));
            if (folder) await useFolder(folder);
          }}>{status.folder ? t('Change the folder') : t('Choose a folder on another disk')}</button>
          {status.folder && <button type="button" className={button} disabled={busy} onClick={() => void useFolder('')}>{t('Without a second copy')}</button>}
        </div>
        {!status.folder && <p className="text-amber-200">{t('There is only the copy on the disk of the program. If that disk breaks, your ratings are gone with it.')}</p>}
        {status.sameDisk && <p className="text-amber-200">{t('This folder is on the same disk as the program. If that disk breaks, both copies are gone.')}</p>}
        {status.problem && <p role="alert" className="text-amber-200 break-words">{t('The last copy did not work: {reason}', { reason: status.problem })}</p>}
        {status.fewer && <p className="text-amber-200">{t('There are far fewer ratings than in an older copy. That is why no old copy is removed now.')}</p>}
        {restored !== undefined && <p role="status" className="text-emerald-300">{t('The copy of {time} is back in place.', { time: copyTime(restored) })}</p>}
        {status.copies.length > 0 && !copy && <button type="button" className={button} disabled={busy} onClick={() => setChosen(status.copies[0].id)}>{t('Put a copy back…')}</button>}
        {copy && <div className="space-y-2 rounded-lg border border-zinc-800 bg-zinc-950/70 p-3">
          <select aria-label={t('Copy to put back')} value={copy.id} disabled={busy} onChange={(e) => setChosen(e.target.value)}
            className="w-full bg-zinc-900 border border-zinc-800 rounded-md px-2.5 py-1.5 text-zinc-200">
            {status.copies.map((one) => <option key={one.id} value={one.id}>{copyTime(one.at)} · {counted(one.count)} · {placeOf(one)}</option>)}
          </select>
          <p className="tabular-nums text-zinc-300">{t('Now')} · {status.now ? counted(status.now) : t('the file with your ratings cannot be read')}</p>
          <p className="tabular-nums text-zinc-300">{t('After')} · {counted(copy.count)}</p>
          <p className="text-zinc-400">{t('Tags and settings go back to that day as well. Everything is copied first as it is now, so you can take this back.')}</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy} onClick={() => void putBack(copy)}
              className="px-3 py-1.5 rounded-md bg-amber-600 hover:bg-amber-500 text-white font-semibold cursor-pointer disabled:opacity-40">{t('Put this copy back')}</button>
            <button type="button" className={button} disabled={busy} onClick={() => setChosen(undefined)}>{t('Cancel')}</button>
          </div>
        </div>}
      </>}
      {error && <p role="alert" className="text-red-300 break-words">{error}</p>}
    </section>
  );
}
