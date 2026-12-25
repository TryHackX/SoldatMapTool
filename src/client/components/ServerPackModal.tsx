import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Library, MinusCircle, Server, Wrench, X } from 'lucide-react';
import type { IndexMetaResponse } from '@shared/apiTypes';
import type { ServerMap, ServerMapsAdded } from '@shared/serverMaps';
import { locale, t, tp } from '../i18n';
import { postJob } from '../utils/jobRequest';
import { formatBytes, reasonOf } from '../utils/mapCache';
import { endServerPack, makeServerPack, type ServerPackProgress, type ServerPackResult } from '../utils/serverPack';
import { useModalDismiss } from '../utils/useModalDismiss';
import { ResultBox } from './ResultBox';
import { FolderButton, RunError, RunProgress } from './ScreenshotParts';

const SHOWN = 200;
const BUTTON = 'px-2.5 py-1.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-100 flex items-center gap-1 cursor-pointer disabled:opacity-40 disabled:cursor-default';
/** Those that need a look stand first */
const STATES = [
  ['left-out', MinusCircle, 'text-amber-300'], ['repaired', Wrench, 'text-sky-300'], ['fine', Check, 'text-emerald-300'],
] as const;
const stateName = (state: ServerMap['state']) => (state === 'fine' ? t('fine_as_they_were') : state === 'repaired' ? t('repaired') : t('left_out'));

const progressText = ({ step, done, total, merging }: ServerPackProgress) => step === 'start' ? t('reading_the_maps_and_pictures_again') :
  step === 'pack' ? t('writing_the_pack') :
    merging ? t('map_of_total_merging_the_layers_of_name', { n: (done + 1).toLocaleString(locale), total: total.toLocaleString(locale), name: merging }) :
      t('checked_done_of_total', { done: done.toLocaleString(locale), total: total.toLocaleString(locale) });

