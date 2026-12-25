import path from 'node:path';

/** Identity of a physical path. Soldat asset references inside a PMS use their own case-folding rules. */
export function diskPathKey(file: string, platform: NodeJS.Platform = process.platform) {
  const resolved = path.resolve(file);
  return platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/** Is this path the folder itself or something in it? Both are compared as written: resolve links and letter case before. */
export function isInside(folder: string, file: string): boolean {
  const relative = path.relative(folder, file);
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

const reservedOnWindows = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
/** A name of a file or folder that this system cannot store. Node writes some of them on Windows all the same,
 * and then neither Explorer nor the game can open or delete the file. */
export function unusableSegment(name: string): boolean {
  if (process.platform !== 'win32') return Buffer.byteLength(name) > 255;
  return name.length > 255 || /[<>:"/\\|?*\x00-\x1F]|[. ]$/.test(name) || reservedOnWindows.test(name);
}

/** One portable directory/file component derived from a user-visible label. */
export function portableSegment(name: string, fallback: string) {
  const value = name.replace(/[<>:"/\\|?*\x00-\x1F]/g, '_').trim().replace(/[. ]+$/, '') || fallback;
  return reservedOnWindows.test(value) ? '_' + value : value;
}
