import type { CarriedRecords, LibraryMoveResult, OwnerRecord } from '@shared/apiTypes';
import { starNumber } from '../components/StarPicker';
import { t, tName, tp } from '../i18n';

/** What the owner said of a map, in a few characters */
export const recordText = ({ rating, category, excluded }: OwnerRecord): string =>
  [rating && `${starNumber(rating)} ★`, category && tName(category), excluded && t('Excluded from training')].filter(Boolean).join(' · ');

/** What the copies that stay have from the moved ones; empty when nothing went over. `name` is the only one that stays. */
export function takenText({ taken, takenProblem }: Pick<LibraryMoveResult, 'taken' | 'takenProblem'>, name?: string): string {
  if (takenProblem) return t('Your stars and categories could not go to the maps that stay: {reason}', { reason: takenProblem });
  if (!taken?.length) return '';
  return name ? t('{name} takes over from the deleted map: {records}', { name, records: recordText(taken[0]) })
    : tp(taken.length, '{n} map took over stars, a category or an exclusion from its copy', '{n} maps took over stars, a category or an exclusion from their copies');
}

/** What became of the names chosen for maps that stay; empty when all of them kept their own */
export function renamedText({ renamed = [], renameFailed = [] }: Pick<LibraryMoveResult, 'renamed' | 'renameFailed'>): string {
  return [
    renamed.length === 1 ? t('{old} is called {name} now', { old: renamed[0].from.split(/[/:]/).at(-1)!, name: renamed[0].name })
      : renamed.length ? tp(renamed.length, '{n} map has another name now', '{n} maps have another name now') : '',
    ...renameFailed.slice(0, 3).map(({ name, error }) => t('{name} keeps its name: {reason}', { name, reason: error })),
    renameFailed.length > 3 ? tp(renameFailed.length - 3, '{n} more map keeps its name', '{n} more maps keep their names') : '',
  ].filter(Boolean).join(' · ');
}

/** One sentence for the window that wrote a map file: what became of the rating, the category or the exclusion. */
export function carriedText({ sameName, excluded, category, rating, error }: CarriedRecords): string {
  if (error) return t('The map is saved, but its rating and category could not follow: {reason}', { reason: error });
  if (excluded) return sameName ? t('Still excluded from training.') : t('Excluded from training, like the map it was made from.');
  if (!sameName) return t('Has the category of the map it was made from: {category}. The stars are up to you.', { category: tName(category!) });
  return t('Your rating and category stay: {records}', { records: recordText({ rating, category }) });
}
