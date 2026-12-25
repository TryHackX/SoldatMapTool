import { loadLanguage } from './i18n';

// The language comes first: many modules of the interface translate their constants while they are read
void loadLanguage().then(() => import('./start'));
