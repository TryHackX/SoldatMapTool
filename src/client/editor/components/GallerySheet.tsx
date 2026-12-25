/** The drawings of the gallery as pictures: stars, the bin, one large, open in the editor, save to the library, more like it. */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, FilePenLine, Flag, FlagOff, Save, Sparkles, Trash2, Undo2, X } from 'lucide-react';
import { defaultMapAiFileName, MAP_AI_MODE_NAMES, type GalleryDrawing, type GalleryScore, type MapAiAssembled, type MapAiDetail } from '@shared/mapgen/api';
import type { EditorSaveResponse, IndexMetaResponse } from '@shared/apiTypes';
import { finishDrawing, type CheckedDrawing } from '@shared/mapgen/drawingCheck';
import { serializePms, type PmsMapData } from '@shared/pmsParser';
import { MapStage } from '../../components/MapStage';
import { PictureSheet, sheetLayout } from '../../components/PictureSheet';
import { StarPicker, StarsShown, starNumber } from '../../components/StarPicker';
import { button } from '../../components/TrainingMapReview';
import { locale, t, tp, type TextKey } from '../../i18n';
import { binDrawings, moreLike, rateDrawing } from '../../utils/gallery';
import { uint8ToBase64 } from '../../utils/binary';
import { postJob } from '../../utils/jobRequest';
import { reasonOf } from '../../utils/mapCache';
import { wordOfKey } from '../../utils/ownWords';
import { useModalDismiss } from '../../utils/useModalDismiss';
import { allFlagsReached, assembleMapAiDrawing, checkMapAiDrawing, checkOf, checkSentences, cleanBaseName, decodeMapAiPms, mapAiPictureUrl } from '../mapAiClient';
import { botPathsWanted } from '../mapAiSession';
import { DrawingFacts, drawingName } from './MapAiDrawings';
import { OverlayMenu, type OverlayWish } from './OverlayMenu';

export type GalleryFilter = 'all' | 'unrated' | 'flags' | 'rated' | 'bin';
export const inFilter = (d: GalleryDrawing, filter: GalleryFilter) =>
  filter === 'bin' ? !!d.deleted : !d.deleted && (filter === 'all' || (filter === 'flags' ? allFlagsReached(d) : (filter === 'rated') === !!d.stars));
/** So many maps one press of "More like this" adds */
const MORE = 4;

const CLOSENESS: Record<string, TextKey> = { loose: 'rated_layout_followed_loosely', normal: 'rated_layout_followed_moderately', close: 'rated_layout_followed_closely',
  free: 'drawn_from_nothing', plan: 'more_like_a_drawing_the_same_plan', near: 'more_like_a_drawing_small_changes' };

/** Which mode, layout map and setting got how many stars */
export function GalleryScores({ scores }: { scores: GalleryScore[] }) {
  if (!scores.length) return null;
  const groups: [GalleryScore['of'], string][] = [['mode', t('game_mode')], ['layout', t('layout_map')], ['closeness', t('how_the_layout_was_made')], ['model', t('map_ai_trained_on')]];
  const nameOf = (score: GalleryScore) => score.of === 'mode' ? t(MAP_AI_MODE_NAMES[score.mode ?? score.name as GalleryDrawing['request']['mode']])
    : score.of === 'closeness' ? t(CLOSENESS[score.name]) : score.of === 'model' ? new Date(score.name).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' }) : score.name;
  return <section aria-label={t('which_settings_draw_well')} className="mt-4 space-y-2 text-xs">
    <h3 className="font-semibold text-zinc-200">{t('which_settings_draw_well')}
      <span className="ml-2 font-normal text-[11px] text-zinc-500">{t('your_stars_here_only_say_how_well')}</span></h3>
    <div className="grid gap-4 lg:grid-cols-2">
      {groups.map(([of, title]) => {
        const rows = scores.filter((score) => score.of === of);
        // One model for everything says nothing
        return rows.length > (of === 'model' ? 1 : 0) && <table key={of} className="w-full self-start text-left">
          <thead className="text-[11px] text-zinc-500"><tr><th className="font-normal">{title}</th><th className="w-20 text-right font-normal">{t('average')}</th>
            <th className="w-20 text-right font-normal">{t('rated')}</th><th className="w-24 text-right font-normal">{t('4_and_more')}</th></tr></thead>
          <tbody>{rows.slice(0, 12).map((score) => <tr key={score.name + score.mode} className="border-t border-zinc-800">
            <td className="truncate py-0.5 text-zinc-200">{nameOf(score)}{of === 'layout' && score.mode && <span className="text-zinc-500"> · {t(MAP_AI_MODE_NAMES[score.mode])}</span>}</td>
            <td className="text-right tabular-nums text-amber-200">{starNumber(score.average)} ★</td>
            <td className="text-right tabular-nums">{score.rated}</td><td className="text-right tabular-nums">{score.good}</td></tr>)}</tbody>
        </table>;
      })}
    </div>
  </section>;
}

