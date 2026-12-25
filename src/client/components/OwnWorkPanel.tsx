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
  copy.from ? t('from_another_installation') : copy.here && copy.second ? t('on_both_disks') : copy.here ? t('on_the_disk_of_the_program') : t('only_in_the_second_folder');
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
    <section aria-label={t('copies_of_your_work')} className="pt-3 border-t border-zinc-800 space-y-2">
      <h3 className="flex items-center gap-1.5 font-semibold text-zinc-200">
        <Archive className="w-4 h-4 text-emerald-400" />
        {t('copies_of_your_work')}
      </h3>
      <p className="text-[11px] text-zinc-400">
        {t('your_ratings_categories_exclusions')}
      </p>
      {status && <>
        <p className="text-zinc-300 tabular-nums">
          {last ? <>{t('last_copy_time', { time: copyTime(last.at) })} · {counted(last.count)}</> : t('there_is_no_copy_yet_the_first_one')}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-zinc-300">{t('second_copy')}</span>
          {status.folder && <code className="min-w-0 truncate text-zinc-200" title={status.folder}>{status.folder}</code>}
          <button type="button" className={button} disabled={busy} onClick={async () => {
            const folder = await pickSystemFolder(t('choose_a_folder_on_another_disk_2'));
            if (folder) await useFolder(folder);
          }}>{status.folder ? t('change_the_folder') : t('choose_a_folder_on_another_disk')}</button>
          {status.folder && <button type="button" className={button} disabled={busy} onClick={() => void useFolder('')}>{t('without_a_second_copy')}</button>}
        </div>
        {!status.folder && <p className="text-amber-200">{t('there_is_only_the_copy_on_the_disk')}</p>}
        {status.sameDisk && <p className="text-amber-200">{t('this_folder_is_on_the_same_disk')}</p>}
        {status.problem && <p role="alert" className="text-amber-200 break-words">{t('the_last_copy_did_not_work_reason', { reason: status.problem })}</p>}
        {status.fewer && <p className="text-amber-200">{t('there_are_far_fewer_ratings_than')}</p>}
        {restored !== undefined && <p role="status" className="text-emerald-300">{t('the_copy_of_time_is_back_in_place', { time: copyTime(restored) })}</p>}
        {status.copies.length > 0 && !copy && <button type="button" className={button} disabled={busy} onClick={() => setChosen(status.copies[0].id)}>{t('put_a_copy_back')}</button>}
        {copy && <div className="space-y-2 rounded-lg border border-zinc-800 bg-zinc-950/70 p-3">
          <select aria-label={t('copy_to_put_back')} value={copy.id} disabled={busy} onChange={(e) => setChosen(e.target.value)}
            className="w-full bg-zinc-900 border border-zinc-800 rounded-md px-2.5 py-1.5 text-zinc-200">
            {status.copies.map((one) => <option key={one.id} value={one.id}>{copyTime(one.at)} · {counted(one.count)} · {placeOf(one)}</option>)}
          </select>
          <p className="tabular-nums text-zinc-300">{t('now_2')} · {status.now ? counted(status.now) : t('the_file_with_your_ratings_cannot')}</p>
          <p className="tabular-nums text-zinc-300">{t('after_2')} · {counted(copy.count)}</p>
          <p className="text-zinc-400">{t('tags_and_settings_go_back_to_that_day')}</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy} onClick={() => void putBack(copy)}
              className="px-3 py-1.5 rounded-md bg-amber-600 hover:bg-amber-500 text-white font-semibold cursor-pointer disabled:opacity-40">{t('put_this_copy_back')}</button>
            <button type="button" className={button} disabled={busy} onClick={() => setChosen(undefined)}>{t('cancel')}</button>
          </div>
        </div>}
      </>}
      {error && <p role="alert" className="text-red-300 break-words">{error}</p>}
    </section>
  );
}
