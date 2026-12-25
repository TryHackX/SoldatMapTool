import { EXTRA_NAMES, type TrainingMode } from '@shared/trainingLabels';
import { t } from '../i18n';

export const modes: Record<TrainingMode,string> = {
  ctf: 'CTF', symmetric: 'DM', trenchwars: 'Trenchwars', climb: 'Climb',
  other: 'Other modes', exclude: 'Exclude from training', rscs:'RSCS',
  ...EXTRA_NAMES,
};

/** A category of the "AI" tab: a mode, or where the AI has no answer */
export function aiCategoryName(id: string): string {
  if (id === 'uncertain') return t('Uncertain');
  if (id === 'unknown') return t('Not analysed');
  return t(modes[id as TrainingMode] ?? id);
}
