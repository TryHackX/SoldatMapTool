/** The side "Many at once" of the New map window: orders for the gallery, what it is doing, and the way to its drawings. */
import { useEffect, useRef, useState } from 'react';
import { Images, Loader2, Pause, Play, Sparkles, Trash2 } from 'lucide-react';
import { GALLERY_MOST, MAP_AI_MODE_NAMES, type GalleryDrawing, type GalleryDrawings, type GalleryState, type MapAiDetail, type MapAiLayout, type MapAiLayoutDetail, type MapAiMode, type MapAiStatus } from '@shared/mapgen/api';
import type { IndexMetaResponse } from '@shared/apiTypes';
import { button, field, primary } from '../../components/TrainingMapReview';
import { t, tp, tText } from '../../i18n';
import { binDrawings, clearQueue, emptyGalleryBin, fetchGallery, galleryText, orderDrawings, pauseGallery, setGalleryRoom, useGallery } from '../../utils/gallery';
import { formatBytes, reasonOf } from '../../utils/mapCache';
import { fetchMapAiStatus, mapAiModeChoices } from '../mapAiClient';
import { GalleryScores, GallerySheet, inFilter, type GalleryFilter, type HandOver } from './GallerySheet';
import { BotPathsChoice, detailChoices } from './MapAiDrawings';

const GB = 1024 ** 3;
/** Seconds of a map while nothing was drawn yet that could say it */
const USUAL_SECONDS = 45;

