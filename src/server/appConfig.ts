import { createHash } from 'node:crypto';
import path from 'node:path';
import type { ExtraMapSource } from '../shared/apiTypes';
import { type BuiltinPrefixOverrides, type CustomPrefixRule, readBuiltinPrefixOverrides, sanitizeCustomRules } from '../shared/prefixUtils';
import { diskPathKey } from './diskPath';
import { findDefaultSoldatPath } from './platform';

export interface AppConfig {
  soldatPath: string;
  extraSources: ExtraMapSource[];
  customRules: CustomPrefixRule[];
  builtinPrefixOverrides: BuiltinPrefixOverrides;
  /** Lets the library rename and delete map files. Off unless turned on in Settings. */
  mapManagement: boolean;
  /** One map goes to the bin without a question */
  deleteAtOnce: boolean;
  /** Files that are added or changed in the map folders while the program runs show up by themselves */
  watchFolders: boolean;
  /** Folder of another disk for the second copy of the owner's work (ownWork.ts), empty when he named none */
  copyFolder: string;
}

export function normalizeConfig(value: unknown): AppConfig {
  const parsed = value as Partial<AppConfig> | null;
  return {
    soldatPath: typeof parsed?.soldatPath === 'string' && parsed.soldatPath.trim() || findDefaultSoldatPath(),
    extraSources: normalizeSources(Array.isArray(parsed?.extraSources) ? parsed.extraSources : []),
    customRules: sanitizeCustomRules(parsed?.customRules),
    builtinPrefixOverrides: readBuiltinPrefixOverrides(parsed?.builtinPrefixOverrides, true),
    mapManagement: parsed?.mapManagement === true,
    deleteAtOnce: parsed?.deleteAtOnce === true,
    watchFolders: parsed?.watchFolders !== false,
    copyFolder: typeof parsed?.copyFolder === 'string' ? parsed.copyFolder.trim() : '',
  };
}

/** The id of a new source comes from its folder, so ratings, categories and tags apply again when a removed folder is added again. */
export const sourceIdOf = (folder: string) => 'src_' + createHash('sha256').update(diskPathKey(folder)).digest('hex').slice(0, 12);

export function normalizeSources(sources: unknown[]): ExtraMapSource[] {
  const used = new Set(['soldat','soldat_dl']);
  return sources.flatMap((source, i) => {
    if (!source || typeof source !== 'object' || !('path' in source) || typeof source.path !== 'string' || !source.path.trim()) return [];
    const fullPath = path.resolve(source.path.trim());
    const info = source as Partial<ExtraMapSource>;
    let id = typeof info.id === 'string' && /^[\w-]{1,64}$/.test(info.id) ? info.id : sourceIdOf(fullPath);
    // The folder of a source that was moved can become a source again.
    for (let n = 2; used.has(id); n++) id = sourceIdOf(fullPath) + '_' + n;
    used.add(id);
    const label = typeof info.label === 'string' && info.label.trim() || path.basename(fullPath) || `Folder #${i + 1}`;
    return [{id, path: fullPath, label, recursive: info.recursive !== false, enabled: info.enabled !== false}];
  });
}
