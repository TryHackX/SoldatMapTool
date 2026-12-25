import { ENGLISH, type LanguageFile } from './i18n';

/**
 * Names of the folders the application makes itself. They are a part of the language file of their own, apart from the texts
 * of the interface: with a reworded label the next pictures would land in a second folder, and "Skip existing files" would
 * miss the first ones.
 */
export function folderName(id: string, { folders }: Pick<LanguageFile, 'folders'>): string {
  const name = clean(folders?.[id] ?? '');
  return /[^.\s]/.test(name) ? name : ENGLISH.folders![id];
}
const clean = (name: string) => name.replace(/[<>:"/\\|?*]+/g, '').trim();

/** The folder of a category. One the owner made keeps the name he gave it. */
export function categoryFolder(category: { id: string; name: string }, language: Pick<LanguageFile, 'folders'>): string {
  return Object.hasOwn(ENGLISH.folders!, category.id) ? folderName(category.id, language) : clean(category.name) || folderName('other_prefix', language);
}
