import { inEnglish } from './i18n';

/** Why a training did not start or ended. A driver writes one of these into its note and the panel shows it in the
 * language of the owner. The ones from noCard on are printed by the Python scripts themselves. */
export const TRAINING_REASONS={
  noPython:inEnglish('python_with_pytorch_and_numpy_was_not'),
  cardFull:inEnglish('the_graphics_card_had_too_little_free'),
  cardTaken:inEnglish('another_training_or_a_drawing_of_the_map'),
  noRoom:inEnglish('the_disk_of_the_program_has_free_gb_free'),
  fewMapsForMapAi:inEnglish('too_few_maps_for_the_map_ai_maps'),
  lessonNeedsModel:inEnglish('extra_lessons_need_an_installed_map_ai'),
  lessonFewMaps:inEnglish('extra_lessons_in_this_mode_could_not'),
  lessonFewPairs:inEnglish('a_lesson_from_your_corrections_takes'),
  noCard:inEnglish('pytorch_finds_no_graphics_card_it_can'),
  fewMaps:inEnglish('too_few_maps_to_learn_from_previous'),
  otherMapNetwork:inEnglish('the_installed_map_network_cannot'),
  otherObjectsNetwork:inEnglish('the_installed_objects_network_cannot'),
} as const;
