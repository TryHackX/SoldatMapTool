import { Check, Lasso, Scan, Sparkles, X } from 'lucide-react';
import { SOLDAT_MAP_LIMITS } from '@shared/pmsParser';
import { locale, t, tp } from '../../i18n';
import type { PartFacts } from '../partJoin';
import { AT_ONCE, type PartDetail, type PartKeep, type PartRedraw } from '../usePartRedraw';
import { MapAiJobState } from './MapAiJobState';

const BUTTON = 'flex items-center justify-center gap-1 rounded border border-zinc-700 px-2 py-1 hover:bg-zinc-800 disabled:opacity-40 cursor-pointer disabled:cursor-default';
const choice = (chosen: boolean) => 'rounded px-2 py-1 cursor-pointer disabled:opacity-40 disabled:cursor-default ' + (chosen ? 'bg-cyan-500/15 font-semibold text-cyan-200 ring-1 ring-cyan-500/40' : 'text-zinc-300 hover:bg-zinc-800');
/** With less room than this the outlines may come out coarse, or some ground may not fit. */
const TIGHT = 400;

function problemText({ problem, groups = [] }: PartFacts): string {
  switch (problem) {
    case undefined: return '';
    case 'empty-map': return t('The map has no terrain yet. Draw some first.');
    case 'large-map': return t('This map is too large for the Map AI.');
    case 'small': return t('The frame is too small. Make it larger.');
    case 'outside': return t('The frame lies beside the map.');
    case 'locked': return t('The polygons are locked. Unlock them to draw this part again.');
    case 'locked-group': return t('Ground in this part belongs to a locked group. Unlock it first: {groups}.', { groups: groups.join(', ') });
    case 'across': return t('Both halves are edited together, so the frame has to lie on one half. Move it, or switch "Edit both halves" off.');
    case 'full': return t('The game allows {n} polygons in a map, and too few are left for this part. Delete some first, or use a plain frame.', { n: SOLDAT_MAP_LIMITS.maxPolys.toLocaleString(locale) });
  }
}

