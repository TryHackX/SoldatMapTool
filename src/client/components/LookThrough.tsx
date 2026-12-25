import { useEffect, useState } from 'react';
import { ListChecks } from 'lucide-react';
import type { LookThrough as Lengths } from '@shared/trainingLabels';
import { locale, t, tp } from '../i18n';
import { jobRequest } from '../utils/jobRequest';
import { NO_FILTERS, type RatingFilters } from '../utils/ratingFilters';
import { MenuButton, MenuItem } from './Menu';
import { button } from './TrainingMapReview';

type Look = 'ctfOrClimb' | 'excludedCopies' | 'mistakes';
/** The lists the ratings window shows itself: the filters behind each, its name and what there is to do in it */
const LOOKS: Record<Look, { filters: Partial<RatingFilters>; name: () => string; says: () => string }> = {
  ctfOrClimb: { filters: { disagreement: true, suggested: 'ctf', aiMode: 'climb' }, name: () => t('ctf_or_climb'),
    says: () => t('by_their_names_these_are_ctf_maps') },
  excludedCopies: { filters: { excludedCopies: true }, name: () => t('copies_of_excluded_maps'),
    says: () => t('each_of_these_is_a_copy_of_a_map') },
  mistakes: { filters: { mistakes: true }, name: () => t('where_the_ai_was_wrong'),
    says: () => t('you_gave_these_maps_another_category') },
};
/** The list the filters stand for, whatever else narrows it down */
export const lookOf = (filters: RatingFilters) => (Object.keys(LOOKS) as Look[]).find((look) =>
  Object.entries(LOOKS[look].filters).every(([key, value]) => filters[key as keyof RatingFilters] === value));

function Entries({ look, change, onSameGround }: { look?: Look; change: (change: Partial<RatingFilters>) => void; onSameGround?: () => void }) {
  const [lengths, setLengths] = useState<Partial<Lengths>>(), [copies, setCopies] = useState<number>();
  const [problem, setProblem] = useState('');
  useEffect(() => {
    const controller = new AbortController(), { signal } = controller, failed = (e: unknown) => { if (!signal.aborted) setProblem(e instanceof Error ? e.message : String(e)); };
    jobRequest<Lengths>('/api/library/look-through', { signal }).then(setLengths).catch(failed);
    jobRequest<{ count: number }>('/api/library/look-through/excluded-copies', { signal }).then(({ count }) => setCopies(count)).catch(failed);
    return () => controller.abort();
  }, []);
  // The copies are listed by what the search finds, so that entry waits for it. The one that is on takes the focus.
  const entry = (which: Look, count?: number) => <MenuItem checked={look === which} radio disabled={look !== which && (count === 0 || (which === 'excludedCopies' && count === undefined && !problem))} title={LOOKS[which].says()}
    onSelect={() => change({ ...NO_FILTERS, scope: 'library', ...LOOKS[which].filters })}>
    <span className="flex items-center gap-4"><span className="flex-1">{LOOKS[which].name()}</span>
      <span className="tabular-nums text-zinc-400">{count?.toLocaleString(locale) ?? (problem ? '?' : '…')}</span></span></MenuItem>;
  const groups = lengths?.sameGround;
  return <>
    {entry('ctfOrClimb', lengths?.ctfOrClimb)}
    {onSameGround && <MenuItem checked={false} radio disabled={groups === 0} onSelect={onSameGround} title={t('maps_with_exactly_the_same_polygons')}>
      <span className="flex items-center gap-4"><span className="flex-1">{t('same_ground')}</span>
        <span className="tabular-nums text-zinc-400">{groups === undefined ? (problem ? '?' : '…') : tp(groups, 'groups', { n: groups.toLocaleString(locale) })}</span></span></MenuItem>}
    {entry('excludedCopies', copies)}
    {entry('mistakes', lengths?.mistakes)}
    {problem && <p role="alert" className="px-3 py-1 text-rose-300">{problem}</p>}
  </>;
}

/** The lists worth looking through, each with its length at the moment the list of them opens */
export function LookThrough({ filters, change, onSameGround }: {
  filters: RatingFilters;
  change: (change: Partial<RatingFilters>) => void;
  /** Opens the near copies with the maps of the same ground */
  onSameGround?: () => void;
}) {
  const look = lookOf(filters);
  return <MenuButton name={t('to_look_through')} title={t('lists_of_maps_that_wait_for_a_decision')} className={button + (look ? ' border-cyan-400/50 text-cyan-200' : ' text-cyan-200')}
    button={<><ListChecks size={13}/>{look ? LOOKS[look].name() : t('to_look_through')}</>}>
    <Entries look={look} change={change} onSameGround={onSameGround}/>
  </MenuButton>;
}

/** What there is to do in the list that is on */
export function LookHint({ filters }: { filters: RatingFilters }) {
  const look = lookOf(filters);
  return look ? <p className="text-[11px] text-zinc-400">{LOOKS[look].says()}</p> : null;
}
