/** Why a training did not start or ended. A driver writes one of these into its note and the panel shows it in the
 * language of the owner. The ones from noCard on are printed by the Python scripts themselves. */
export const TRAINING_REASONS={
  noPython:'Python with PyTorch and NumPy was not found. A training needs them: install them, then start it again.',
  cardFull:'The graphics card had too little free memory. Another program, such as a game, may have been using it.',
  cardTaken:'Another training, or a drawing of the Map AI, is using the graphics card. Start again when it has ended.',
  noRoom:'The disk of the program has {free} GB free, and a training of the Map AI needs {need} GB. Make room and start it again.',
  fewMapsForMapAi:'Too few maps for the Map AI: {maps} to learn from and {held} set aside for the test. The objects network needs at least {needed} and {neededHeld}. Add maps of more families or exclude fewer.',
  lessonNeedsModel:'Extra lessons need an installed Map AI whose first network still knows most of your maps. Train the Map AI first.',
  lessonFewMaps:'Extra lessons in this mode could not be judged: the Map AI is tested on {n} of its maps, and it takes {needed}.',
  noCard:'PyTorch finds no graphics card it can use. Choose another device, or install PyTorch with CUDA.',
  fewMaps:'Too few maps to learn from. Previous model kept.',
  otherMapNetwork:'The installed map network cannot be trained on ({reason}). Start a training from scratch.',
  otherObjectsNetwork:'The installed objects network cannot be trained on ({reason}). Start a training from scratch.',
} as const;
