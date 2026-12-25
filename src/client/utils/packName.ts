import type { SavedFilters } from '@shared/savedViews';
import { parseSearchQuery } from '@shared/searchQuery';
import { locale, searchFilters, t, tName, tp } from '../i18n';
import { aiCategoryName, WORK_NAMES } from './modeNames';
import { ownWordParts, statusName } from './useLibraryFilters';

const MOST_LETTERS = 60;

/** "Capture the Flag (CTF)" is CTF, "Climb / Kreedz / Race" is Climb */
const short = (name: string) => /\(([A-Z]{2,5})\b/.exec(name)?.[1] ?? name.split(/ \/ | \(/)[0];

/** A name for the pack of the maps the list shows, made from its filters: "CTF 4 stars" */
export function packNameOf(filters: SavedFilters, nameOfGroup: (id: string) => string): string {
  const { statusFilter: status = 'all', aiMinStars: stars = 0, ownWord, searchQuery = '' } = filters;
  const words = [
    ...(filters.selectedModeGroupIds ?? []).map((id) => short(tName(nameOfGroup(id)))),
    ...(filters.selectedPrefixes ?? []).filter((prefix) => prefix !== '__none__'), ...(filters.selectedSubprefixes ?? []),
    ...(filters.aiCategories ?? []).map(aiCategoryName), ...(filters.works ?? []).map((work) => t(WORK_NAMES[work][0]).split(' (')[0]),
    ...parseSearchQuery(searchQuery, searchFilters()).terms.flatMap((term) => ('value' in term && typeof term.value === 'string' && !term.negate ? [term.value] : [])),
    ...(status === 'all' ? [] : [statusName(status)]), ...ownWordParts(ownWord).map(({ label }) => label),
    // Half a star counts like two of them: "4.5 stars", in Polish too
    ...(stars ? [tp(stars % 1 ? 2 : stars, 'stars_2', { n: stars.toLocaleString(locale) })] : []),
  ];
  // What Windows does not take in a file name, and the lines of the prefixes
  const name = words.join(' ').replace(/[\\/:*?"<>|_\s]+/g, ' ').trim().slice(0, MOST_LETTERS).trim();
  return name || t('whole_library');
}
