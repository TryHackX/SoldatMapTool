import type { TextKey, Vars } from './i18n';

/** Longest map file name (without .pms) the library lets you type */
const MAX_MAP_FILE_NAME = 64;

/** A name typed for a map file, trimmed and without the .pms extension, however often it was typed */
export function mapFileStem(raw: string): string {
  return raw.trim().replace(/(?:\s*\.pms)+$/i, '').trim();
}

/** A name as a file can have it, on every computer and server: other characters are replaced, and left out at the end */
export const fileNameFrom = (name: string): string => name.normalize('NFKD').replace(/\p{M}/gu, '').replace(/[^a-z0-9_-]+$/i, '').replace(/[^a-z0-9_-]+/gi, '_');

/**
 * Why a map file cannot get this name, as a key for t() plus its values, or null when it can.
 * Used by the rename dialog and the save window while typing, and by the server before it touches the disk.
 * With `exists` a map that already has a name with other letters may be saved again.
 */
export function mapFileNameProblem(stem: string, exists = false): readonly [TextKey, Vars?] | null {
  if (!stem) return ['enter_a_new_file_name'];
  if (stem.length > MAX_MAP_FILE_NAME) return ['the_name_is_too_long_at_most_max', { max: MAX_MAP_FILE_NAME }];
  // The game opens maps through the system code page, so only plain ASCII names work on every PC
  if (!(exists ? /^[^\x00-\x1f]+$/ : /^[\x20-\x7e]+$/).test(stem)) return ['use_only_english_letters_digits'];
  if (/[<>:"/\\|?*]/.test(stem)) return ['the_name_cannot_contain_any_of_these'];
  if (stem.startsWith('.') || stem.endsWith('.')) return ['the_name_cannot_start_or_end_with_a_dot'];
  if (/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(stem)) {
    return ['name_is_reserved_by_windows_choose', { name: stem }];
  }
  return null;
}
