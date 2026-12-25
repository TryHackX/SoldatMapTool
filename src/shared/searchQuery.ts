import { ENGLISH, type LanguageFile, type TextKey } from './i18n';

/**
 * Search syntax of the map browser, shared by the server (filtering) and the client (filter chips, help).
 *
 *   ctf_cs office          plain words: every word must appear in name / title / texture / scenery names
 *   props>300 polys<=1000  numeric comparisons (> >= < <= =, "props:300" means "= 300")
 *   tex:ananas scen:tree   text fields (substring, case-insensitive), "title:\"cs office\"" for spaces
 *   uses:tree.png          maps with exactly this scenery picture, whatever its extension
 *   prefix:ctf_cs_         name starts with
 *   is:fav is:broken       flags (fav, vanilla, custom, broken, dup, incompatible, case, draft, draft-scenery)
 *   tag:tournament         user tags
 *   weather:snow           weather (none / rain / sand / snow); the words of the chosen language work too
 *   -word, -tex:x, -is:dup negation
 *
 * Unknown keys and invalid values are kept as plain words, so nothing silently filters everything out.
 */

const NUMBERS = ['props', 'polys', 'colliders', 'spawns', 'waypoints', 'width', 'height', 'sizeKb', 'missing', 'medikits', 'grenades', 'jet'] as const;
const TEXTS = ['name', 'title', 'tex', 'scenery', 'uses', 'prefix', 'mode', 'source', 'crc', 'tag'] as const;
const FLAGS = ['fav', 'vanilla', 'custom', 'broken', 'dup', 'incompatible', 'case', 'draft', 'draft-scenery'] as const;
/** By their number in the map file */
const WEATHERS = ['none', 'rain', 'sand', 'snow'] as const;

export type SearchNumericField = (typeof NUMBERS)[number];
export type SearchTextField = (typeof TEXTS)[number];
export type SearchFlag = (typeof FLAGS)[number];
export type SearchCompareOp = '>' | '>=' | '<' | '<=' | '=';

export type SearchTerm =
  | { kind: 'text'; value: string; negate: boolean }
  | { kind: 'field'; field: SearchTextField; value: string; negate: boolean }
  | { kind: 'num'; field: SearchNumericField; op: SearchCompareOp; value: number; negate: boolean }
  | { kind: 'flag'; flag: SearchFlag; negate: boolean }
  | { kind: 'weather'; value: number; negate: boolean };

export interface ParsedSearchQuery {
  terms: SearchTerm[];
  /** True when at least one term is more than a plain word (used for filter chips in the UI) */
  structured: boolean;
}

/** What the words of a search mean, for each place they can stand in */
interface FilterWords {
  numbers: Map<string, SearchNumericField>; texts: Map<string, SearchTextField>; flags: Map<string, SearchFlag>; weathers: Map<string, number>;
  is: Set<string>; weather: Set<string>;
}
type LanguageFilters = NonNullable<LanguageFile['filters']>;
const known = new WeakMap<LanguageFilters, FilterWords>(), ONLY_ENGLISH: LanguageFilters = {};

/** English words are always understood, also where the language uses one of them for something else, and those of the language beside them */
function filterWords(filters: LanguageFilters): FilterWords {
  let words = known.get(filters);
  if (words) return words;
  const both = [ENGLISH.filters!, filters];
  const listed = (from: LanguageFilters, name: string) => from[name]?.toLowerCase().split(',').map((word) => word.trim()).filter(Boolean) ?? [];
  const said = (name: string) => both.flatMap((from) => listed(from, name));
  const table = <T>(names: readonly string[], place: string, value: (name: string, i: number) => T) => {
    const found = new Map<string, T>();
    for (const from of both) names.forEach((name, i) => { for (const word of listed(from, place + name)) if (!found.has(word)) found.set(word, value(name, i)); });
    return found;
  };
  words = {
    numbers: table(NUMBERS, '', (name) => name as SearchNumericField), texts: table(TEXTS, '', (name) => name as SearchTextField),
    flags: table(FLAGS, 'is:', (name) => name as SearchFlag), weathers: table(WEATHERS, 'weather:', (_, i) => i),
    is: new Set(said('is')), weather: new Set(said('weather')),
  };
  WEATHERS.forEach((_, i) => words!.weathers.set(String(i), i));
  known.set(filters, words);
  return words;
}

const TOKEN_RE = /^(-?)(\p{L}+)(>=|<=|:|>|<|=)(.*)$/u;

