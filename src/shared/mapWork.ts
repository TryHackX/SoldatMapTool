import { hasRandomEnding } from './mapNames';

/** What the program did with a map, as far as it still shows: its scenery layers were merged, the sizes of its sceneries were
 * repaired for Soldat 1.7.1, or a clean archive put random characters behind its name. */
export const MAP_WORKS = ['merged', 'fixed', 'renamed'] as const;
export type MapWork = typeof MAP_WORKS[number];
export const cleanMapWorks = (value: unknown): MapWork[] => MAP_WORKS.filter((work) => Array.isArray(value) && value.includes(work));

/** The pictures the workshop makes of merged layers: `<map>_o_b1.png` or `<map>_a_m3_2.png`, and `s_<map>_o_b1_<13 characters>.png` after a clean archive. */
const MERGED_LAYER = /_[oa]_[bmf]\d+(?:_\d+)?(?:_[0-9a-z]{13})?\.png$/im;
/** The repair leaves no trace inside a map, so its name tells. `wa_capture_the_f` is only a flag cut at the limit of the servers. */
const FIXED_NAME = /(?<!_the)_f(?:_[oa])?$/i;

/** `pictures`: the names of its sceneries, one a line. */
export const worksOf = (name: string, pictures: string): MapWork[] =>
  MAP_WORKS.filter((work) => (work === 'merged' ? MERGED_LAYER.test(pictures) : work === 'fixed' ? FIXED_NAME.test(name) : hasRandomEnding(name)));