export function DrawingGallery({ unsaved, onSaveFirst, onOpen, onSaved }: {
  unsaved: boolean; onSaveFirst?: () => void;
  onOpen: (what: HandOver) => void;
  onSaved: (meta?: IndexMetaResponse) => void;
}) {
  const state = useGallery();
  const [status, setStatus] = useState<MapAiStatus>();
  const [content, setContent] = useState<GalleryDrawings>();
  const [problem, setProblem] = useState('');
  const [modes, setModes] = useState<MapAiMode[]>([]);
  const [count, setCount] = useState(40);
  const [layout, setLayout] = useState<MapAiLayout>('library');
  const [closeness, setCloseness] = useState<MapAiLayoutDetail>('normal');
  const [detail, setDetail] = useState<MapAiDetail>('normal');
  const [filter, setFilter] = useState<GalleryFilter>();
  const [emptying, setEmptying] = useState(false);
  useEffect(() => {
    const request = new AbortController();
    fetchMapAiStatus(request.signal).then(setStatus, (error) => { if (!request.signal.aborted) setProblem(reasonOf(error)); });
    return () => request.abort();
  }, []);
  // Read again whenever a drawing came or went, but not between two quick words of his: those are shown at once.
  const read = useRef(0);
  useEffect(() => {
    if (state?.change === undefined) return;
    const request = new AbortController(), turn = ++read.current;
    const wait = setTimeout(() => fetchGallery(request.signal).then((next) => { if (turn === read.current) setContent(next); }, (error) => { if (!request.signal.aborted) setProblem(reasonOf(error)); }), content ? 400 : 0);
    return () => { clearTimeout(wait); request.abort(); };
  }, [state?.change]);
  const run = (work: Promise<unknown>) => { setProblem(''); work.catch((error) => setProblem(reasonOf(error))); };
  const change = (ids: string[], patch: Partial<GalleryDrawing>) => {
    read.current++;
    setContent((now) => now && { ...now, drawings: now.drawings.map((d) => (ids.includes(d.id) ? { ...d, ...patch } : d)) });
  };

  const choices = mapAiModeChoices(status?.model), drawings = content?.drawings ?? [];
  const number = (which: GalleryFilter) => drawings.filter((d) => inFilter(d, which));
  const all = number('all').length, unrated = number('unrated'), bin = number('bin').length;
  const valid = Number.isInteger(count) && count >= 1 && count <= GALLERY_MOST && modes.length > 0;
  const seconds = drawings.length ? drawings.slice(0, 40).reduce((sum, d) => sum + d.seconds, 0) / Math.min(40, drawings.length) : USUAL_SECONDS;
  const minutes = Math.max(1, Math.round(count * seconds / 60));
  const time = minutes < 90 ? tp(minutes, 'about {n} minute', 'about {n} minutes') : tp(Math.round(minutes / 60), 'about {n} hour', 'about {n} hours');
  const left = state ? state.total - state.done : 0;

  return <div className="grid gap-4 text-zinc-300 lg:grid-cols-[300px_minmax(0,1fr)]">
    <section aria-label={t('Draw many maps')} className="space-y-3">
      <p className="leading-relaxed text-zinc-400">{t('The Map AI draws one map after another while you do something else. You look through them later and give stars.')}</p>
      {!status ? !problem && <p role="status">{t('Checking the Map AI…')}</p> : !choices.length ? <p className="text-amber-200">{t('The Map AI has not been trained yet. Train it under Settings → AI training.')}</p> : <>
        <fieldset className="space-y-1">
          <legend className="font-semibold">{t('Game modes, drawn in turn')}</legend>
          <div className="flex flex-wrap gap-1">{choices.map(({ mode, few }) => {
            const on = modes.includes(mode);
            return <button key={mode} type="button" aria-pressed={on} title={few ? t('Few examples of this mode, so the maps come out rougher.') : undefined}
              onClick={() => setModes(on ? modes.filter((one) => one !== mode) : [...modes, mode])}
              className={'rounded-md px-2 py-1 ' + (on ? 'bg-cyan-500/15 font-semibold text-cyan-200 ring-1 ring-cyan-500/40' : 'bg-zinc-950 text-zinc-300 hover:bg-zinc-800')}>{tText(MAP_AI_MODE_NAMES[mode])}</button>;
          })}</div>
        </fieldset>
        <label className="block space-y-1"><span className="font-semibold">{t('Number of maps')}</span>
          <input type="number" min={1} max={GALLERY_MOST} value={Number.isFinite(count) ? count : ''} onChange={(e) => setCount(e.target.valueAsNumber)} className={field + ' w-full'}/></label>
        <label className="block space-y-1"><span className="font-semibold">{t('Base the layout on')}</span>
          <select value={layout} onChange={(e) => setLayout(e.target.value as MapAiLayout)} className={field + ' w-full'}>
            <option value="library">{t('A map you rated highly')}</option><option value="free">{t('Nothing')}</option></select></label>
        {layout === 'library' && <label className="block space-y-1"><span className="font-semibold">{t('How closely to follow it')}</span>
          <select value={closeness} onChange={(e) => setCloseness(e.target.value as MapAiLayoutDetail)} className={field + ' w-full'}>
            <option value="loose">{t('loosely')}</option><option value="normal">{t('moderately')}</option><option value="close">{t('closely')}</option></select></label>}
        <label className="block space-y-1"><span className="font-semibold">{t('Polygon detail')}</span>
          <select value={detail} onChange={(e) => setDetail(e.target.value as MapAiDetail)} className={field + ' w-full'}>
            {detailChoices().map(([level, name]) => <option key={level} value={level}>{name}</option>)}</select></label>
        <BotPathsChoice/>
        <button type="button" disabled={!valid} className={primary + ' w-full py-2'}
          onClick={() => run(orderDrawings({ modes, count, layout, ...(layout === 'library' ? { layoutDetail: closeness } : {}), detail }))}><Sparkles size={14}/>
          {Number.isInteger(count) ? tp(count, 'Draw {n} map', 'Draw {n} maps') : t('Draw')}</button>
        <p className="text-[11px] text-zinc-500">{!modes.length ? t('Choose at least one game mode.') : valid ? t('This takes {time}. The computer must not go to sleep.', { time }) : t('From 1 to {n} maps at a time.', { n: GALLERY_MOST })}</p>
      </>}
    </section>
    <div className="min-w-0 space-y-3">
      {problem && <p role="alert" className="text-red-300">{problem}</p>}
      {state && state.total > 0 && <section aria-label={t('What the gallery is doing')} className="space-y-2 rounded-lg border border-zinc-700 bg-zinc-950/40 p-3">
        <div className="flex flex-wrap items-center gap-2">
          {state.now && !state.paused && <Loader2 size={14} className="animate-spin text-cyan-300"/>}
          <strong className="text-zinc-100">{t('{done} of {total} maps drawn', { done: state.done, total: state.total })}</strong>
          <span role="status" className={state.problem || state.hold ? 'text-amber-200' : 'text-zinc-400'}>{galleryText(state)}</span>
          <span className="ml-auto flex gap-2">
            <button type="button" className={button} title={state.paused ? undefined : t('The map that is being drawn is finished first')} onClick={() => run(pauseGallery(!state.paused))}>{state.paused ? <><Play size={13}/>{t('Go on')}</> : <><Pause size={13}/>{t('Pause')}</>}</button>
            <button type="button" className={button} onClick={() => run(clearQueue())}>{tp(left, 'Do not draw the {n} left', 'Do not draw the {n} left')}</button>
          </span>
        </div>
        <div className="h-1.5 overflow-hidden rounded-full bg-zinc-800" role="progressbar" aria-label={t('Progress')} aria-valuemin={0} aria-valuemax={state.total} aria-valuenow={state.done}>
          <div className="h-full rounded-full bg-cyan-400" style={{ width: 100 * state.done / state.total + '%' }}/></div>
      </section>}
      <section className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={primary + ' py-2'} disabled={!all} onClick={() => setFilter(unrated.length ? 'unrated' : 'all')}><Images size={14}/>
            {unrated.length ? tp(unrated.length, 'Rate {n} drawing', 'Rate {n} drawings') : t('Look at the drawings')}</button>
          {all > unrated.length && unrated.length > 0 && <button type="button" className={button} onClick={() => setFilter('all')}>{tp(all, 'All ({n})', 'All ({n})')}</button>}
          {unrated.length > 0 && <button type="button" className={button} title={t('Drawings with stars stay.')}
            onClick={() => { const ids = unrated.map((d) => d.id); change(ids, { deleted: new Date().toISOString() }); run(binDrawings(ids, true)); }}><Trash2 size={13}/>{t('Throw out all without stars')}</button>}
          {bin > 0 && <button type="button" className={button} onClick={() => setFilter('bin')}>{tp(bin, 'In the bin ({n})', 'In the bin ({n})')}</button>}
          {bin > 0 && (emptying ? <span role="alert" className="flex items-center gap-2 text-amber-200">{tp(bin, 'Delete {n} drawing for good?', 'Delete {n} drawings for good?')}
            <button type="button" className={button + ' border-red-400/50 text-red-200'} onClick={() => { setEmptying(false); run(emptyGalleryBin()); }}>{t('Delete for good')}</button>
            <button type="button" className={button} onClick={() => setEmptying(false)}>{t('Cancel')}</button></span>
            : <button type="button" className={button} onClick={() => setEmptying(true)}>{t('Empty the bin')}</button>)}
        </div>
        {!all && content && !state?.total && <p className="text-zinc-500">{t('Nothing is drawn yet. Choose modes and a number on the left.')}</p>}
        {state && <RoomLine state={state} onSet={(gb) => run(setGalleryRoom(gb))}/>}
        <p className="text-[11px] text-zinc-500">{t('Drawings stay here until you throw them out and empty the bin. No training learns from them.')}</p>
      </section>
      <GalleryScores scores={content?.scores ?? []}/>
    </div>
    {filter && content && <GallerySheet drawings={drawings} scores={content.scores} filter={filter} onFilter={setFilter} change={change} onClose={() => setFilter(undefined)}
      onOpen={onOpen} unsaved={unsaved} onSaveFirst={onSaveFirst} onSaved={onSaved}/>}
  </div>;
}

/** How much space the drawings take, and how much they may */
function RoomLine({ state, onSet }: { state: GalleryState; onSet: (gb: number) => void }) {
  const most = Math.round(10 * state.most / GB) / 10;
  const [typed, setTyped] = useState(most);
  useEffect(() => setTyped(most), [most]);
  const send = () => { if (typed >= .1 && typed <= 1000) { if (typed !== most) onSet(typed); } else setTyped(most); };
  return <label className="flex flex-wrap items-center gap-1.5 text-zinc-400">{t('The drawings take {size}. They may take, in GB:', { size: formatBytes(state.bytes) })}
    <input type="number" min={.5} step={.5} value={Number.isFinite(typed) ? typed : ''} onChange={(e) => setTyped(e.target.valueAsNumber)} onBlur={send}
      onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); send(); } }} className={field + ' w-20 py-1'}/></label>;
}
