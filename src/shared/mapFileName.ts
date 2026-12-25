/** Longest map file name (without .pms) the library lets you type */
const MAX_MAP_FILE_NAME = 64;

/** A name typed for a map file, trimmed and without the .pms extension, however often it was typed */
export function mapFileStem(raw: string): string {
  return raw.trim().replace(/(?:\s*\.pms)+$/i, '').trim();
}

/** A name as a file can have it, on every computer and server: other characters are replaced, and left out at the end */
export const fileNameFrom = (name: string): string => name.normalize('NFKD').replace(/\p{M}/gu, '').replace(/[^a-z0-9_-]+$/i, '').replace(/[^a-z0-9_-]+/gi, '_');

/**
 * Why a map file cannot get this name, as an English message for t() plus its values, or null when it can.
 * Used by the rename dialog and the save window while typing, and by the server before it touches the disk.
 * With `exists` a map that already has a name with other letters may be saved again.
 */
export function mapFileNameProblem(stem: string, exists = false): readonly [string, Record<string, string | number>?] | null {
  if (!stem) return ['Enter a new file name.'];
  if (stem.length > MAX_MAP_FILE_NAME) return ['The name is too long (at most {max} characters).', { max: MAX_MAP_FILE_NAME }];
  // The game opens maps through the system code page, so only plain ASCII names work on every PC
  if (!(exists ? /^[^\x00-\x1f]+$/ : /^[\x20-\x7e]+$/).test(stem)) return ['Use only English letters, digits and simple punctuation.'];
  if (/[<>:"/\\|?*]/.test(stem)) return ['The name cannot contain any of these characters: < > : " / \\ | ? *'];
  if (stem.startsWith('.') || stem.endsWith('.')) return ['The name cannot start or end with a dot.'];
  if (/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(stem)) {
    return ['{name} is reserved by Windows — choose another name.', { name: stem }];
  }
  return null;
}
