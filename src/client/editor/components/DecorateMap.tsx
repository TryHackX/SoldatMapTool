import { useEffect, useRef, useState } from 'react';
import { Ban, CheckCheck, ChevronLeft, ChevronRight, CircleDashed, Dices, Ellipsis, PackagePlus, Sparkles, Undo2, X } from 'lucide-react';
import { DECORATE_AMOUNTS, MAP_AI_MODE_NAMES, type MapAiMode } from '@shared/mapgen/api';
import type { PmsMapData } from '@shared/pmsParser';
import type { PictureUse } from '@shared/sceneryReview';
import { terrainKey } from '@shared/terrainKey';
import { MenuButton, MenuItem } from '../../components/Menu';
import { barPicture } from '../../components/NeverUsePicture';
import { t, tText } from '../../i18n';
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
  const name = file ?? (list === 'colliders' ? t('Colliders') : t('Grenades and medikits'));
  return (
    <li className="px-1.5 py-1">
      <div className="flex items-center gap-1.5">
        <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2"
          title={list === 'colliders' ? t('Circles that stop bullets. A collider goes with its scenery; a click with Alt takes out a single one.') : file}>
          <input ref={tick} type="checkbox" className="accent-emerald-500" checked={taken === there} onChange={onToggle} />
          <span className={'flex h-9 w-11 shrink-0 items-center justify-center rounded bg-zinc-800 ' + (taken ? '' : 'opacity-40')}>
            {file ? <img src={sceneryPictureUrl(map, file)} alt="" loading="lazy" className="max-h-full max-w-full object-contain" />
              : list === 'colliders' ? <CircleDashed aria-hidden className="h-4 w-4 text-amber-300" /> : <PackagePlus aria-hidden className="h-4 w-4 text-emerald-300" />}
          </span>
          <span className={'min-w-0 flex-1 truncate ' + (taken ? 'text-zinc-200' : 'text-zinc-500 line-through')}>{name}</span>
          <span className="shrink-0 font-mono text-zinc-300">{taken === there ? there : t('{n} of {total}', { n: taken, total: there })}</span>
        </label>
        {file && (
          <MenuButton name={t('More for {name}', { name: file })} title={t('More')} className="shrink-0 rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 cursor-pointer"
            button={<Ellipsis aria-hidden className="h-3.5 w-3.5" />}>
            <MenuItem icon={<Ban aria-hidden className="h-3.5 w-3.5 text-amber-400" />} disabled={use?.barred} onSelect={() => void bar(true)}
              title={t('The Map AI leaves this picture and its identical copies out of new maps. Your maps stay as they are.')}>{t('Never use this picture in generated maps')}</MenuItem>
          </MenuButton>
        )}
      </div>
      {use?.barred && (
        <p role="status" className="flex items-center gap-2 pl-6 text-amber-200">{t('Generated maps do not use this picture.')}
          <button type="button" onClick={() => void bar(false)} className="flex shrink-0 items-center gap-1 underline cursor-pointer"><Undo2 aria-hidden className="h-3 w-3" />{t('Undo')}</button></p>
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
        <label className="block space-y-1"><span className="font-semibold text-zinc-300">{t('Game mode')}</span>
          <select value={mode} onChange={(e) => d.choose(e.target.value as MapAiMode)} className="w-full rounded border border-zinc-700 bg-zinc-950 px-1.5 py-1 text-zinc-100 focus:border-emerald-500 focus:outline-none">
            {d.choices.map((c) => <option key={c.mode} value={c.mode}>{tText(MAP_AI_MODE_NAMES[c.mode])}{c.few ? ' · ' + t('few examples') : ''}</option>)}
          </select></label>
        {THIN.includes(mode) && <p className="leading-snug text-amber-200">{t('For this mode only a few small things come out. The Map AI does not build walls and containers.')}</p>}
        <div className="space-y-1"><span className="font-semibold text-zinc-300">{t('How much')}</span>
          <div role="group" aria-label={t('How much')} className="flex gap-1">
            {DECORATE_AMOUNTS.map((amount) => (
              <button key={amount} type="button" aria-pressed={d.amount === amount} onClick={() => d.setAmount(amount)}
                className={'flex-1 rounded px-1.5 py-1 cursor-pointer ' + (d.amount === amount ? 'bg-cyan-500/15 font-semibold text-cyan-200 ring-1 ring-cyan-500/40' : 'text-zinc-300 hover:bg-zinc-800')}>
                {{ little: t('A little'), normal: t('As usual'), much: t('A lot') }[amount]}</button>
            ))}
          </div></div>
        <FoldSection title={t('Advanced')}>
          <div className="flex items-end gap-1.5">
            <label className="min-w-0 flex-1 space-y-1"><span className="text-zinc-400">{t('Seed')}</span>
              <NumberInput value={d.seed} min={0} max={MAP_AI_MAX_SEED} step={1} onChange={(e) => d.setSeed(Math.round(Number(e.target.value)))} className="w-full rounded border border-zinc-700 bg-zinc-950 px-1.5 py-1 font-mono text-zinc-100" /></label>
            <button type="button" onClick={() => d.setSeed(randomMapAiSeed())} className={BUTTON}><Dices aria-hidden className="h-3.5 w-3.5" />{t('New seed')}</button>
          </div>
        </FoldSection>
      </fieldset>}
      {empty ? <p className="leading-snug text-amber-200">{t('Draw some terrain first: the Map AI puts things on floors, walls and ceilings.')}</p>
        : full ? <p className="leading-snug text-amber-200">{t('No scenery fits any more: the map has as many as the game allows.')}</p>
        : <p className="leading-snug text-zinc-400">{t('Room on the map: sceneries {a}, colliders {b}, new pictures {c}.', { a: room.sceneries, b: room.colliders, c: room.pictures })}
            {!room.colliders && ' ' + t('Colliders are left out.')}{!room.pictures && ' ' + t('Only pictures the map uses already come in.')}</p>}
      <MapAiJobState job={job} about={t('usually 10 seconds to two minutes')} />
      {!job.running && <button type="button" disabled={!ready || empty || full} onClick={() => void d.propose()}
        className={proposal ? BUTTON + ' w-full' : 'flex w-full items-center justify-center gap-1.5 rounded bg-cyan-600 px-2 py-1.5 font-bold text-white hover:bg-cyan-500 disabled:opacity-50 cursor-pointer disabled:cursor-default'}>
        <Sparkles aria-hidden className="h-3.5 w-3.5" />{proposal ? t('Another proposal') : t('Propose')}</button>}
    </div>
  );
  return (
    <section aria-label={t('Decorate the map')} className="space-y-2.5 text-[11px]">
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-xs font-semibold text-cyan-100"><Sparkles aria-hidden className="h-3.5 w-3.5" />{t('Decorate the map')}</h3>
        <button type="button" onClick={d.close} aria-label={t('Close')} title={t('Close')} className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 cursor-pointer"><X aria-hidden className="h-3.5 w-3.5" /></button>
      </div>
      {!proposal && <p className="leading-snug text-zinc-400">{t('The Map AI proposes scenery, colliders and kits for your terrain. Nothing changes on the map until you take them.')}</p>}
      {proposal && <>
        {d.proposals > 1 && (
          <div className="flex items-center justify-between gap-1">
            <button type="button" disabled={!d.at} onClick={() => d.step(-1)} aria-label={t('Earlier proposal')} title={t('Earlier proposal')} className={BUTTON}><ChevronLeft aria-hidden className="h-3.5 w-3.5" /></button>
            <span role="status" className="text-zinc-300">{t('Proposal {n} of {total}', { n: d.at + 1, total: d.proposals })}</span>
            <button type="button" disabled={d.at === d.proposals - 1} onClick={() => d.step(1)} aria-label={t('Later proposal')} title={t('Later proposal')} className={BUTTON}><ChevronRight aria-hidden className="h-3.5 w-3.5" /></button>
          </div>
        )}
        <p className="leading-snug text-zinc-400">{t('Untick what does not suit. A click on the map takes out a single thing, another click brings it back.')}</p>
        {proposal.terrain !== terrainKey(map) && <p className="leading-snug text-amber-200">{t('The terrain has changed since this proposal, so some things may hang in the air.')}</p>}
        {/* A line keeps what it says about its picture only within one proposal */}
        <ul key={d.at} className="max-h-[45vh] divide-y divide-zinc-800/70 overflow-y-auto rounded-lg border border-zinc-800 bg-zinc-950/70">
          {d.lines.map((line) => <Line key={line.key} line={line} map={map} onToggle={() => d.toggle(line)} onPicture={d.setPicture} />)}
        </ul>
        <button type="button" disabled={!d.count} onClick={d.take}
          className="flex w-full items-center justify-center gap-1.5 rounded bg-emerald-600 px-2 py-1.5 font-bold text-white hover:bg-emerald-500 disabled:opacity-40 cursor-pointer disabled:cursor-default">
          <CheckCheck aria-hidden className="h-3.5 w-3.5" />{t('Take what is ticked · {n}', { n: d.count })}</button>
      </>}
      <div className={proposal ? 'border-t border-zinc-800 pt-2.5' : ''}>{settings}</div>
    </section>
  );
}