function tokenize(input: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let inQuotes = false;
  for (const ch of input) {
    if (ch === '"') {
      inQuotes = !inQuotes;
      current += ch;
    } else if (!inQuotes && /\s/.test(ch)) {
      if (current) tokens.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  if (current) tokens.push(current);
  return tokens;
}

function unquote(value: string): string {
  return value.replace(/"/g, '').trim();
}

/** `filters` is the part of the same name in the file of the chosen language */
export function parseSearchQuery(input: string, filters = ONLY_ENGLISH): ParsedSearchQuery {
  const terms: SearchTerm[] = [], words = filterWords(filters);
  for (const raw of tokenize((input || '').trim())) {
    const term = parseToken(raw, words);
    if (term) terms.push(term);
  }
  return { terms, structured: terms.some((t) => t.kind !== 'text') };
}

/** The same search without its term at this place in `terms` */
export function withoutSearchTerm(input: string, index: number, filters = ONLY_ENGLISH): string {
  const words = filterWords(filters);
  let place = 0;
  return tokenize(input.trim()).filter((raw) => !parseToken(raw, words) || place++ !== index).join(' ');
}

function plainText(raw: string): SearchTerm | null {
  const negate = raw.length > 1 && raw.startsWith('-');
  const value = unquote(negate ? raw.slice(1) : raw).toLowerCase();
  return value ? { kind: 'text', value, negate } : null;
}

function parseToken(raw: string, words: FilterWords): SearchTerm | null {
  const m = TOKEN_RE.exec(raw.toLowerCase());
  if (!m) return plainText(raw);
  const negate = m[1] === '-';
  const key = m[2];
  const op = m[3];
  const value = unquote(m[4]).toLowerCase();
  if (!value) return plainText(raw);

  if (op === ':') {
    if (words.is.has(key)) {
      const flag = words.flags.get(value);
      return flag ? { kind: 'flag', flag, negate } : plainText(raw);
    }
    if (words.weather.has(key)) {
      const w = words.weathers.get(value);
      return w !== undefined ? { kind: 'weather', value: w, negate } : plainText(raw);
    }
    // "props:300" = "props=300" (also for "scen", which is a scenery name only when the value is not a number)
    const numField = words.numbers.get(key);
    if (numField && /^\d+(\.\d+)?$/.test(value)) {
      return { kind: 'num', field: numField, op: '=', value: Number(value), negate };
    }
    const textField = words.texts.get(key);
    if (textField) return { kind: 'field', field: textField, value, negate };
    return plainText(raw);
  }

  const numField = words.numbers.get(key);
  if (!numField || !/^\d+(\.\d+)?$/.test(value)) return plainText(raw);
  return { kind: 'num', field: numField, op: op as SearchCompareOp, value: Number(value), negate };
}

export function compareNumber(actual: number, op: SearchCompareOp, expected: number): boolean {
  switch (op) {
    case '>':
      return actual > expected;
    case '>=':
      return actual >= expected;
    case '<':
      return actual < expected;
    case '<=':
      return actual <= expected;
    default:
      return actual === expected;
  }
}

const NUMERIC_LABELS: Record<SearchNumericField, TextKey> = {
  props: 'sceneries',
  polys: 'polygons',
  colliders: 'colliders',
  spawns: 'spawns',
  waypoints: 'waypoints',
  width: 'width',
  height: 'height',
  sizeKb: 'size_kb',
  missing: 'missing_files_2',
  medikits: 'medikits',
  grenades: 'grenades',
  jet: 'jet',
};

const TEXT_LABELS: Record<SearchTextField, TextKey> = {
  name: 'name',
  title: 'title',
  tex: 'texture',
  scenery: 'scenery',
  uses: 'with_the_picture',
  prefix: 'prefix',
  mode: 'mode',
  source: 'source',
  crc: 'crc',
  tag: 'tag',
};

const FLAG_LABELS: Record<SearchFlag, TextKey> = {
  fav: 'favorites',
  vanilla: 'default',
  custom: 'custom',
  broken: 'with_missing_files',
  dup: 'duplicates',
  incompatible: 'wont_load',
  case: 'letter_case',
  draft: 'draft_map_name',
  'draft-scenery': 'uses_scenery_with_a_draft_name',
};

const WEATHER_LABELS: TextKey[] = ['no_weather_2', 'rain', 'sandstorm', 'snow'];

/** Short label of a parsed term, for the filter chips under the search box */
export function describeSearchTerm(term: SearchTerm, tr: (key: TextKey) => string): string {
  const not = term.negate ? `${tr('not')} ` : '';
  switch (term.kind) {
    case 'text':
      return `${not}“${term.value}”`;
    case 'field':
      return term.field === 'prefix'
        ? `${not}${tr(TEXT_LABELS.prefix)}: ${term.value}…`
        : `${tr(TEXT_LABELS[term.field])}: ${not}${term.value}`;
    case 'num':
      return `${not}${tr(NUMERIC_LABELS[term.field])} ${term.op} ${term.value}`;
    case 'flag':
      return `${not}${tr(FLAG_LABELS[term.flag])}`;
    case 'weather':
      return `${not}${WEATHER_LABELS[term.value] !== undefined ? tr(WEATHER_LABELS[term.value]) : `${tr('weather')} ${term.value}`}`;
  }
}
