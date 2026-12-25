import type { CarriedRecords, LibraryMoveResult, OwnerRecord } from '@shared/apiTypes';
import { starNumber } from '../components/StarPicker';
import { t, tName, tp } from '../i18n';

/** What the owner said of a map, in a few characters */
export const recordText = ({ rating, category, excluded }: OwnerRecord): string =>
  [rating && `${starNumber(rating)} ★`, category && tName(category), excluded && t('excluded_from_training')].filter(Boolean).join(' · ');

/** What the copies that stay have from the moved ones; empty when nothing went over. `name` is the only one that stays. */
export function takenText({ taken, takenProblem }: Pick<LibraryMoveResult, 'taken' | 'takenProblem'>, name?: string): string {
  if (takenProblem) return t('your_stars_and_categories_could_not_go', { reason: takenProblem });
  if (!taken?.length) return '';
  return name ? t('name_takes_over_from_the_deleted_map', { name, records: recordText(taken[0]) })
    : tp(taken.length, 'maps_took_over_stars_a_category');
}

/** What became of the names chosen for maps that stay; empty when all of them kept their own */
export function renamedText({ renamed = [], renameFailed = [] }: Pick<LibraryMoveResult, 'renamed' | 'renameFailed'>): string {
  return [
    renamed.length === 1 ? t('old_is_called_name_now', { old: renamed[0].from.split(/[/:]/).at(-1)!, name: renamed[0].name })
      : renamed.length ? tp(renamed.length, 'maps_have_another_name_now') : '',
    ...renameFailed.slice(0, 3).map(({ name, error }) => t('name_keeps_its_name_reason', { name, reason: error })),
    renameFailed.length > 3 ? tp(renameFailed.length - 3, 'more_maps_keep_their_names') : '',
  ].filter(Boolean).join(' · ');
}

/** One sentence for the window that wrote a map file: what became of the rating, the category or the exclusion. */
export function carriedText({ sameName, excluded, category, rating, error }: CarriedRecords): string {
  if (error) return t('the_map_is_saved_but_its_rating', { reason: error });
  if (excluded) return sameName ? t('still_excluded_from_training') : t('excluded_from_training_like_the_map');
  if (!sameName) return t('has_the_category_of_the_map_it_was_made', { category: tName(category!) });
  return t('your_rating_and_category_stay_records', { records: recordText({ rating, category }) });
}
