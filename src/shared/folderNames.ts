/**
 * Names of the folders the application makes itself. They are kept apart from the texts of the interface: with a
 * reworded label the next pictures would land in a second folder, and "Skip existing files" would miss the first ones.
 */
type FolderName = string | { en: string; pl: string };

const CATEGORY_FOLDERS: Record<string, FolderName> = {
  ctf: 'Capture the Flag (CTF)',
  rscs: 'RSCS (Counter-Strike)',
  trenchwars: 'Trenchwars (TW  TTW)',
  climb: 'Climb  Kreedz  Race',
  inf: 'Infiltration (INF)',
  htf: 'Hold the Flag (HTF)',
  dm: 'Deathmatch  TM  PM  RM',
  sniper: { en: 'Longshot  Sniper', pl: 'Longshot  Snajperskie' },
  hns_zombie: 'Hide & Seek  Zombie  RPG',
  weapon_arena: { en: 'Weapon Arenas (Knife  M79  Saw)', pl: 'Areny Broni (Knife  M79  Saw)' },
  sports_fun: { en: 'Dodgeball  Sports  Fun', pl: 'Dodgeball  Sportowe  Fun' },
  kb: 'Knife Basketball (KB)',
  realistic: { en: 'Realistic  Tactical', pl: 'Realistic  Taktyczne' },
  other: { en: 'Other  Custom Prefixes', pl: 'Inne  Niestandardowe Prefixy' },
};

const OTHER_FOLDERS = {
  noPrefix: { en: 'no_prefix', pl: 'bez_prefixu' },
  other: { en: 'other', pl: 'inne' },
  packsByMode: { en: 'by_mode', pl: 'wg_trybu' },
  packsByPrefix: { en: 'by_prefix', pl: 'wg_prefixu' },
} satisfies Record<string, FolderName>;

const spoken = (name: FolderName, lang: string): string =>
  typeof name === 'string' ? name : lang === 'pl' ? name.pl : name.en;

export const folderName = (id: keyof typeof OTHER_FOLDERS, lang: string): string => spoken(OTHER_FOLDERS[id], lang);

/** The folder of a category. One the owner made keeps the name he gave it. */
export function categoryFolder(category: { id: string; name: string }, lang: string): string {
  if (Object.hasOwn(CATEGORY_FOLDERS, category.id)) return spoken(CATEGORY_FOLDERS[category.id], lang);
  return category.name.replace(/[<>:"/\\|?*]+/g, '').trim() || folderName('other', lang);
}
