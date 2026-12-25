import { MODE_NAMES, type TrainingMode } from '@shared/trainingLabels';
import { t } from '../i18n';

/** A category of the "AI" tab: a mode, or where the AI has no answer */
export function aiCategoryName(id: string): string {
  if (id === 'uncertain') return t('uncertain');
  if (id === 'unknown') return t('not_analysed');
  return t(MODE_NAMES[id as TrainingMode] ?? id);
}
