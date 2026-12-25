/** The side "Many at once" of the New map window: orders for the gallery, what it is doing, and the way to its drawings. */
import { useEffect, useRef, useState } from 'react';
import { Images, Loader2, Pause, Play, Sparkles, Trash2 } from 'lucide-react';
import { GALLERY_MOST, MAP_AI_MODE_NAMES, type GalleryDrawing, type GalleryDrawings, type GalleryState, type MapAiDetail, type MapAiLayout, type MapAiLayoutDetail, type MapAiMode, type MapAiStatus } from '@shared/mapgen/api';
import type { IndexMetaResponse } from '@shared/apiTypes';
import { button, field, primary } from '../../components/TrainingMapReview';
import { t, tp } from '../../i18n';
import { binDrawings, clearQueue, emptyGalleryBin, fetchGallery, galleryText, orderDrawings, pauseGallery, setGalleryRoom, useGallery } from '../../utils/gallery';
import { formatBytes, reasonOf } from '../../utils/mapCache';
import { fetchMapAiStatus, mapAiModeChoices } from '../mapAiClient';
import { GalleryScores, GallerySheet, inFilter, type GalleryFilter, type HandOver } from './GallerySheet';
import { BotPathsChoice, detailChoices } from './MapAiDrawings';

const GB = 1024 ** 3;
/** Seconds of a map while nothing was drawn yet that could say it */
const USUAL_SECONDS = 45;

