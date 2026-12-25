import { useEffect, useRef, useState } from 'react';
import { Ban, CheckCheck, ChevronLeft, ChevronRight, CircleDashed, Dices, Ellipsis, PackagePlus, Sparkles, Undo2, X } from 'lucide-react';
import { DECORATE_AMOUNTS, MAP_AI_MODE_NAMES, type MapAiMode } from '@shared/mapgen/api';
import type { PmsMapData } from '@shared/pmsParser';
import type { PictureUse } from '@shared/sceneryReview';
import { terrainKey } from '@shared/terrainKey';
import { MenuButton, MenuItem } from '../../components/Menu';
import { barPicture } from '../../components/NeverUsePicture';
import { t } from '../../i18n';
import { sceneryPictureUrl } from '../../renderer/mapAssetSource';
import { reasonOf } from '../../utils/mapCache';
import { roomOn, type ProposalLine } from '../decoration';
import type { EditorDocumentSnapshot } from '../EditorDocument';
import { MAP_AI_MAX_SEED, randomMapAiSeed } from '../mapAiClient';
import type { Decoration } from '../useDecoration';
import { NumberInput } from './EditorFields';
import { FoldSection } from './EditorPanelCard';
import { MapAiJobState } from './MapAiJobState';

const BUTTON = 'flex items-center justify-center gap-1.5 rounded border border-zinc-700 px-2 py-1.5 font-medium text-zinc-200 hover:bg-zinc-800 disabled:opacity-40 cursor-pointer disabled:cursor-default';
/** What makes these maps is built of scenery, and the Map AI only writes small things that stand, hang or lean. */
const THIN: readonly MapAiMode[] = ['climb', 'rscs'];

function Line({ line, map, onToggle, onPicture }: { line: ProposalLine; map: PmsMapData; onToggle: () => void; onPicture: (file: string, wanted: boolean) => void }) {
  const { list, file, there, taken } = line, tick = useRef<HTMLInputElement>(null);
  useEffect(() => { if (tick.current) tick.current.indeterminate = taken > 0 && taken < there; }, [taken, there]);
  const [use, setUse] = useState<PictureUse>();
  const [error, setError] = useState('');
  const bar = async (barred: boolean) => {
    setError('');
    try {
      setUse(await barPicture(file!, barred, use?.undo));
      onPicture(file!, !barred);
    } catch (failure) { setError(reasonOf(failure)); }
  };
  const name = file ?? (list === 'colliders' ? t('colliders_2') : t('grenades_and_medikits'));
  return (
    <li className="px-1.5 py-1">
      <div className="flex items-center gap-1.5">
        <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2"
          title={list === 'colliders' ? t('circles_that_stop_bullets_a_collider') : file}>
          <input ref={tick} type="checkbox" className="accent-emerald-500" checked={taken === there} onChange={onToggle} />
          <span className={'flex h-9 w-11 shrink-0 items-center justify-center rounded bg-zinc-800 ' + (taken ? '' : 'opacity-40')}>
            {file ? <img src={sceneryPictureUrl(map, file)} alt="" loading="lazy" className="max-h-full max-w-full object-contain" />
              : list === 'colliders' ? <CircleDashed aria-hidden className="h-4 w-4 text-amber-300" /> : <PackagePlus aria-hidden className="h-4 w-4 text-emerald-300" />}
          </span>
          <span className={'min-w-0 flex-1 truncate ' + (taken ? 'text-zinc-200' : 'text-zinc-500 line-through')}>{name}</span>
          <span className="shrink-0 font-mono text-zinc-300">{taken === there ? there : t('of_total', { n: taken, total: there })}</span>
        </label>
        {file && (
          <MenuButton name={t('more_for_name', { name: file })} title={t('more')} className="shrink-0 rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 cursor-pointer"
            button={<Ellipsis aria-hidden className="h-3.5 w-3.5" />}>
            <MenuItem icon={<Ban aria-hidden className="h-3.5 w-3.5 text-amber-400" />} disabled={use?.barred} onSelect={() => void bar(true)}
              title={t('the_map_ai_leaves_this_picture')}>{t('never_use_this_picture_in_generated_maps')}</MenuItem>
          </MenuButton>
        )}
      </div>
      {use?.barred && (
        <p role="status" className="flex items-center gap-2 pl-6 text-amber-200">{t('generated_maps_do_not_use_this_picture')}
          <button type="button" onClick={() => void bar(false)} className="flex shrink-0 items-center gap-1 underline cursor-pointer"><Undo2 aria-hidden className="h-3 w-3" />{t('undo')}</button></p>
      )}
      {error && <p role="alert" className="pl-6 text-red-300">{error}</p>}
    </li>
  );
}

