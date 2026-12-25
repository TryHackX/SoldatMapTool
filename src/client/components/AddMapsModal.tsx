import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, FolderOpen, List, Loader2, PackagePlus, Undo2, X } from 'lucide-react';
import type { LibraryRestoreResult, LibraryUndo } from '@shared/apiTypes';
import type { AddedPack, LeftOutMap, NewMap, NewMapsReading } from '@shared/newMaps';
import { locale, t, tp, tText } from '../i18n';
import { fetchAndParseMap, openPathInExplorer, reasonOf } from '../utils/mapCache';
import { addMaps, endPack, isCopyOfOwn, isPackFile, packsOfLate, packState, sendPack, type AddedMaps } from '../utils/newMaps';
import { useModalDismiss } from '../utils/useModalDismiss';
import { useDrawnPicture } from '../utils/useMapThumbnail';
import { NewMapCompare } from './NewMapCompare';
import { ResultBox } from './ResultBox';
import { RunError } from './ScreenshotParts';
import { undoneText } from './UndoBar';

const PAGE = 60;
const LOOK_MS = 300;
const number = (n: number) => n.toLocaleString(locale);
const BUTTON = 'px-2.5 py-1.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-100 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40 disabled:cursor-default';

/** Why maps are left out, in the order in which the window says it */
const REASONS: Array<[LeftOutMap['why'], (n: number) => string]> = [
  ['library', (n) => tp(n, 'you_have_already', { n: number(n) })],
  ['deleted', (n) => tp(n, 'you_deleted', { n: number(n) })],
  ['excluded', (n) => tp(n, 'copies_of_maps_you_excluded', { n: number(n) })],
  ['broken', (n) => tp(n, 'the_game_cannot_load', { n: number(n) })],
];

function Picture({ id }: { id: string }) {
  const url = useDrawnPicture(id, () => fetchAndParseMap(id));
  return url ? <img alt="" className="h-full w-full object-contain" src={url}/> : <>{url === undefined ? t('no_preview') : '…'}</>;
}
/** Drawn once the card comes into sight */
function PictureInSight({ id }: { id: string }) {
  const box = useRef<HTMLSpanElement>(null), [seen, setSeen] = useState(false);
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => setSeen(entry.isIntersecting), { rootMargin: '150px' });
    observer.observe(box.current!);
    return () => observer.disconnect();
  }, []);
  return <span ref={box} className="flex aspect-video w-full items-center justify-center overflow-hidden rounded border border-zinc-700 bg-zinc-950 text-[10px] text-zinc-500">{seen && <Picture id={id}/>}</span>;
}

function Card({ map, chosen, disabled, onChoose, onOpen }: { map: NewMap; chosen: boolean; disabled: boolean; onChoose: (on: boolean) => void; onOpen: () => void }) {
  const { id, name, inPack, like, missing, renamed, doubtful } = map;
  return <li className={'min-w-0 space-y-1 rounded-lg border p-2 ' + (chosen ? 'border-emerald-500/50 bg-emerald-950/20' : 'border-zinc-800 bg-zinc-950/40')}>
    <button type="button" onClick={onOpen} aria-label={t('look_at_name', { name })} title={like ? t('shows_it_beside_name_of_your_library', { name: like.name }) : t('shows_it_large')} className="block w-full cursor-pointer"><PictureInSight id={id}/></button>
    <label className="flex cursor-pointer items-center gap-1.5">
      <input type="checkbox" className="accent-emerald-500" checked={chosen} disabled={disabled} onChange={(e) => onChoose(e.target.checked)}/>
      <span className="min-w-0 truncate font-semibold text-zinc-100" title={name}>{name}</span>
    </label>
    {inPack && <p className="text-zinc-400">{t('called_name_in_the_pack', { name: inPack })}</p>}
    {like && <p className={isCopyOfOwn(map) ? 'text-amber-200' : 'text-sky-200'}>{isCopyOfOwn(map) ? t('copy_of_name_percent', { name: like.name, percent: Math.floor(like.score * 100) })
      : t('like_name_percent', { name: like.name, percent: Math.floor(like.score * 100) })}</p>}
    {missing.length > 0 && <p className="text-amber-300" title={missing.join(', ')}>{tp(missing.length, 'pictures_are_missing', { n: number(missing.length) })}</p>}
    {renamed > 0 && <p className="text-zinc-400" title={t('the_game_has_other_pictures_under_these')}>{tp(renamed, 'pictures_get_new_names', { n: number(renamed) })}</p>}
    {doubtful && <p className="flex items-center gap-1 text-amber-300"><AlertTriangle className="h-3 w-3 shrink-0"/>{t('the_game_may_not_load_it')}</p>}
  </li>;
}