export function DrawingGallery({ unsaved, mapOpen, onSaveFirst, onOpen, onSaved }: {
  unsaved: boolean; mapOpen: boolean; onSaveFirst?: () => void;
  onOpen: (what: HandOver) => void | Promise<void>;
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
  const time = minutes < 90 ? tp(minutes, 'about_minutes') : tp(Math.round(minutes / 60), 'about_hours');
  const left = state ? state.total - state.done : 0;

  return <div className="grid gap-4 text-zinc-300 lg:grid-cols-[300px_minmax(0,1fr)]">
    <section aria-label={t('draw_many_maps')} className="space-y-3">
      <p className="leading-relaxed text-zinc-400">{t('the_map_ai_draws_one_map_after_another')}</p>
      {!status ? !problem && <p role="status">{t('checking_the_map_ai')}</p> : !choices.length ? <p className="text-amber-200">{t('the_map_ai_has_not_been_trained_yet')}</p> : <>
        <fieldset className="space-y-1">
          <legend className="font-semibold">{t('game_modes_drawn_in_turn')}</legend>
          <div className="flex flex-wrap gap-1">{choices.map(({ mode, few }) => {
            const on = modes.includes(mode);
            return <button key={mode} type="button" aria-pressed={on} title={few ? t('few_examples_of_this_mode_so_the_maps') : undefined}
              onClick={() => setModes(on ? modes.filter((one) => one !== mode) : [...modes, mode])}
              className={'rounded-md px-2 py-1 ' + (on ? 'bg-cyan-500/15 font-semibold text-cyan-200 ring-1 ring-cyan-500/40' : 'bg-zinc-950 text-zinc-300 hover:bg-zinc-800')}>{t(MAP_AI_MODE_NAMES[mode])}</button>;
          })}</div>
        </fieldset>
        <label className="block space-y-1"><span className="font-semibold">{t('number_of_maps')}</span>
          <input type="number" min={1} max={GALLERY_MOST} value={Number.isFinite(count) ? count : ''} onChange={(e) => setCount(e.target.valueAsNumber)} className={field + ' w-full'}/></label>
        <label className="block space-y-1"><span className="font-semibold">{t('base_the_layout_on')}</span>
          <select value={layout} onChange={(e) => setLayout(e.target.value as MapAiLayout)} className={field + ' w-full'}>
            <option value="library">{t('a_map_you_rated_highly')}</option><option value="free">{t('nothing')}</option></select></label>
        {layout === 'library' && <label className="block space-y-1"><span className="font-semibold">{t('how_closely_to_follow_it')}</span>
          <select value={closeness} onChange={(e) => setCloseness(e.target.value as MapAiLayoutDetail)} className={field + ' w-full'}>
            <option value="loose">{t('loosely')}</option><option value="normal">{t('moderately')}</option><option value="close">{t('closely')}</option></select></label>}
        <label className="block space-y-1"><span className="font-semibold">{t('polygon_detail')}</span>
          <select value={detail} onChange={(e) => setDetail(e.target.value as MapAiDetail)} className={field + ' w-full'}>
            {detailChoices().map(([level, name]) => <option key={level} value={level}>{name}</option>)}</select></label>
        <BotPathsChoice/>
        <button type="button" disabled={!valid} className={primary + ' w-full py-2'}
          onClick={() => run(orderDrawings({ modes, count, layout, ...(layout === 'library' ? { layoutDetail: closeness } : {}), detail }))}><Sparkles size={14}/>
          {Number.isInteger(count) ? tp(count, 'draw_maps') : t('draw')}</button>
        <p className="text-[11px] text-zinc-500">{!modes.length ? t('choose_at_least_one_game_mode') : valid ? t('this_takes_time_the_computer_must_not_go', { time }) : t('from_1_to_maps_at_a_time', { n: GALLERY_MOST })}</p>
      </>}
    </section>
    <div className="min-w-0 space-y-3">
      {problem && <p role="alert" className="text-red-300">{problem}</p>}
      {state && state.total > 0 && <section aria-label={t('what_the_gallery_is_doing')} className="space-y-2 rounded-lg border border-zinc-700 bg-zinc-950/40 p-3">
        <div className="flex flex-wrap items-center gap-2">
          {state.now && !state.paused && <Loader2 size={14} className="animate-spin text-cyan-300"/>}
          <strong className="text-zinc-100">{t('done_of_total_maps_drawn', { done: state.done, total: state.total })}</strong>
          <span role="status" className={state.problem || state.hold ? 'text-amber-200' : 'text-zinc-400'}>{galleryText(state)}</span>
          <span className="ml-auto flex gap-2">
            <button type="button" className={button} title={state.paused ? undefined : t('the_map_that_is_being_drawn_is_finished')} onClick={() => run(pauseGallery(!state.paused))}>{state.paused ? <><Play size={13}/>{t('go_on')}</> : <><Pause size={13}/>{t('pause')}</>}</button>
            <button type="button" className={button} onClick={() => run(clearQueue())}>{tp(left, 'do_not_draw_the_left')}</button>
          </span>
        </div>
        <div className="h-1.5 overflow-hidden rounded-full bg-zinc-800" role="progressbar" aria-label={t('progress')} aria-valuemin={0} aria-valuemax={state.total} aria-valuenow={state.done}>
          <div className="h-full rounded-full bg-cyan-400" style={{ width: 100 * state.done / state.total + '%' }}/></div>
      </section>}
      <section className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={primary + ' py-2'} disabled={!all} onClick={() => setFilter(unrated.length ? 'unrated' : 'all')}><Images size={14}/>
            {unrated.length ? tp(unrated.length, 'rate_drawings') : t('look_at_the_drawings')}</button>
          {all > unrated.length && unrated.length > 0 && <button type="button" className={button} onClick={() => setFilter('all')}>{tp(all, 'all_2')}</button>}
          {unrated.length > 0 && <button type="button" className={button} title={t('drawings_with_stars_stay')}
            onClick={() => { const ids = unrated.map((d) => d.id); change(ids, { deleted: new Date().toISOString() }); run(binDrawings(ids, true)); }}><Trash2 size={13}/>{t('throw_out_all_without_stars')}</button>}
          {bin > 0 && <button type="button" className={button} onClick={() => setFilter('bin')}>{tp(bin, 'in_the_bin_2')}</button>}
          {bin > 0 && (emptying ? <span role="alert" className="flex items-center gap-2 text-amber-200">{tp(bin, 'delete_drawings_for_good')}
            <button type="button" className={button + ' border-red-400/50 text-red-200'} onClick={() => { setEmptying(false); run(emptyGalleryBin()); }}>{t('delete_for_good')}</button>
            <button type="button" className={button} onClick={() => setEmptying(false)}>{t('cancel')}</button></span>
            : <button type="button" className={button} onClick={() => setEmptying(true)}>{t('empty_the_bin')}</button>)}
        </div>
        {!all && content && !state?.total && <p className="text-zinc-500">{t('nothing_is_drawn_yet_choose_modes')}</p>}
        {state && <RoomLine state={state} onSet={(gb) => run(setGalleryRoom(gb))}/>}
        <p className="text-[11px] text-zinc-500">{t('drawings_stay_here_until_you_throw_them')}</p>
      </section>
      <GalleryScores scores={content?.scores ?? []}/>
    </div>
    {filter && content && <GallerySheet drawings={drawings} scores={content.scores} filter={filter} onFilter={setFilter} change={change} onClose={() => setFilter(undefined)}
      onOpen={onOpen} unsaved={unsaved} mapOpen={mapOpen} onSaveFirst={onSaveFirst} onSaved={onSaved}/>}
  </div>;
}

/** How much space the drawings take, and how much they may */
function RoomLine({ state, onSet }: { state: GalleryState; onSet: (gb: number) => void }) {
  const most = Math.round(10 * state.most / GB) / 10;
  const [typed, setTyped] = useState(most);
  useEffect(() => setTyped(most), [most]);
  const send = () => { if (typed >= .1 && typed <= 1000) { if (typed !== most) onSet(typed); } else setTyped(most); };
  return <label className="flex flex-wrap items-center gap-1.5 text-zinc-400">{t('the_drawings_take_size_they_may_take', { size: formatBytes(state.bytes) })}
    <input type="number" min={.5} step={.5} value={Number.isFinite(typed) ? typed : ''} onChange={(e) => setTyped(e.target.valueAsNumber)} onBlur={send}
      onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); send(); } }} className={field + ' w-20 py-1'}/></label>;
}
