import { useEffect, useRef, useState } from 'react';
import { Ban, Minus, Undo2 } from 'lucide-react';
import type { JudgedMap, TrainingEdit, TrainingEditResult } from '@shared/trainingLabels';
import { t, tp } from '../i18n';
import { postJob } from '../utils/jobRequest';
import { QualityBadge, useEstimates } from './QualityBadge';
import { StarPicker } from './StarPicker';
import { BarredCopy, field, formatStars, name } from './TrainingMapReview';

const ask = <T,>(what: 'map' | 'edit', body: unknown) => postJob<T>('/api/library/training/' + what, body, AbortSignal.timeout(30000));

function errorText(error: unknown): string {
  switch ((error as Error)?.message) {
    case 'conflict': return t('Your word on this map was changed in another window. This is what is saved now.');
    case 'changed': return t('The file of this map changed. Press Refresh at the top and try again.');
    case 'missing': return t('Your ratings and categories are missing. Open “Rate and sort” above the list to bring them back.');
    default: return t('This could not be saved. You see what is saved now.');
  }
}

/** The owner's stars, category and exclusion of one map, to be changed at once. Every edit is saved for the map it was made on. */
export function MapJudgement({ mapId, revision, onSaved }: {
  mapId: string;
  /** Changes when ratings were changed anywhere */
  revision: string | number;
  onSaved: () => void;
}) {
  const [judged, setJudged] = useState<JudgedMap>();
  const [problem, setProblem] = useState('');
  const [undo, setUndo] = useState<{ id: string; assignment: number }>();
  const [copies, setCopies] = useState<{ of: string; maps: NonNullable<TrainingEditResult['copies']> }>();
  const [reload, setReload] = useState(0);
  // Edits are sent one after another, each checked against the revision the one before it made
  const queue = useRef({ last: Promise.resolve(), waiting: 0, revision: 0 });
  const current = useRef(mapId);
  current.current = mapId;

  useEffect(() => setProblem(''), [mapId]);
  useEffect(() => {
    let live = true;
    ask<JudgedMap>('map', { id: mapId }).then((next) => {
      if (!live || queue.current.waiting) return;
      queue.current.revision = next.revision;
      setJudged(next);
    }).catch((e) => { if (live) setProblem((now) => now || errorText(e)); });
    return () => { live = false; };
  }, [mapId, revision, reload]);

  // Never the word on the map that was here before
  const shown = judged?.map.id === mapId ? judged : undefined;
  const map = shown?.map, category = shown?.categories.find((c) => c.id === map?.categoryId);
  const excluded = category?.mode === 'exclude';

  // After an edit it is asked for again, and nothing waits for it
  const estimate = useEstimates([mapId], `${revision}/${reload}`)[mapId];

  function save(edit: TrainingEdit) {
    if (!map) return;
    const before = map, waiting = queue.current;
    if (edit.kind === 'assign' && Array.isArray(edit.target) && edit.target[0].id === map.id)
      setJudged((now) => now && { ...now, map: { ...now.map, rating: edit.rating ?? now.map.rating, categoryId: edit.categoryId ?? now.map.categoryId } });
    setProblem('');
    setUndo(undefined);
    setCopies(undefined);
    waiting.waiting++;
    waiting.last = waiting.last.then(async () => {
      let saved = false;
      try {
        const send = () => ask<TrainingEditResult>('edit', { revision: waiting.revision, edit });
        const result = await send().catch(async (e) => {
          if ((e as Error).message !== 'conflict') throw e;
          // Something else was rated meanwhile. Only another word on this very map is worth a question.
          const now = await ask<JudgedMap>('map', { id: before.id });
          waiting.revision = now.revision;
          if (now.map.rating !== before.rating || now.map.categoryId !== before.categoryId) throw e;
          return send();
        });
        saved = true;
        waiting.revision = result.revision;
        if (edit.kind === 'assign') setUndo({ id: before.id, assignment: result.revision });
        if (result.copies) setCopies({ of: before.id, maps: result.copies });
      } catch (e) {
        if (current.current === before.id) setProblem(errorText(e));
      }
      if (--waiting.waiting) return;
      setReload((n) => n + 1);
      if (saved) onSaved();
    });
  }
  const assign = (change: { rating?: number; categoryId?: number }) => map && save({ kind: 'assign', target: [map], ...change });
  const exclude = shown?.categories.find((c) => c.builtIn && c.mode === 'exclude');
  const previous = map?.previous, previousCategory = previous && shown?.categories.find((c) => c.id === previous.categoryId);
  const link = 'ml-1.5 underline hover:text-white cursor-pointer';

  return <section aria-label={t('Your word on this map')} className="space-y-1.5 text-[11px]">
    <fieldset disabled={!map} className="space-y-1.5 transition-opacity disabled:opacity-60 disabled:delay-200">
      {/* The place of the number is there before the number */}
      <div className="min-h-4"><QualityBadge hint={estimate} rated={!!map?.rating}/></div>
      <div className="flex items-center">
        <span className="-ml-1"><StarPicker value={map?.rating ?? 0} size={20} label={t('Map rating')} onPick={(rating) => assign({ rating })}/></span>
        <button type="button" disabled={!map?.rating} onClick={() => assign({ rating: 0 })} title={t('Clear source rating')} aria-label={t('Clear source rating')}
          className="p-1 text-zinc-400 hover:text-white disabled:opacity-20 cursor-pointer"><Minus size={14}/></button>
        {undo?.id === mapId && <button type="button" onClick={() => save({ kind: 'undo', assignment: undo.assignment })}
          className="ml-auto flex items-center gap-1 rounded px-1.5 py-0.5 text-zinc-300 hover:bg-zinc-800 hover:text-white cursor-pointer"><Undo2 size={13}/>{t('Undo')}</button>}
      </div>
      <div className="flex items-center gap-1.5">
        <select value={map?.categoryId ?? 0} onChange={(e) => assign({ categoryId: Number(e.target.value) })} aria-label={t('Your category')} title={t('Your category')}
          className={field + ' flex-1 py-1 ' + (excluded ? 'text-rose-200' : map?.categoryId ? 'text-emerald-300' : 'text-zinc-400')}>
          <option value={0}>{t('No category of yours')}</option>
          {shown?.categories.map((c) => <option key={c.id} value={c.id}>{c === exclude ? t('Excluded from training') : name(c)}</option>)}
        </select>
        <button type="button" aria-pressed={excluded} disabled={!exclude} onClick={() => assign({ categoryId: excluded ? 0 : exclude!.id })}
          title={excluded ? t('Lift the exclusion') : t('No training learns from an excluded map. It stays in the library.')}
          className={'inline-flex items-center gap-1 rounded-md border px-2 py-1 cursor-pointer ' + (excluded ? 'border-rose-500/50 bg-rose-500/15 text-rose-200' : 'border-zinc-700 text-zinc-300 hover:bg-zinc-800')}>
          <Ban size={13}/>{t('Exclude')}</button>
      </div>
    </fieldset>
    {map && previous && <p className="text-amber-200">{t('You judged an older file of this map:')} {[previousCategory && name(previousCategory), previous.rating && formatStars(previous.rating)].filter(Boolean).join(' · ')}
      <button type="button" className={link} onClick={() => assign(previous)}>{t('Reapply')}</button></p>}
    {map && <BarredCopy map={map} save={save}/>}
    {copies?.of === mapId && exclude && <p role="status" className="text-amber-200">
      {tp(copies.maps.length, '{n} more map has the same ground, without your rating or category: {names}.',
        '{n} more maps have the same ground, without your rating or category: {names}.', { names: copies.maps.map((c) => c.baseName).join(', ') })}
      <button type="button" className={link} onClick={() => save({ kind: 'assign', target: copies.maps, categoryId: exclude.id })}>{tp(copies.maps.length, 'Exclude it too', 'Exclude them too')}</button></p>}
    {problem && <p role="alert" className="text-amber-200">{problem}</p>}
  </section>;
}