/** "Draw a part again", over the map: the frame, the settings, and the proposals to look at */
export function PartRedrawBar({ part: p }: { part: PartRedraw }) {
  const { job, facts, framing, proposals, at } = p, drawn = proposals.length > 0, problem = facts ? problemText(facts) : '';
  const ready = !job.problem && !job.checking && !!p.mode && !!p.frame && !!facts && !facts.problem && !job.running;
  const keeps: [PartKeep, string, string][] = [
    [0, t('Anew'), t('Nothing of the present ground is kept')], [0.1, t('Similar'), t('The broad shapes stay')], [0.3, t('Near'), t('The outlines stay, only details change')],
  ];
  const details: [PartDetail, string, string][] = [
    ['hand', t('Few polygons'), t('Simple outlines that are easy to edit by hand')], ['normal', t('Finer outlines'), t('Rounder shapes with two to three times as many polygons')],
  ];
  return (
    <section data-map-ui aria-label={t('Draw a part again')}
      // A setting or a drawing that was just clicked has no use for Enter: it means the drawing
      onKeyDown={(e) => { if (e.key === 'Enter' && (e.target as HTMLElement).hasAttribute('aria-pressed')) { e.preventDefault(); p.go(); } }}
      className="absolute top-3 left-1/2 z-10 w-[36rem] max-w-[calc(100%-1.5rem)] -translate-x-1/2 space-y-2 rounded-lg border border-zinc-700 bg-zinc-900/95 p-2.5 text-xs text-zinc-200 shadow-xl cursor-default">
      <div className="flex items-center gap-2">
        <h3 className="flex flex-1 items-center gap-1.5 font-semibold text-cyan-100"><Sparkles aria-hidden className="h-3.5 w-3.5" />{t('Draw a part again')}</h3>
        {framing && <div role="group" aria-label={t('How to outline the part')} className="flex gap-1">
          <button type="button" aria-pressed={!p.freehand} onClick={() => p.setFreehand(false)} className={choice(!p.freehand) + ' flex items-center gap-1'}><Scan aria-hidden className="h-3.5 w-3.5" />{t('Frame')}</button>
          <button type="button" aria-pressed={p.freehand} onClick={() => p.setFreehand(true)} className={choice(p.freehand) + ' flex items-center gap-1'}><Lasso aria-hidden className="h-3.5 w-3.5" />{t('Freehand')}</button>
        </div>}
        {drawn && <button type="button" onClick={p.again} title={t('Drops these drawings and lets you outline another part')} className={BUTTON}><Scan aria-hidden className="h-3.5 w-3.5" />{t('Another part')}</button>}
        <button type="button" onClick={p.close} aria-label={t('Close')} title={t('Close (Escape)')} className="rounded p-0.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 cursor-pointer"><X aria-hidden className="h-3.5 w-3.5" /></button>
      </div>

      {framing && <p className="leading-snug text-zinc-400">{!p.frame ? (p.freehand ? t('Hold the button and draw around the part.') : t('Drag a frame over the part.'))
        : t('Drag the frame to move it and its corners to stretch it. A drag beside it starts a new one.')}</p>}
      {problem && <p role="alert" className="leading-snug text-amber-200">{problem}</p>}
      {facts && !facts.problem && !drawn && <>
        {facts.room < TIGHT && <p className="leading-snug text-amber-200">{tp(facts.room, 'The game allows only {n} more polygon in this part, so some of the ground may not fit.',
          'The game allows only {n} more polygons in this part, so some of the ground may not fit.', { n: facts.room.toLocaleString(locale) })}</p>}
        {facts.noColliders && <p className="leading-snug text-amber-200">{t('The map has as many colliders as the game allows, so no new ones are placed.')}</p>}
        {facts.hidden > 0 && <p className="leading-snug text-zinc-300">{tp(facts.hidden, '{n} hidden thing in this part is drawn again too.', '{n} hidden things in this part are drawn again too.')}</p>}
      </>}

      {!job.running && <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
        <div role="group" aria-label={t('How close to the present ground')} title={t('How close to the present ground')} className="flex items-center gap-1">
          <span className="mr-1 text-zinc-400">{t('How close')}</span>
          {keeps.map(([keep, name, hint]) => <button key={keep} type="button" aria-pressed={p.keep === keep} title={hint} onClick={() => p.setKeep(keep)} className={choice(p.keep === keep)}>{name}</button>)}
        </div>
        <div role="group" aria-label={t('Outlines')} className="flex items-center gap-1">
          <span className="mr-1 text-zinc-400">{t('Outlines')}</span>
          {details.map(([detail, name, hint]) => <button key={detail} type="button" aria-pressed={p.detail === detail} title={hint} onClick={() => p.setDetail(detail)} className={choice(p.detail === detail)}>{name}</button>)}
        </div>
      </div>}
      <MapAiJobState job={job} about={t('a drawing usually takes 10 to 40 seconds')} step={t('Drawing {n} of {total}', { n: p.step, total: AT_ONCE })} />

      {p.joining && <p role="status" className="text-zinc-400">{t('Putting the drawing into the map…')}</p>}
      {p.failed && <p role="alert" className="text-red-300">{t('This drawing could not be put into the map.')}</p>}
      {p.outdated && <p role="alert" className="leading-snug text-amber-200">{t('You changed the map after this was drawn, so it does not fit any more. Take the change back or draw again.')}</p>}
      {p.unfit > 0 && <div role="alert" className="flex flex-wrap items-center gap-2 leading-snug text-amber-200">
        <p className="min-w-0 flex-1">{tp(p.unfit, '{n} polygon of this drawing is over the limit of the game, so it cannot be used like this.', '{n} polygons of this drawing are over the limit of the game, so it cannot be used like this.')}
          {p.detail === 'hand' && ' ' + t('Choose a smaller part, or delete polygons elsewhere.')}</p>
        {p.detail === 'normal' && <button type="button" onClick={() => p.setDetail('hand')} className={BUTTON + ' text-zinc-100'}>{t('Few polygons')}</button>}
      </div>}

      <div className="flex flex-wrap items-center gap-1">
        {(!drawn || p.mode === 'rscs') && <p className={'text-[11px] leading-snug ' + (drawn ? 'w-full ' : 'min-w-0 flex-1 ') + (p.mode === 'rscs' ? 'text-amber-200' : 'text-zinc-500')}>{t('Meant for natural ground. Walls and containers made of scenery are not drawn again.')}</p>}
        {drawn && <div role="group" aria-label={t('What the map shows')} className="flex min-w-0 flex-wrap items-center gap-1">
          {[t('As it is'), ...proposals.map((_, i) => String(i + 1))].map((name, i) => (
            <button key={i} type="button" aria-pressed={at === i} aria-label={i ? t('Drawing {n}', { n: i }) : name} title={i < 10 ? t('Key {key}', { key: i }) : undefined} onClick={() => p.look(i)}
              className={choice(at === i) + ' min-w-7 border border-zinc-700'}>{name}</button>
          ))}
        </div>}
        <div className="ml-auto flex items-center gap-1.5">
          {!job.running && <button type="button" disabled={!ready} onClick={() => void p.draw()} title={drawn ? undefined : t('Draws three proposals (Enter)')}
            className={drawn ? BUTTON : 'flex items-center gap-1 rounded bg-cyan-600 px-2.5 py-1 font-semibold text-white hover:bg-cyan-500 disabled:opacity-40 cursor-pointer disabled:cursor-default'}>
            <Sparkles aria-hidden className="h-3.5 w-3.5" />{drawn ? t('Three more') : t('Draw three')}</button>}
          {drawn && <button type="button" disabled={!p.shown} onClick={p.take} title={t('Puts it on the map (Enter)')}
            className="flex items-center gap-1 rounded bg-emerald-600 px-2.5 py-1 font-semibold text-white hover:bg-emerald-500 disabled:opacity-40 cursor-pointer disabled:cursor-default"><Check aria-hidden className="h-3.5 w-3.5" />{t('Take this one')}</button>}
        </div>
      </div>
    </section>
  );
}
