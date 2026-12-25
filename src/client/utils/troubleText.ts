import type { Trouble, WrongNow } from '@shared/apiTypes';
import { locale, t, tName, tp, tText } from '../i18n';
import { formatBytes } from './mapCache';

/** What a line of the log means for the owner. The first that fits counts. */
const MEANINGS: Array<[RegExp, () => string]> = [
  [/^API error/, () => t('something_you_asked_for_did_not_work')],
  [/^The restart ends /, () => t('work_was_cut_off_by_a_restart_you_agreed')],
  [/copy .*own(er's)? work|Copies of the own work|movements could not be copied/, () => t('your_ratings_and_settings_could_not')],
  [/could not follow|could not go to the maps|could not be taken back|records were not moved|still (have|name)|could not be noted/, () => t('a_map_was_changed_but_not_everything')],
  [/[Rr]atings|saved lists|Saved lists|Scenery reviews|mode tags|Automatic training waits|correction/, () => t('your_ratings_or_lists_could_not_be_read')],
  [/^\[generator\]/, () => t('a_training_reported_something')],
  [/^\[map-ai\]|installed Map AI/, () => t('the_map_ai_reported_something')],
  [/Invalid JSON|is damaged|names no language|cannot be read|could not be read/, () => t('a_file_of_the_program_could_not_be_read')],
  [/could not be (renamed|moved|put back|removed|shortened|repaired)|could not go back/, () => t('a_file_could_not_be_moved_renamed')],
  [/map scan failed|map cache/, () => t('the_map_folders_could_not_be_read')],
];

/** One line of the log as a sentence */
export function troubleText({ detail, reason }: Pick<Trouble, 'detail' | 'reason'>): string {
  const line = detail.replace(/^\[Soldat Map Studio\] /, '').split('\n')[0];
  const meaning = MEANINGS.find(([known]) => known.test(line))?.[1]() ?? t('something_in_the_program_did_not_work');
  return reason ? `${meaning} ${tText(reason)}` : meaning;
}

/** What is wrong now, with what helps */
export function wrongText(wrong: WrongNow): string {
  switch (wrong.kind) {
    case 'game': return t('the_soldat_folder_path_is_not_there', { path: wrong.path });
    case 'source': return t('map_folder_name_cannot_be_read_so', { name: tName(wrong.label) }) + ` (${wrong.path})`;
    case 'maps': return tp(wrong.count, 'maps_do_not_load_in_the_game', { n: wrong.count.toLocaleString(locale) });
    case 'disk': return t('only_size_are_free_on_the_disk_with_path', { size: formatBytes(wrong.freeBytes), path: wrong.path });
    case 'file': return t('file_was_damaged_so_the_program_goes', { file: wrong.file, path: wrong.keptAs });
    case 'copy': return wrong.place === 'here' ? t('your_ratings_and_settings_are_not_being', { reason: tText(wrong.reason) })
      : t('for_more_than_three_days_there_is_no', { reason: tText(wrong.reason) });
    case 'no-second-copy': return t('there_is_only_the_copy_on_the_disk');
    case 'training': return (wrong.which === 'mapai' ? t('the_last_training_of_the_map_ai_ended', { reason: tText(wrong.reason) })
      : wrong.which === 'maps' ? t('the_last_training_of_the_map_recognition', { reason: tText(wrong.reason) })
        : t('the_last_training_of_the_pictures_ended', { reason: tText(wrong.reason) }));
  }
}