/** Ticked maps made ready for a game server: repaired copies, checked and packed in one run, with one report */
export function ServerPackModal({ open, maps, onClose, onMetaUpdated }: {
  open: boolean;
  maps: ReadonlyArray<{ id: string; name: string }>;
  onClose: () => void;
  onMetaUpdated: (meta: IndexMetaResponse) => void;
}) {
  const [packName, setPackName] = useState('Soldat_Server');
  const [merge, setMerge] = useState(false);
  const [progress, setProgress] = useState<ServerPackProgress | null>(null);
  const [error, setError] = useState('');
  const [result, setResult] = useState<ServerPackResult | null>(null);
  const [adding, setAdding] = useState(false);
  const [added, setAdded] = useState<ServerMapsAdded | null>(null);
  const [state, setState] = useState<ServerMap['state'] | null>(null);
  const stop = useRef<AbortController | null>(null);
  const busy = progress !== null || adding;
  const groups = useMemo(() => new Map(STATES.map(([name]) => [name, result?.maps.filter(map => map.state === name) ?? []])), [result]);

  const startAgain = () => {
    if (result) void endServerPack(result.run);
    setResult(null);
    setAdded(null);
    setState(null);
    setError('');
  };
  // The result of the same maps is still there after the window was closed, for other maps it begins anew
  const key = maps.map(({ id }) => id).join('\n');
  useEffect(() => { if (!progress) startAgain(); }, [key]);

  const run = async () => {
    const control = new AbortController();
    stop.current = control;
    startAgain();
    setProgress({ step: 'start', done: 0, total: maps.length });
    try {
      const made = await makeServerPack(maps, { packName, merge }, setProgress, control.signal);
      setResult(made);
      setState(made.maps.some(map => map.state === 'left-out') ? 'left-out' : made.maps.some(map => map.state === 'repaired') ? 'repaired' : 'fine');
    } catch (err) {
      if (!control.signal.aborted) setError(reasonOf(err));
    } finally {
      setProgress(null);
    }
  };

  const addToLibrary = async () => {
    setAdding(true);
    setError('');
    try {
      const { meta, ...answer } = await postJob<ServerMapsAdded & { meta: IndexMetaResponse }>(`/api/server-maps/${result!.run}/library`, {});
      setAdded(answer);
      onMetaUpdated(meta);
    } catch (err) {
      setError(reasonOf(err));
    } finally {
      setAdding(false);
    }
  };

  const backdropProps = useModalDismiss(open, onClose, busy);
  if (!open) return null;

  const count = (name: ServerMap['state']) => groups.get(name)!.length;
  const shown = state ? groups.get(state)! : [], pack = result?.pack, repaired = count('repaired');
  return (
    <div {...backdropProps} aria-label={t('make_ready_for_a_server')} className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-zinc-900 border border-zinc-800 rounded-xl shadow-2xl w-full max-w-2xl max-h-[86vh] flex flex-col overflow-hidden text-xs text-zinc-200">
        <div className="px-5 py-3.5 border-b border-zinc-800 flex items-center justify-between bg-zinc-950/60">
          <h2 className="flex items-center gap-2 text-base font-bold text-zinc-100"><Server className="w-5 h-5 text-violet-400" />{t('make_ready_for_a_server')}</h2>
          <button type="button" onClick={onClose} disabled={busy} aria-label={t('close')} className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer disabled:opacity-40 disabled:cursor-default">
            <X className="w-5 h-5" />
          </button>
        </div>
        <div className="min-h-0 overflow-y-auto p-5 space-y-3">
          {!result && !progress && <>
            <p>{maps.length === 1 ? t('map_name', { name: maps[0].name }) : tp(maps.length, 'maps_4', { n: maps.length.toLocaleString(locale) })}</p>
            <ul className="list-disc space-y-1 pl-5 text-zinc-300">
              <li>{t('sceneries_with_a_wrong_size_in_soldat_1')}</li>
              <li>{t('pictures_that_are_missing_everywhere')}</li>
              <li>{t('file_names_get_the_letter_case_the_map')}</li>
              <li>{t('a_map_the_game_would_not_load_stays_out')}</li>
            </ul>
            <p className="text-zinc-400">{t('everything_happens_on_copies_your_maps')}</p>
            <label className="block">
              <span className="mb-1 block font-medium text-zinc-300">{t('pack_name')}</span>
              <input type="text" value={packName} onChange={(e) => setPackName(e.target.value)} className="w-full rounded border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-zinc-100 focus:border-violet-500 focus:outline-none" />
            </label>
            <label className="flex cursor-pointer items-start gap-2">
              <input type="checkbox" checked={merge} onChange={(e) => setMerge(e.target.checked)} className="mt-0.5 accent-violet-500" />
              <span>{t('merge_the_scenery_layers_too')}
                <span className="block text-zinc-400">{t('helps_maps_with_too_many_sceneries')}</span></span>
            </label>
          </>}
          {progress && <RunProgress text={progressText(progress)} value={progress.step === 'pack' ? 0.95 : 0.9 * progress.done / progress.total} />}
          {error && <RunError>{error}</RunError>}
          {result && <>
            <ResultBox done={pack ? 1 : 0} failed={pack ? 0 : 1} stopped={count('left-out') > 0 || Boolean(pack?.warnings.length)}
              title={pack ? t('the_pack_is_ready_file_size', { file: pack.fileName, size: formatBytes(pack.sizeBytes) }) : t('no_map_can_go_into_the_pack_so_there')}>
              {pack && <div className="flex flex-wrap gap-1.5">
                <FolderButton path={pack.reportPath} />
                {repaired > 0 && !added && <button type="button" disabled={adding} onClick={addToLibrary} title={t('puts_the_repaired_copies_beside_the_maps')} className={BUTTON}>
                  <Library className="w-3.5 h-3.5" /> {adding ? t('adding') : tp(repaired, 'add_repaired_maps_to_the_library', { n: repaired.toLocaleString(locale) })}</button>}
              </div>}
              {pack && pack.warnings.length > 0 && <details><summary className="cursor-pointer text-amber-200">{t('files_of_the_pack')} ({pack.warnings.length})</summary>
                <ul className="mt-1 max-h-32 space-y-0.5 overflow-y-auto break-all">{pack.warnings.map((warning, i) => <li key={i}>{warning}</li>)}</ul></details>}
            </ResultBox>
            {added && <ResultBox done={added.added.length} failed={added.failed.length}
              title={tp(added.added.length, 'repaired_maps_are_in_the_library', { n: added.added.length.toLocaleString(locale) })}>
              {added.failed.length > 0 && <ul className="max-h-32 space-y-0.5 overflow-y-auto break-words">{added.failed.map(({ name, error: reason }) => <li key={name}><b className="font-mono">{name}</b> {reason}</li>)}</ul>}
            </ResultBox>}
            <div role="group" aria-label={t('report')} className="flex flex-wrap gap-1.5">
              {STATES.map(([name, Icon, colour]) => (
                <button key={name} type="button" aria-pressed={state === name} disabled={!count(name)} onClick={() => setState(name)}
                  className={'flex items-center gap-1 rounded border px-2.5 py-1.5 cursor-pointer disabled:opacity-40 disabled:cursor-default ' + (state === name ? 'border-violet-500 bg-violet-500/20 text-violet-100' : 'border-zinc-700 text-zinc-300 hover:bg-zinc-800')}>
                  <Icon className={'w-3.5 h-3.5 ' + colour} />{stateName(name)} ({count(name).toLocaleString(locale)})
                </button>
              ))}
            </div>
            <ul aria-label={state ? stateName(state) : undefined} className="divide-y divide-zinc-800 rounded-lg border border-zinc-800 bg-zinc-950/60">
              {shown.slice(0, SHOWN).map(({ id, name, fileName, done, notes }) => (
                <li key={id} className="space-y-0.5 px-3 py-2 break-words">
                  <div className="font-mono"><b>{name}</b>{fileName && fileName !== name + '.pms' && <span className="text-sky-300"> → {fileName}</span>}</div>
                  {done.map(sentence => <div key={sentence}>{sentence}</div>)}
                  {notes.map(sentence => <div key={sentence} className="text-amber-200">{sentence}</div>)}
                </li>
              ))}
              {shown.length > SHOWN && <li className="px-3 py-2 text-zinc-400">{tp(shown.length - SHOWN, 'and_more_maps_all_of_them_stand', { n: (shown.length - SHOWN).toLocaleString(locale) })}</li>}
            </ul>
          </>}
        </div>
        <div className="flex justify-end gap-2 border-t border-zinc-800 bg-zinc-950/60 px-5 py-3">
          {progress ? <button type="button" onClick={() => stop.current?.abort()} className={BUTTON}>{t('cancel')}</button> : result ? (
            <button type="button" disabled={adding} onClick={startAgain} className={BUTTON}>{t('make_another_pack')}</button>
          ) : (
            <button type="button" disabled={!maps.length || !packName.trim()} onClick={run}
              className="flex items-center gap-1.5 rounded bg-violet-600 px-4 py-2 font-semibold text-white hover:bg-violet-500 cursor-pointer disabled:opacity-40 disabled:cursor-default">
              <Server className="w-4 h-4" />{t('make_the_pack')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