/** The packs of the last 30 days, each with the way back, which stays after the page was loaded again */
function AddedLately({ undone, onTakeBack }: { undone: number; onTakeBack: (undo: LibraryUndo) => Promise<LibraryRestoreResult> }) {
  const [packs, setPacks] = useState<AddedPack[]>([]), [asked, setAsked] = useState(''), [busy, setBusy] = useState(false);
  const [said, setSaid] = useState(''), [problem, setProblem] = useState('');
  useEffect(() => {
    const controller = new AbortController(), { signal } = controller;
    packsOfLate(signal).then(setPacks).catch((err) => { if (!signal.aborted) setProblem(reasonOf(err)); });
    return () => controller.abort();
  }, [undone]);
  const takeBack = async (added: string) => {
    setBusy(true);
    setSaid('');
    setProblem('');
    try {
      const result = await onTakeBack({ added });
      setProblem(result.failed.map(({ name, error }) => `${name}: ${error}`).join('\n'));
      setSaid(undoneText(result, { added }));
      if (!result.failed.length) setPacks((now) => now.filter(({ folder }) => folder !== added));
    } catch (err) {
      setProblem(reasonOf(err));
    } finally {
      setBusy(false);
      setAsked('');
    }
  };
  if (!packs.length && !said && !problem) return null;
  return <section aria-label={t('added_in_the_last_30_days')} className="space-y-1.5">
    <h3 className="font-semibold text-zinc-300">{t('added_in_the_last_30_days')}</h3>
    {said && <p role="status" className="text-emerald-300">{said}</p>}
    {problem && <RunError>{problem}</RunError>}
    <ul className="space-y-1">{packs.map(({ folder, name, at, maps, unfinished, takingBack }) => <li key={folder} className="flex flex-wrap items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-950/40 px-3 py-2">
      <span className="min-w-0 flex-1 break-words"><b className="text-zinc-100">{name}</b> · {new Date(at).toLocaleDateString(locale)} · {tp(maps, 'maps_4', { n: number(maps) })}
        {(unfinished || takingBack) && <span className="text-amber-300"> · {t(takingBack ? 'taking_it_back_was_not_finished' : 'the_adding_was_not_finished')}</span>}</span>
      {asked === folder ? <>
        <span className="basis-full text-amber-200">{t('the_maps_of_this_pack_and_their_pictures')}</span>
        <button type="button" disabled={busy} className={BUTTON} onClick={() => void takeBack(folder)}>{busy ? <Loader2 className="h-3.5 w-3.5 animate-spin"/> : <Undo2 className="h-3.5 w-3.5"/>}{t('remove_them')}</button>
        <button type="button" disabled={busy} className={BUTTON} onClick={() => setAsked('')}>{t('cancel')}</button>
      </> : <button type="button" disabled={busy} className={BUTTON} onClick={() => setAsked(folder)} aria-label={t('take_back_name', { name })}><Undo2 className="h-3.5 w-3.5"/>{t('take_back')}</button>}
    </li>)}</ul>
  </section>;
}

/**
 * Maps of a downloaded pack: dropped or chosen, read, looked at, and those he ticks are added. The library has none of them; what
 * he has, deleted or excluded is only counted. Closed and opened again the window still has the pack.
 */
