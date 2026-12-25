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
  ctfOrClimb: { filters: { disagreement: true, suggested: 'ctf', aiMode: 'climb' }, name: () => t('CTF or Climb?'),
    says: () => t('By their names these are CTF maps, but the AI takes them for climbs. Give each one its category. The surest guesses come first.') },
  excludedCopies: { filters: { excludedCopies: true }, name: () => t('Copies of excluded maps'),
    says: () => t('Each of these is a copy of a map you excluded, and trainings still learn from it. Exclude it too, or keep it.') },
  mistakes: { filters: { mistakes: true }, name: () => t('Where the AI was wrong'),
    says: () => t('You gave these maps another category than the AI sees in them. If the AI is right, correct the category. The surest guesses come first.') },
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
    {onSameGround && <MenuItem checked={false} radio disabled={groups === 0} onSelect={onSameGround} title={t('Maps with exactly the same polygons, in the window for near copies. The rated map is suggested to stay.')}>
      <span className="flex items-center gap-4"><span className="flex-1">{t('Same ground')}</span>
        <span className="tabular-nums text-zinc-400">{groups === undefined ? (problem ? '?' : '…') : tp(groups, '{n} group', '{n} groups', { n: groups.toLocaleString(locale) })}</span></span></MenuItem>}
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
  return <MenuButton name={t('To look through')} title={t('Lists of maps that wait for a decision of yours')} className={button + (look ? ' border-cyan-400/50 text-cyan-200' : ' text-cyan-200')}
    button={<><ListChecks size={13}/>{look ? LOOKS[look].name() : t('To look through')}</>}>
    <Entries look={look} change={change} onSameGround={onSameGround}/>
  </MenuButton>;
}

/** What there is to do in the list that is on */
export function LookHint({ filters }: { filters: RatingFilters }) {
  const look = lookOf(filters);
  return look ? <p className="text-[11px] text-zinc-400">{LOOKS[look].says()}</p> : null;
}
