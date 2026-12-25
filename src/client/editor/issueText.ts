import type { MapValidationIssue } from '@shared/mapValidator';
import { t, tText } from '../i18n';

/** A finding of the validator in the chosen language. Names of limits and warnings of the parser come in English. */
export function issueText({ messageKey, messageParams = {} }: Pick<MapValidationIssue, 'messageKey' | 'messageParams'>): string {
  return t(messageKey, Object.fromEntries(Object.entries(messageParams).map(([name, value]) =>
    [name, name === 'label' || name === 'warning' ? tText(String(value)) : value])));
}