/** "Decorate the map" in the Scenery assistant: what is asked of the Map AI, and what of its proposal goes on the map. */
export function DecorateMap({ decoration: d, snapshot }: { decoration: Decoration; snapshot: EditorDocumentSnapshot }) {
  const { map, mirror } = snapshot, { job, proposal, mode } = d, room = roomOn(map, mirror);
  const empty = !map.polygons.length, full = !room.sceneries, ready = !job.problem && !job.checking && !!mode;
  const settings = (
    <div className="space-y-2">
      {mode && <fieldset disabled={job.running} className="space-y-2">
        <label className="block space-y-1"><span className="font-semibold text-zinc-300">{t('game_mode')}</span>
          <select value={mode} onChange={(e) => d.choose(e.target.value as MapAiMode)} className="w-full rounded border border-zinc-700 bg-zinc-950 px-1.5 py-1 text-zinc-100 focus:border-emerald-500 focus:outline-none">
            {d.choices.map((c) => <option key={c.mode} value={c.mode}>{t(MAP_AI_MODE_NAMES[c.mode])}{c.few ? ' · ' + t('few_examples') : ''}</option>)}
          </select></label>
        {THIN.includes(mode) && <p className="leading-snug text-amber-200">{t('for_this_mode_only_a_few_small_things')}</p>}
        <div className="space-y-1"><span className="font-semibold text-zinc-300">{t('how_much')}</span>
          <div role="group" aria-label={t('how_much')} className="flex gap-1">
            {DECORATE_AMOUNTS.map((amount) => (
              <button key={amount} type="button" aria-pressed={d.amount === amount} onClick={() => d.setAmount(amount)}
                className={'flex-1 rounded px-1.5 py-1 cursor-pointer ' + (d.amount === amount ? 'bg-cyan-500/15 font-semibold text-cyan-200 ring-1 ring-cyan-500/40' : 'text-zinc-300 hover:bg-zinc-800')}>
                {{ little: t('a_little'), normal: t('as_usual'), much: t('a_lot') }[amount]}</button>
            ))}
          </div></div>
        <FoldSection title={t('advanced')}>
          <div className="flex items-end gap-1.5">
            <label className="min-w-0 flex-1 space-y-1"><span className="text-zinc-400">{t('seed')}</span>
              <NumberInput value={d.seed} min={0} max={MAP_AI_MAX_SEED} step={1} onChange={(e) => d.setSeed(Math.round(Number(e.target.value)))} className="w-full rounded border border-zinc-700 bg-zinc-950 px-1.5 py-1 font-mono text-zinc-100" /></label>
            <button type="button" onClick={() => d.setSeed(randomMapAiSeed())} className={BUTTON}><Dices aria-hidden className="h-3.5 w-3.5" />{t('new_seed')}</button>
          </div>
        </FoldSection>
      </fieldset>}
      {empty ? <p className="leading-snug text-amber-200">{t('draw_some_terrain_first_the_map_ai_puts')}</p>
        : full ? <p className="leading-snug text-amber-200">{t('no_scenery_fits_any_more_the_map')}</p>
        : <p className="leading-snug text-zinc-400">{t('room_on_the_map_sceneries_a_colliders_b', { a: room.sceneries, b: room.colliders, c: room.pictures })}
            {!room.colliders && ' ' + t('colliders_are_left_out')}{!room.pictures && ' ' + t('only_pictures_the_map_uses_already_come')}</p>}
      <MapAiJobState job={job} about={t('usually_10_seconds_to_two_minutes')} />
      {!job.running && <button type="button" disabled={!ready || empty || full} onClick={() => void d.propose()}
        className={proposal ? BUTTON + ' w-full' : 'flex w-full items-center justify-center gap-1.5 rounded bg-cyan-600 px-2 py-1.5 font-bold text-white hover:bg-cyan-500 disabled:opacity-50 cursor-pointer disabled:cursor-default'}>
        <Sparkles aria-hidden className="h-3.5 w-3.5" />{proposal ? t('another_proposal') : t('propose')}</button>}
    </div>
  );
  return (
    <section aria-label={t('decorate_the_map')} className="space-y-2.5 text-[11px]">
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-xs font-semibold text-cyan-100"><Sparkles aria-hidden className="h-3.5 w-3.5" />{t('decorate_the_map')}</h3>
        <button type="button" onClick={d.close} aria-label={t('close')} title={t('close')} className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 cursor-pointer"><X aria-hidden className="h-3.5 w-3.5" /></button>
      </div>
      {!proposal && <p className="leading-snug text-zinc-400">{t('the_map_ai_proposes_scenery_colliders')}</p>}
      {proposal && <>
        {d.proposals > 1 && (
          <div className="flex items-center justify-between gap-1">
            <button type="button" disabled={!d.at} onClick={() => d.step(-1)} aria-label={t('earlier_proposal')} title={t('earlier_proposal')} className={BUTTON}><ChevronLeft aria-hidden className="h-3.5 w-3.5" /></button>
            <span role="status" className="text-zinc-300">{t('proposal_of_total', { n: d.at + 1, total: d.proposals })}</span>
            <button type="button" disabled={d.at === d.proposals - 1} onClick={() => d.step(1)} aria-label={t('later_proposal')} title={t('later_proposal')} className={BUTTON}><ChevronRight aria-hidden className="h-3.5 w-3.5" /></button>
          </div>
        )}
        <p className="leading-snug text-zinc-400">{t('untick_what_does_not_suit_a_click')}</p>
        {proposal.terrain !== terrainKey(map) && <p className="leading-snug text-amber-200">{t('the_terrain_has_changed_since')}</p>}
        {/* A line keeps what it says about its picture only within one proposal */}
        <ul key={d.at} className="max-h-[45vh] divide-y divide-zinc-800/70 overflow-y-auto rounded-lg border border-zinc-800 bg-zinc-950/70">
          {d.lines.map((line) => <Line key={line.key} line={line} map={map} onToggle={() => d.toggle(line)} onPicture={d.setPicture} />)}
        </ul>
        <button type="button" disabled={!d.count} onClick={d.take}
          className="flex w-full items-center justify-center gap-1.5 rounded bg-emerald-600 px-2 py-1.5 font-bold text-white hover:bg-emerald-500 disabled:opacity-40 cursor-pointer disabled:cursor-default">
          <CheckCheck aria-hidden className="h-3.5 w-3.5" />{t('take_what_is_ticked', { n: d.count })}</button>
      </>}
      <div className={proposal ? 'border-t border-zinc-800 pt-2.5' : ''}>{settings}</div>
    </section>
  );
}
