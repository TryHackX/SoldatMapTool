import { useEffect, useState } from 'react';
import { Ban, Minus } from 'lucide-react';
import type { JudgedMap, TrainingEdit } from '@shared/trainingLabels';
import { t, tp } from '../i18n';
import type { useOwnWords } from '../utils/ownWords';
import { QualityBadge, useEstimates } from './QualityBadge';
import { StarPicker } from './StarPicker';
import { BarredCopy, field, formatStars, name } from './TrainingMapReview';

/** The owner's stars, category and exclusion of one map, to be changed at once. Every edit is saved for the map it was made on. */
export function MapJudgement({ mapId, revision, words }: {
  mapId: string;
  /** Changes when ratings were changed anywhere */
  revision: string | number;
  words: ReturnType<typeof useOwnWords>;
}) {
  const [judged, setJudged] = useState<JudgedMap>();
  const [problem, setProblem] = useState('');
  const { read, saved, copies } = words;

  useEffect(() => {
    let live = true;
    read(mapId, () => live).then((next) => {
      if (!live || !next) return;
      setProblem('');
      setJudged(next);
    }).catch(() => { if (live) setProblem(t('What you said of this map could not be read.')); });
    return () => { live = false; };
  }, [mapId, revision, saved, read]);

  // Never the word on the map that was here before
  const shown = judged?.map.id === mapId ? judged : undefined;
  const map = shown && { ...shown.map, ...words.given[mapId] }, category = shown?.categories.find((c) => c.id === map?.categoryId);
  const excluded = category?.mode === 'exclude';

  // After an edit it is asked for again, and nothing waits for it
  const estimate = useEstimates([mapId], revision)[mapId];

  const save = (edit: TrainingEdit, baseName = map?.baseName) => map && words.save({ ...map, baseName: baseName!, excluded }, edit);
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
        <button type="button" disabled={!map?.rating} onClick={() => assign({ rating: 0 })} title={t('Clear the rating')} aria-label={t('Clear the rating')}
          className="p-1 text-zinc-400 hover:text-white disabled:opacity-20 cursor-pointer"><Minus size={14}/></button>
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
      <button type="button" className={link} onClick={() => assign(previous)}>{t('Use it again')}</button></p>}
    {map && <BarredCopy map={map} save={save}/>}
    {copies?.of === mapId && exclude && <p role="status" className="text-amber-200">
      {tp(copies.maps.length, '{n} more map has the same ground, without your rating or category: {names}.',
        '{n} more maps have the same ground, without your rating or category: {names}.', { names: copies.maps.map((c) => c.baseName).join(', ') })}
      <button type="button" className={link} onClick={() => save({ kind: 'assign', target: copies.maps, categoryId: exclude.id }, copies.maps.map((c) => c.baseName).join(', '))}>{tp(copies.maps.length, 'Exclude it too', 'Exclude them too')}</button></p>}
    {problem && <p role="alert" className="text-amber-200">{problem}</p>}
  </section>;
}
