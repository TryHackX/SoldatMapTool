import { makeDerivedMapName } from './pmsParser';

// Versions of one map made by the workshop (used by the compare menu), and `_e`, the name the editor
// gives an edited copy (makeEditedMapName). A copy whose title alone was edited trains the networks
// exactly as the original does, so the two must stay on one side of the training split.
const DERIVED_SUFFIXES = ['_f', '_o', '_f_o', '_a', '_f_a', '_m', '_e'] as const;
const NAME_LENGTH_LIMITS = [16, 20, 24, 32];

export function stripDerivedSuffix(name: string): string {
  return name.replace(/(_f_o|_f_a|_f|_o|_a|_m|_e)$/i, '');
}

/** Every name the workshop could have given a version of `base` (all name-length limits, old two-step `_f_o`) */
export function derivedNamesOf(base: string): Set<string> {
  const names = new Set<string>();
  for (const max of NAME_LENGTH_LIMITS) {
    for (const suffix of DERIVED_SUFFIXES) names.add(makeDerivedMapName(base, suffix, max).toLowerCase());
    names.add(makeDerivedMapName(makeDerivedMapName(base, '_f', max), '_o', max).toLowerCase());
  }
  return names;
}

/** The entries that are versions of the map `name`, as isSameMapFamily sees them, without asking it for every map of a library */
export function versionsOf<T extends { baseName: string }>(name: string, entries: readonly T[]): T[] {
  const full = name.toLowerCase();
  const root = stripDerivedSuffix(full);
  // A shortened version keeps at least 11 characters, and loses underscores before its ending
  const start = root.slice(0, 11).replace(/_+$/, '');
  const made = new Set([...derivedNamesOf(name), ...derivedNamesOf(stripDerivedSuffix(name))]);
  return entries.filter(({ baseName }) => {
    const other = baseName.toLowerCase();
    if (other === full || !other.startsWith(start)) return false;
    // Only a name with an ending of its own can be a version of another one
    return stripDerivedSuffix(other) === root || made.has(other) || (full !== root && isSameMapFamily(name, baseName));
  });
}

/** True for two different versions of the same map — also when a long name was shortened to fit the limit */
export function isSameMapFamily(a: string, b: string): boolean {
  const al = a.toLowerCase();
  const bl = b.toLowerCase();
  if (al === bl) return false;
  if (stripDerivedSuffix(al) === stripDerivedSuffix(bl)) return true;
  return (
    derivedNamesOf(a).has(bl) ||
    derivedNamesOf(b).has(al) ||
    derivedNamesOf(stripDerivedSuffix(a)).has(bl) ||
    derivedNamesOf(stripDerivedSuffix(b)).has(al)
  );
}
