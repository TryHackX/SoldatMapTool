import './dom';
import assert from 'node:assert/strict';
import test from 'node:test';
import { changeFilter, filterRequest, moreFilters, NO_FILTERS, rememberedFilters, rememberFilters, type RatingFilters } from '../src/client/utils/ratingFilters';

const excludes = (category: string) => category === '6';
const choose = (...changes: Partial<RatingFilters>[]) => changes.reduce<RatingFilters>((filters, change) => changeFilter(filters, change, excludes), NO_FILTERS);
const on = (filters: RatingFilters) => Object.fromEntries(Object.entries(filters).filter(([key, value]) => value !== NO_FILTERS[key as keyof RatingFilters]));
const library = { query: { searchQuery: 'dust' }, ids: ['a', 'b'], activeId: 'a' };

test('a new filter switches off exactly the ones that contradict it', () => {
  const cases: [Partial<RatingFilters>[], object][] = [
    // Filters that go together stay
    [[{ category: '4' }, { ownStars: 'without' }, { order: 'best' }, { search: 'x' }], { category: '4', ownStars: 'without', order: 'best', search: 'x' }],
    [[{ ownStars: 'with' }, { stars: '4' }, { order: 'differs' }, { mode: 'climb' }], { ownStars: 'with', stars: '4', order: 'differs', mode: 'climb' }],
    [[{ ownCategory: 'without' }, { needsReview: true }, { uncertain: true }, { suggested: 'other' }], { ownCategory: 'without', needsReview: true, uncertain: true, suggested: 'other' }],
    [[{ noPrefix: true }, { aiMode: 'ctf' }, { excluded: true }], { noPrefix: true, aiMode: 'ctf', excluded: true }],
    // Stars and no stars
    [[{ order: 'best' }, { ownStars: 'with' }], { ownStars: 'with' }],
    [[{ ownStars: 'without' }, { stars: '3' }], { stars: '3' }],
    [[{ stars: '3' }, { order: 'weak' }], { order: 'weak' }],
    [[{ ownStars: 'without' }, { order: 'differs' }], { order: 'differs' }],
    // His category and none
    [[{ category: '4' }, { ownCategory: 'without' }], { ownCategory: 'without' }],
    [[{ needsReview: true }, { category: '4' }], { category: '4' }],
    [[{ mode: 'climb' }, { disagreement: true }], { disagreement: true }],
    [[{ excluded: true }, { mistakes: true }, { stars: '4' }], { mistakes: true, stars: '4' }],
    [[{ mistakes: true }, { ownCategory: 'without' }], { ownCategory: 'without' }],
    [[{ ownCategory: 'with' }, { uncertain: true }], { uncertain: true }],
    // Excluded maps have no estimate and stand in no queue
    [[{ order: 'best' }, { category: '6' }], { category: '6' }],
    [[{ excluded: true }, { category: '4' }], { category: '4' }],
    [[{ excluded: true }, { order: 'uncertain' }], { order: 'uncertain' }],
    // The two questions go together, and the excluded maps with neither of them
    [[{ ownStars: 'with' }, { ownCategory: 'without' }], { ownStars: 'with', ownCategory: 'without' }],
    [[{ ownStars: 'with' }, { ownCategory: 'with' }, { corrected: true }], { ownStars: 'with', ownCategory: 'with', corrected: true }],
    [[{ ownStars: 'without' }, { ownCategory: 'with' }, { excluded: true }], { excluded: true }],
    [[{ excluded: true }, { ownStars: 'with' }], { ownStars: 'with' }],
    [[{ excluded: true }, { ownCategory: 'with' }], { ownCategory: 'with' }],
    // The guess from the file name
    [[{ suggested: 'ctf' }, { needsReview: true }], { needsReview: true }],
    [[{ needsReview: true }, { disagreement: true }], { disagreement: true }],
    [[{ stale: true }, { order: 'best' }], { order: 'best' }],
  ];
  for (const [changes, left] of cases) assert.deepEqual(on(choose(...changes)), left, JSON.stringify(changes));
});

test('taking a filter away leaves the others alone', () => {
  assert.deepEqual(on(choose({ category: '4' }, { ownStars: 'without' }, { ownStars: '' })), { category: '4' });
  assert.deepEqual(on(choose({ order: 'best' }, { uncertain: true }, { uncertain: false })), { order: 'best' });
});

test('the request says each filter once, and only the ones behind "More filters" are counted', () => {
  const request = filterRequest(choose({ category: '4' }, { ownStars: 'without' }, { order: 'best' }, { noPrefix: true }, { aiMode: 'ctf' }), library);
  assert.deepEqual(JSON.parse(JSON.stringify(request)), { query: { searchQuery: 'dust' }, search: '', ownWord: { stars: 'without' }, categoryId: 4, qualityOrder: 'best', aiMode: 'ctf', noPrefix: true,
    rscsCandidates: false, needsReview: false, uncertain: false, disagreement: false, stale: false, corrected: false, excludedCopies: false, mistakes: false });
  assert.equal(moreFilters(choose({ category: '4' }, { ownStars: 'without' }, { noPrefix: true }, { aiMode: 'ctf' })), 2);
  assert.deepEqual(filterRequest(choose({ ownStars: 'with', ownCategory: 'without' }), library).ownWord, { stars: 'with', category: 'without' });
  assert.equal(filterRequest(choose({ excluded: true }), library).ownWord, 'excluded');
  assert.deepEqual(filterRequest(choose({ scope: 'pack' }), library).query, { statusFilter: 'in_pack', packMapIds: ['a', 'b'] });
  assert.equal(filterRequest(choose({ scope: 'current' }), library).onlyId, 'a');
  const special = filterRequest(choose({ candidates: 'db' }), library);
  assert.deepEqual([special.candidatesFor, special.rscsCandidates], ['db', false]);
});

test('the window remembers its filters, and the place only while the same maps are meant', () => {
  assert.deepEqual(rememberedFilters(library), { filters: NO_FILTERS, offset: 0 });
  const filters = choose({ category: '4' }, { ownStars: 'without' });
  rememberFilters(filters, filterRequest(filters, library), 36);
  assert.deepEqual(rememberedFilters(library), { filters, offset: 36 });
  assert.deepEqual(rememberedFilters({ ...library, query: { searchQuery: 'kz' } }), { filters, offset: 0 });
  const ticked = choose({ scope: 'pack' });
  rememberFilters(ticked, filterRequest(ticked, library), 18);
  assert.equal(rememberedFilters({ ...library, ids: [] }).filters.scope, 'results', 'nothing is ticked any more');
  sessionStorage.setItem('sms.training.filters', '{"filters":{"search":7,"category":"4"},"offset":"x"}');
  assert.deepEqual(on(rememberedFilters(library).filters), { category: '4' });
});

test('the filters remembered by the version before open as the same choice', () => {
  const opened = (show: string, labels = '') => {
    sessionStorage.setItem('sms.training.filters', JSON.stringify({ filters: { show, labels, search: 'kz' } }));
    return on(rememberedFilters(library).filters);
  };
  const search = 'kz';
  assert.deepEqual([opened(''), opened('unrated'), opened('rated'), opened('uncategorised'), opened('excluded')],
    [{ search }, { search, ownStars: 'without' }, { search, ownStars: 'with' }, { search, ownCategory: 'without' }, { search, excluded: true }]);
  assert.deepEqual([opened('', 'labelled'), opened('', 'unrated'), opened('', 'corrected')],
    [{ search, ownCategory: 'with' }, { search, ownStars: 'without', ownCategory: 'with' }, { search, corrected: true }]);
});