interface Made { map: PmsMapData; report: MapAiAssembled['report']; detail: MapAiDetail; checked?: CheckedDrawing }
interface Step { text: string; undo: () => Promise<unknown> }

/** What comes after a drawing was handed over: the map open in the editor is asked about first */
export interface HandOver { map: PmsMapData; drawing: GalleryDrawing; overlay?: OverlayWish }

export function GallerySheet({ drawings, scores, filter: asked, onFilter, change, onClose, onOpen, unsaved, mapOpen, onSaveFirst, onSaved }: {
  /** Newest first */
  drawings: GalleryDrawing[];
  scores: GalleryScore[];
  filter: GalleryFilter;
  onFilter: (filter: GalleryFilter) => void;
  /** Shows at once what he did to some drawings */
  change: (ids: string[], patch: Partial<GalleryDrawing>) => void;
  onClose: () => void;
  onOpen: (what: HandOver) => void | Promise<void>;
  /** The map open in the editor has changes nobody saved */
  unsaved: boolean;
  mapOpen: boolean;
  onSaveFirst?: () => void;
  onSaved: (meta?: IndexMetaResponse) => void;
}) {
  const known = useMemo(() => new Map(drawings.map((d) => [d.id, d])), [drawings]);
  // The order is fixed until he asks for another one: nothing moves while he rates
  const orderOf = (filter: GalleryFilter) => drawings.filter((d) => inFilter(d, filter)).map((d) => d.id);
  const [order, setOrder] = useState(() => orderOf(asked));
  const [at, setAt] = useState(0);
  const [large, setLarge] = useState(false);
  const [layout, setLayout] = useState(() => sheetLayout(window.innerWidth, window.innerHeight));
  const [notice, setNotice] = useState('');
  const steps = useRef<Step[]>([]);
  const line = useRef<Promise<unknown>>(Promise.resolve());
  const [opening, setOpening] = useState<HandOver>();
  const listed = useMemo(() => new Set(order), [order]);
  const fresh = drawings.filter((d) => inFilter(d, asked) && !listed.has(d.id)).length;
  const show = (filter: GalleryFilter) => { onFilter(filter); setOrder(orderOf(filter)); setAt(0); };
  const { columns, size } = layout, first = at - at % size;
  const resized = useCallback((next: { columns: number; size: number }) => setLayout(next), []);
  const gone = (d?: GalleryDrawing) => !d || !!d.deleted !== (asked === 'bin');
  const itemAt = (place: number) => { const d = known.get(order[place]); return gone(d) ? null : d!; };

  /** One after another, so that the last word on a drawing is the one that stays */
  const inLine = (work: () => Promise<unknown>) => {
    line.current = line.current.then(work).catch((error) => setNotice(reasonOf(error)));
  };
  const did = (step: Step) => { steps.current.push(step); setNotice(step.text); };
  const rate = (d: GalleryDrawing, stars: number, quiet = false) => {
    if (stars === (d.stars ?? 0)) return;
    const before = d.stars ?? 0;
    change([d.id], { stars: stars || undefined });
    if (!quiet) did({ text: drawingName(d) + ' · ' + (stars ? starNumber(stars) + ' ★' : t('rating_removed')), undo: async () => rate({ ...d, stars: stars || undefined }, before, true) });
    inLine(() => rateDrawing(d.id, stars).catch((error) => { change([d.id], { stars: before || undefined }); throw error; }));
  };
  const setDeleted = (d: GalleryDrawing, deleted: boolean, quiet = false) => {
    change([d.id], { deleted: deleted ? new Date().toISOString() : undefined });
    if (!quiet) did({ text: drawingName(d) + ' · ' + (deleted ? t('in_the_bin_of_the_gallery') : t('back_from_the_bin')), undo: async () => setDeleted(d, !deleted, true) });
    inLine(() => binDrawings([d.id], deleted).catch((error) => { change([d.id], { deleted: d.deleted }); throw error; }));
  };
  const undo = () => {
    const step = steps.current.pop();
    if (!step) { setNotice(t('nothing_to_undo')); return; }
    void step.undo();
    setNotice(t('undone_step', { step: step.text }));
  };
  const more = (d: GalleryDrawing, use: 'plan' | 'near') => void moreLike(d.id, use, MORE).then(() =>
    setNotice(tp(MORE, 'more_maps_like_this_one_wait_to_be_drawn')), (error) => setNotice(reasonOf(error)));
  /** To the next picture that is still there, for the large preview */
  const walk = (step: 1 | -1) => {
    let to = at + step;
    while (order[to] !== undefined && !itemAt(to)) to += step;
    if (order[to] !== undefined) setAt(to);
    else if (!itemAt(at)) setLarge(false);
  };
  const open = (what: HandOver) => {
    if (what.overlay) setNotice(t('the_overlay_is_being_made'));
    Promise.resolve(onOpen(what)).then(() => setNotice(''), (error) => setNotice(reasonOf(error)));
  };
  /** An overlay over the open map throws nothing away */
  const hand = (what: HandOver) => { if (unsaved && !what.overlay?.here) setOpening(what); else open(what); };
  const chosen = itemAt(at);
  const question = opening && <div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-500/35 bg-amber-950 p-2 text-amber-100">
    <span>{t('the_map_open_in_the_editor_has_unsaved')}</span>
    {onSaveFirst && <button type="button" className={button} onClick={onSaveFirst}><Save size={13}/>{t('save_first')}</button>}
    <button type="button" className={button + ' border-red-400/50 text-red-200'} onClick={() => { open(opening); setOpening(undefined); }}>{t('discard_changes_and_open')}</button>
    <button type="button" className={button} onClick={() => setOpening(undefined)}>{t('go_back')}</button>
  </div>;

  return createPortal(<>
    <PictureSheet<GalleryDrawing> title={t('gallery_of_drawings')} hint={t('point_at_a_picture_or_use_the_arrows_1_5')}
      items={Array.from({ length: Math.min(size, Math.max(0, order.length - first)) }, (_, i) => itemAt(first + i))} first={first} total={order.length} chosen={at} columns={columns} size={size}
      choose={setAt} open={(place) => { setAt(place); setLarge(true); }} resized={resized} close={onClose} onUndo={undo} notice={notice} question={!large && question}
      nothing={asked === 'bin' ? t('the_bin_of_the_gallery_is_empty') : t('no_drawings_here')}
      say={(d, word) => {
        if (word === 'exclude') return false;
        if (word === 'delete') setDeleted(d, asked !== 'bin');
        else rate(d, word.rating);
      }}
      head={<>
        <select aria-label={t('show')} value={asked} onChange={(e) => show(e.target.value as GalleryFilter)} className="rounded-md border border-zinc-700 bg-zinc-950 px-2 py-1.5 text-zinc-100">
          <option value="all">{t('all_drawings')}</option><option value="unrated">{t('without_stars')}</option><option value="flags">{t('all_flags_can_be_reached')}</option><option value="rated">{t('with_stars')}</option><option value="bin">{t('in_the_bin')}</option>
        </select>
        {fresh > 0 && <button type="button" className={button + ' text-cyan-200'} onClick={() => show(asked)}>{tp(fresh, 'show_new')}</button>}
      </>}
      following={order.slice(first + size, first + 2 * size).map((id) => known.get(id)?.picture && <img key={id} alt="" src={mapAiPictureUrl(id)}/>)}
      actions={<button type="button" className={button + ' py-0.5'} onClick={undo}><Undo2 size={13}/>{t('undo')}</button>}
      below={<GalleryScores scores={scores}/>}
      tile={(d) => ({ name: drawingName(d),
        picture: d.picture ? <img alt="" src={mapAiPictureUrl(d.id)} draggable={false} className={'h-full w-full object-cover ' + (d.stars ? 'opacity-40' : '')}/> : <span className="text-zinc-500">{t('no_preview')}</span>,
        over: <>
          {(d.savedAs || d.opened) && <span className="pointer-events-none absolute bottom-0 left-0 max-w-full truncate rounded-tr bg-black/75 px-1.5 py-0.5 text-[11px] text-emerald-300">
            {d.savedAs ? t('saved_as_name', { name: d.savedAs }) : t('opened_in_the_editor')}</span>}
          <FlagsMark drawing={d}/>
          {!!d.stars && <span className="pointer-events-none absolute inset-0 flex items-center justify-center"><StarsShown value={d.stars} size={28}/></span>}
        </>,
        foot: <>
          <StarPicker value={d.stars ?? 0} size={17} tight label={t('stars_for_name', { name: drawingName(d) })} onPick={(n) => rate(d, n)}/>
          <span className="min-w-0 flex-1 truncate text-center text-[11px] text-zinc-500" title={d.layoutOf && t('layout_after_name', { name: d.layoutOf })}>{d.layoutOf}</span>
          {asked === 'bin' ? <button type="button" onClick={() => setDeleted(d, false)} aria-label={t('bring_back')} title={t('bring_back')} className="rounded p-1 text-zinc-300 hover:bg-zinc-800"><Undo2 size={15}/></button>
            : <button type="button" onClick={() => setDeleted(d, true)} aria-label={t('throw_out')} title={t('into_the_bin_of_the_gallery') + ' (Del)'} className="rounded p-1 text-zinc-400 hover:bg-rose-400/15 hover:text-rose-200"><Trash2 size={15}/></button>}
        </> })}/>
    {large && <LargeDrawing drawing={chosen ?? undefined} place={`${at + 1} / ${order.length}`} notice={notice} question={question} binned={asked === 'bin'} mapOpen={mapOpen} unsaved={unsaved}
      onClose={() => setLarge(false)} onWalk={walk} onUndo={undo} onRate={rate} onDelete={(d) => { setDeleted(d, asked !== 'bin'); walk(1); }} onMore={more} onOpen={hand}
      onDetail={(d, detail) => change([d.id], { detail })} onSaved={(d, name, meta) => { change([d.id], { savedAs: name }); setNotice(t('saved_as_name', { name })); onSaved(meta); }}/>}
  </>, document.body);
}

