import type { Trouble, WrongNow } from '@shared/apiTypes';
import { locale, t, tName, tp, tText } from '../i18n';
import { formatBytes } from './mapCache';

/** What a line of the log means for the owner. The first that fits counts. */
const MEANINGS: Array<[RegExp, () => string]> = [
  [/^API error/, () => t('Something you asked for did not work.')],
  [/^The restart ends /, () => t('Work was cut off by a restart you agreed to.')],
  [/copy .*own(er's)? work|Copies of the own work|movements could not be copied/, () => t('Your ratings and settings could not be copied.')],
  [/could not follow|could not go to the maps|could not be taken back|records were not moved|still (have|name)|could not be noted/, () => t('A map was changed, but not everything you said about it could go with it.')],
  [/[Rr]atings|saved lists|Saved lists|Scenery reviews|mode tags|Automatic training waits|correction/, () => t('Your ratings or lists could not be read or written.')],
  [/^\[generator\]/, () => t('A training reported something.')],
  [/^\[map-ai\]|installed Map AI/, () => t('The Map AI reported something.')],
  [/Invalid JSON|is damaged|names no language|cannot be read|could not be read/, () => t('A file of the program could not be read.')],
  [/could not be (renamed|moved|put back|removed|shortened|repaired)|could not go back/, () => t('A file could not be moved, renamed or removed.')],
  [/map scan failed|map cache/, () => t('The map folders could not be read to the end.')],
];

/** One line of the log as a sentence */
export function troubleText({ detail, reason }: Pick<Trouble, 'detail' | 'reason'>): string {
  const line = detail.replace(/^\[Soldat Map Studio\] /, '').split('\n')[0];
  const meaning = MEANINGS.find(([known]) => known.test(line))?.[1]() ?? t('Something in the program did not work as it should.');
  return reason ? `${meaning} ${tText(reason)}` : meaning;
}

/** What is wrong now, with what helps */
export function wrongText(wrong: WrongNow): string {
  switch (wrong.kind) {
    case 'game': return t('The Soldat folder {path} is not there or has no maps in it. Choose it in Settings.', { path: wrong.path });
    case 'source': return t('Map folder {name} cannot be read, so its maps are not in the list.', { name: tName(wrong.label) }) + ` (${wrong.path})`;
    case 'maps': return tp(wrong.count, '{n} map does not load in the game.', '{n} maps do not load in the game.', { n: wrong.count.toLocaleString(locale) });
    case 'disk': return t('Only {size} are free on the disk with {path}. Make room, or maps and copies can no longer be saved.', { size: formatBytes(wrong.freeBytes), path: wrong.path });
    case 'file': return t('{file} was damaged, so the program goes on without it. The damaged file is kept as {path}. In Settings you can put a copy of your work back.', { file: wrong.file, path: wrong.keptAs });
    case 'copy': return wrong.place === 'here' ? t('Your ratings and settings are not being copied: {reason}', { reason: tText(wrong.reason) })
      : t('For more than three days there is no second copy of your ratings and settings: {reason}', { reason: tText(wrong.reason) });
    case 'no-second-copy': return t('There is only the copy on the disk of the program. If that disk breaks, your ratings are gone with it.');
    case 'training': return (wrong.which === 'mapai' ? t('The last training of the Map AI ended without a result: {reason}', { reason: tText(wrong.reason) })
      : wrong.which === 'maps' ? t('The last training of the map recognition ended without a result: {reason}', { reason: tText(wrong.reason) })
        : t('The last training of the pictures ended without a result: {reason}', { reason: tText(wrong.reason) }));
  }
}