export function AddMapsModal({ open, files, undone, onClose, onAdded, onTakeBack, onShow }: {
  open: boolean;
  /** Files dropped on the page, a new list each time */
  files: File[];
  /** Counts what was undone in the bar at the bottom edge */
  undone: number;
  onClose: () => void;
  onAdded: (result: AddedMaps) => void;
  onTakeBack: (undo: LibraryUndo) => Promise<LibraryRestoreResult>;
  /** Shows these maps in the list */
  onShow: (ids: string[]) => void;
}) {
  const [sending, setSending] = useState<{ name: string; i: number; n: number } | null>(null);
  const [pack, setPack] = useState<NewMapsReading | null>(null);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [shown, setShown] = useState(PAGE);
  const [look, setLook] = useState('');
  const [adding, setAdding] = useState(false);
  const [result, setResult] = useState<AddedMaps | null>(null);
  const [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null), job = useRef<AbortController | null>(null);
  const reading = !!sending || (!!pack && !['ready', 'failed'].includes(pack.step));

  /** Gives up what is open */
  const leave = () => {
    job.current?.abort();
    if (pack) void endPack(pack.id);
    setSending(null);
    setPack(null);
    setResult(null);
    setLook('');
    setError('');
    setShown(PAGE);
  };
  const take = async (all: File[]) => {
    if (adding) return;
    const packs = all.filter(isPackFile);
    if (!packs.length) {
      setError(t('this_is_no_pack_of_maps_choose_a_zip_rar'));
      return;
    }
    leave();
    const { signal } = job.current = new AbortController();
    try {
      setPack(await sendPack(packs, (name, i) => { if (!signal.aborted) setSending({ name, i, n: packs.length }); }, signal));
    } catch (err) {
      if (!signal.aborted) setError(reasonOf(err));
    } finally {
      if (!signal.aborted) setSending(null);
    }
  };
  useEffect(() => { if (files.length) void take(files); }, [files]);

  const waiting = pack && !['ready', 'failed'].includes(pack.step) ? pack : null;
  useEffect(() => {
    if (!waiting) return;
    const { signal } = job.current!, timer = setTimeout(() => {
      packState(waiting.id, signal).then((now) => {
        if (signal.aborted) return;
        setPack(now);
        if (now.step === 'ready') setChosen(new Set(now.maps.filter((map) => !isCopyOfOwn(map) && !map.doubtful).map(({ id }) => id)));
      }).catch((err) => { if (!signal.aborted) { setPack(null); setError(reasonOf(err)); } });
    }, LOOK_MS);
    return () => clearTimeout(timer);
  }, [waiting]);
  // What was added can be taken back in the bar at the bottom edge: then these maps can be chosen again
  const seen = useRef(undone);
  useEffect(() => {
    if (seen.current === undone) return;
    seen.current = undone;
    if (!pack || !result) return;
    packState(pack.id).then((now) => { setPack(now); setResult(null); }).catch(() => setPack(null));
  }, [undone]);

  const maps = pack?.step === 'ready' ? pack.maps.filter((map) => !map.added) : [], ticked = maps.filter(({ id }) => chosen.has(id));
  const choose = (ids: string[], on: boolean) => setChosen((now) => { const next = new Set(now); for (const id of ids) if (on) next.add(id); else next.delete(id); return next; });
  const add = async () => {
    setAdding(true);
    setError('');
    try {
      const added = await addMaps(pack!.id, ticked.map(({ id }) => id)), there = new Set(added.added.map(({ from }) => from));
      setPack({ ...pack!, maps: pack!.maps.map((map) => (there.has(map.id) ? { ...map, added: true } : map)) });
      setResult(added);
      onAdded(added);
    } catch (err) {
      setError(reasonOf(err));
    } finally {
      setAdding(false);
    }
  };

  const backdrop = useModalDismiss(open, onClose, adding);
  if (!open) return null;

  const groups = [[t('new_maps'), maps.filter((map) => !isCopyOfOwn(map))], [t('copies_of_maps_you_have'), maps.filter(isCopyOfOwn)]] as const;
  const leftOut = pack?.step === 'ready' ? REASONS.map(([why, text]) => ({ why, text, maps: pack.leftOut.filter((map) => map.why === why) })).filter((one) => one.maps.length) : [];
  let room = shown;
  return <div {...backdrop} aria-label={t('add_maps')} className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
    <div className="flex max-h-[90vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900 text-xs text-zinc-200 shadow-2xl">
      <div className="flex items-center justify-between border-b border-zinc-800 bg-zinc-950/60 px-5 py-3.5">
        <h2 className="flex items-center gap-2 text-base font-bold text-zinc-100"><PackagePlus className="h-5 w-5 text-emerald-400"/>{t('add_maps_from_a_zip_rar_or_7z')}</h2>
        <button type="button" onClick={onClose} disabled={adding} aria-label={t('close')} className="cursor-pointer rounded-lg p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 disabled:cursor-default disabled:opacity-40"><X className="h-5 w-5"/></button>
      </div>
      <div className="min-h-0 space-y-3 overflow-y-auto p-5">
        <input ref={input} type="file" multiple hidden accept=".zip,.smap,.rar,.7z,.pms,.bmp,.png,.jpg,.jpeg,.gif,.tga" aria-label={t('choose_files')}
          onChange={(e) => { void take([...e.target.files ?? []]); e.target.value = ''; }}/>
        {!reading && !pack && <button type="button" onClick={() => input.current?.click()}
          className="flex w-full cursor-pointer flex-col items-center gap-2 rounded-xl border-2 border-dashed border-zinc-700 px-4 py-10 text-zinc-300 hover:border-emerald-500/60 hover:text-zinc-100">
          <PackagePlus className="h-8 w-8 text-emerald-400"/>
          <span className="text-sm font-semibold">{t('drop_a_downloaded_pack_here_or_click')}</span>
          <span className="max-w-lg text-center text-zinc-400">{t('you_see_only_the_maps_you_do_not')}</span>
        </button>}
        {!reading && !pack && <AddedLately undone={undone} onTakeBack={onTakeBack}/>}
        {error && <RunError>{error}</RunError>}
        {pack?.step === 'failed' && <RunError>{tText(pack.error ?? '')}</RunError>}
        {reading && <p role="status" className="flex items-center gap-2">
          <Loader2 className="h-4 w-4 shrink-0 animate-spin text-emerald-400"/>
          {sending ? sending.n > 1 ? t('copying_name_i_of', { name: sending.name, i: sending.i + 1, n: sending.n }) : t('copying_name', { name: sending.name })
            : pack?.step === 'comparing' ? t('looking_for_the_maps_you_already_have') : tp(pack?.files ?? 0, 'unpacking_files', { n: number(pack?.files ?? 0) })}
          <button type="button" onClick={leave} className={BUTTON}>{t('cancel')}</button>
        </p>}
        {result && <ResultBox done={result.added.length} failed={result.failed.length} title={tp(result.added.length, 'maps_were_added', { n: number(result.added.length) })}>
          {result.failed.length > 0 && <ul className="max-h-32 space-y-0.5 overflow-y-auto break-words">{result.failed.map(({ name, error: reason }) => <li key={name}><b className="font-mono">{name}</b> {reason}</li>)}</ul>}
          <div className="flex flex-wrap gap-1.5">
            {result.added.length > 0 && <button type="button" className={BUTTON} title={t('ticks_the_new_maps_and_shows_only')} onClick={() => onShow(result.added.map(({ id }) => id))}><List className="h-3.5 w-3.5"/>{t('show_them_in_the_list')}</button>}
            {result.files.length > 0 && <button type="button" className={BUTTON} onClick={() => openPathInExplorer(result.files.at(-1)!)}><FolderOpen className="h-3.5 w-3.5"/>{t('show_folder')}</button>}
          </div>
          {result.files.length > 0 && <details><summary className="cursor-pointer text-zinc-300">{tp(result.files.length, 'files_were_written', { n: number(result.files.length) })}</summary>
            <ul className="mt-1 max-h-40 space-y-0.5 overflow-y-auto break-all font-mono text-zinc-400">{result.files.map((file) => <li key={file}>{file}</li>)}</ul></details>}
        </ResultBox>}
        {pack?.step === 'ready' && !maps.length && !result && <p className="text-sm">{pack.leftOut.length ? t('there_is_no_new_map_in_this_pack') : t('there_are_no_maps_in_this_pack')}</p>}
        {leftOut.length > 0 && <details className="rounded-lg border border-zinc-800 bg-zinc-950/40 px-3 py-2">
          <summary className="cursor-pointer text-zinc-300">{t('left_out')}: {leftOut.map(({ text, maps: some }) => text(some.length)).join(', ')}</summary>
          <div className="mt-2 max-h-60 space-y-2 overflow-y-auto">{leftOut.map(({ why, text, maps: some }) => <div key={why}><p className="font-semibold text-zinc-300">{text(some.length)}</p>
            <ul className="space-y-0.5 text-zinc-400">{some.map(({ name, as, reason }, i) => <li key={i} className="break-words">{name}{as && <span className="text-zinc-500"> · {t('in_the_library_as_name', { name: as })}</span>}{reason && <span className="text-zinc-500"> · {tText(reason)}</span>}</li>)}</ul></div>)}</div>
        </details>}
        {pack?.step === 'ready' && pack.unread.length > 0 && <details open={!pack.maps.length} className="rounded-lg border border-amber-500/40 bg-amber-950/30 px-3 py-2">
          <summary className="cursor-pointer text-amber-200">{tp(pack.unread.length, 'parts_of_the_pack_could_not_be_read', { n: number(pack.unread.length) })}</summary>
          <ul className="mt-1 max-h-40 space-y-0.5 overflow-y-auto break-words">{pack.unread.map(({ path, reason }, i) => <li key={i}><b className="font-mono">{path}</b> {reason}</li>)}</ul>
        </details>}
        {groups.map(([title, all]) => {
          const some = all.slice(0, Math.max(0, room)), on = all.filter(({ id }) => chosen.has(id)).length;
          room -= all.length;
          return some.length > 0 && <section key={title} aria-label={title} className="space-y-2">
            <label className="flex w-fit cursor-pointer items-center gap-2 text-sm font-semibold text-zinc-100">
              <input type="checkbox" className="accent-emerald-500" checked={on === all.length} disabled={adding} ref={(box) => { if (box) box.indeterminate = on > 0 && on < all.length; }}
                onChange={(e) => choose(all.map(({ id }) => id), e.target.checked)}/>{title} ({number(all.length)})
            </label>
            <ul className="grid grid-cols-[repeat(auto-fill,minmax(12rem,1fr))] gap-2">
              {some.map((map) => <Card key={map.id} map={map} chosen={chosen.has(map.id)} disabled={adding} onChoose={(yes) => choose([map.id], yes)} onOpen={() => setLook(map.id)}/>)}
            </ul>
          </section>;
        })}
        {shown < maps.length && <button type="button" className={BUTTON} onClick={() => setShown((n) => n + PAGE)}>{t('show_more_left', { n: number(maps.length - shown) })}</button>}
      </div>
      {pack && !reading && <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-800 bg-zinc-950/60 px-5 py-3">
        <button type="button" className={BUTTON} disabled={adding} onClick={() => { leave(); input.current?.click(); }}>{t('another_pack')}</button>
        {maps.length > 0 && <button type="button" disabled={!ticked.length || adding} onClick={() => void add()}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 font-semibold text-white hover:bg-emerald-500 disabled:cursor-default disabled:opacity-40">
          {adding ? <Loader2 className="h-4 w-4 animate-spin"/> : <PackagePlus className="h-4 w-4"/>}{tp(ticked.length, 'add_maps_2', { n: number(ticked.length) })}</button>}
      </div>}
    </div>
    {look && maps.some(({ id }) => id === look) && <NewMapCompare pack={pack!.id} maps={maps} open={look} onOpen={setLook} chosen={chosen} onChoose={(id, on) => choose([id], on)} onClose={() => setLook('')}/>}
  </div>;
}