/** Whether the map of a drawing can be played through, as a small sign on its picture */
function FlagsMark({ drawing }: { drawing: GalleryDrawing }) {
  const check = checkOf(drawing);
  if (!check?.problems) return null;
  const good = !check.problems.length, text = good ? t('all_flags_can_be_reached') : checkSentences(check).join(' · '), Sign = good ? Flag : FlagOff;
  return <span role="img" aria-label={text} title={text} className={'absolute bottom-1 right-1 rounded bg-black/75 p-1 ' + (good ? 'text-emerald-300' : 'text-amber-300')}><Sign size={14}/></span>;
}

/** One drawing over the whole window, with everything that can be done with it */
function LargeDrawing({ drawing: d, place, notice, question, binned, mapOpen, unsaved, onClose, onWalk, onUndo, onRate, onDelete, onMore, onOpen, onDetail, onSaved }: {
  drawing?: GalleryDrawing; place: string; notice: string; question?: ReactNode; binned: boolean; mapOpen: boolean; unsaved: boolean;
  onClose: () => void; onWalk: (step: 1 | -1) => void; onUndo: () => void;
  onRate: (d: GalleryDrawing, stars: number) => void; onDelete: (d: GalleryDrawing) => void;
  onMore: (d: GalleryDrawing, use: 'plan' | 'near') => void; onOpen: (what: HandOver) => void;
  onDetail: (d: GalleryDrawing, detail: MapAiDetail) => void; onSaved: (d: GalleryDrawing, name: string, meta?: IndexMetaResponse) => void;
}) {
  const backdrop = useModalDismiss(true, onClose), root = backdrop.ref;
  useEffect(() => root.current?.focus({ preventScroll: true }), [root]);
  const [made, setMade] = useState<Made & { of: string }>();
  const [making, setMaking] = useState(false);
  const [problem, setProblem] = useState('');
  const [naming, setNaming] = useState<string>();
  const [saving, setSaving] = useState(false);
  const wanted = useRef('');
  /** Ends the question about the drawing before */
  const looking = useRef(new AbortController());
  useEffect(() => () => looking.current.abort(), []);
  async function make(id: string, detail?: MapAiDetail) {
    wanted.current = id;
    looking.current.abort();
    looking.current = new AbortController();
    setMaking(true); setProblem('');
    try {
      const { pmsBase64, report, detail: level } = await assembleMapAiDrawing(id, detail);
      if (wanted.current !== id) return;
      setMade({ of: id, map: decodeMapAiPms(pmsBase64), report, detail: level });
      if (detail && d) onDetail(d, level);
      if (d) void checkMapAiDrawing({ ...d, detail: level }, looking.current.signal).then((checked) => setMade((now) => (now?.of === id && now.detail === level ? { ...now, checked } : now)), () => {});
    } catch (error) { if (wanted.current === id) setProblem(reasonOf(error)); }
    finally { if (wanted.current === id) setMaking(false); }
  }
  useEffect(() => { setNaming(undefined); if (d) void make(d.id); }, [d?.id]);
  const map = made?.of === d?.id ? made : undefined;
  /** As it is opened and saved: with paths for bots, unless he does not want them */
  const finished = () => finishDrawing(map!.map, map!.checked, botPathsWanted.now);
  async function save() {
    if (!d || !map || saving) return;
    const name = cleanBaseName(naming ?? '', defaultMapAiFileName(d.request.mode, d.seed));
    setSaving(true); setProblem('');
    try {
      const saved = await postJob<EditorSaveResponse>('/api/editor/save', { baseName: name, destination: 'soldat_maps', pmsBase64: uint8ToBase64(serializePms(finished())), drawing: d.id });
      setNaming(undefined);
      onSaved(d, saved.baseName, saved.meta);
    } catch (error) {
      setProblem((error as { status?: number }).status === 409 ? t('a_map_called_name_is_already_there', { name }) : reasonOf(error));
    } finally { setSaving(false); }
  }

  return <div {...backdrop} aria-label={t('drawing_of_the_gallery')} className="fixed inset-0 z-[90] flex flex-col gap-2 bg-zinc-950 p-3 text-xs text-zinc-200"
    onClick={(e) => { if (e.detail > 0 && e.target instanceof Element && e.target.closest('button')) root.current?.focus({ preventScroll: true }); }}
    onKeyDown={(e) => {
      if (e.defaultPrevented || e.nativeEvent.isComposing || e.altKey || e.ctrlKey || e.metaKey || e.target instanceof HTMLInputElement) return;
      const word = wordOfKey(e.nativeEvent), k = e.key;
      if (k === 'ArrowRight' || k === 'ArrowLeft') onWalk(k === 'ArrowRight' ? 1 : -1);
      else if (e.repeat) return;
      else if (k === 'Backspace') onUndo();
      else if (k === ' ' && e.target === e.currentTarget) onClose();
      else if (d && k === 'Delete') onDelete(d);
      else if (d && word && word !== 'exclude') onRate(d, word.rating);
      else return;
      e.preventDefault();
    }}>
    <header className="flex flex-wrap items-center gap-2">
      <button type="button" className={button} aria-label={t('previous_drawing')} title={t('previous_drawing') + ' (←)'} onClick={() => onWalk(-1)}><ChevronLeft size={16}/></button>
      <span className="tabular-nums">{place}</span>
      <button type="button" className={button} aria-label={t('next_drawing')} title={t('next_drawing') + ' (→)'} onClick={() => onWalk(1)}><ChevronRight size={16}/></button>
      <h3 className="text-sm font-bold text-white">{d ? drawingName(d) : t('in_the_bin')}</h3>
      {d && <>
        <StarPicker value={d.stars ?? 0} size={22} label={t('stars_for_name', { name: drawingName(d) })} onPick={(n) => onRate(d, n)}/>
        <button type="button" className={button} disabled={!map} onClick={() => onOpen({ map: finished(), drawing: d })}><FilePenLine size={14}/>{t('open_in_the_editor')}</button>
        <OverlayMenu className={button} mapOpen={mapOpen} discards={unsaved} disabled={!map} onUse={(overlay) => onOpen({ map: finished(), drawing: d, overlay })}/>
        {naming === undefined ? <button type="button" className={button} disabled={!map} onClick={() => setNaming(defaultMapAiFileName(d.request.mode, d.seed))}><Save size={14}/>{t('save_to_the_library')}</button>
          : <form className="flex items-center gap-1" onSubmit={(e) => { e.preventDefault(); e.stopPropagation(); void save(); }}>
            <input autoFocus aria-label={t('file_name_without_pms')} maxLength={32} value={naming} onChange={(e) => setNaming(e.target.value)} className="w-48 rounded-md border border-zinc-600 bg-zinc-950 px-2 py-1.5 font-mono text-zinc-100"/>
            <button type="submit" className={button + ' border-emerald-500/50 text-emerald-200'} disabled={saving || !naming.trim()}>{t('save')}</button>
            <button type="button" className={button} onClick={() => setNaming(undefined)}>{t('cancel')}</button>
          </form>}
        <button type="button" className={button} onClick={() => onDelete(d)}>{binned ? <><Undo2 size={14}/>{t('bring_back')}</> : <><Trash2 size={14}/>{t('throw_out')}</>}</button>
      </>}
      <button type="button" className={button + ' ml-auto'} aria-label={t('close')} title={t('close') + ' (Esc)'} onClick={onClose}><X size={17}/></button>
    </header>
    {question}
    {problem && <p role="alert" className="text-red-300">{problem}</p>}
    <div className="relative min-h-0 flex-1">{map ? <MapStage map={map.map} places={map.checked?.check.problems}/> : <p role="status" className="flex h-full items-center justify-center gap-2 text-zinc-400"><Sparkles size={16}/>{making ? t('making_the_map') : ''}</p>}</div>
    {d && <div className="space-y-1">
      <DrawingFacts drawing={{ ...d, kept: true, report: map?.report, checked: map?.checked }} making={making} onDetail={(detail) => void make(d.id, detail)} onMore={(use) => onMore(d, use)}
        moreTitle={t('puts_maps_like_this_one_into_the_queue', { n: MORE })}/>
    </div>}
    <p role="status" className="h-4 truncate text-cyan-200">{notice}</p>
  </div>;
}
