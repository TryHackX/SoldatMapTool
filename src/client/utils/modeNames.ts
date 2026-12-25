import type { MapWork } from '@shared/mapWork';
import { MODE_NAMES, type TrainingMode } from '@shared/trainingLabels';
import { t, type TextKey } from '../i18n';

/** What the program did with a map, and how that is recognised */
export const WORK_NAMES = {
  merged: ['merged_layers_o', 'their_sceneries_were_merged_into_a_few'],
  fixed: ['repaired_for_1_7_1_f', 'the_sizes_of_their_sceneries_were'],
  renamed: ['random_ending_7aa8e', 'a_clean_archive_put_random_characters'],
} as const satisfies Record<MapWork, readonly [name: TextKey, how: TextKey]>;

/** A category of the "AI" tab: a mode, or where the AI has no answer */
export function aiCategoryName(id: string): string {
  if (id === 'uncertain') return t('uncertain');
  if (id === 'unknown') return t('not_analysed');
  return t(MODE_NAMES[id as TrainingMode] ?? id);
}
