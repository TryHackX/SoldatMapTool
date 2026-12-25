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
    [[{ category: '4' }, { show: 'unrated' }, { order: 'best' }, { search: 'x' }], { category: '4', show: 'unrated', order: 'best', search: 'x' }],
    [[{ show: 'rated' }, { stars: '4' }, { order: 'differs' }, { mode: 'climb' }], { show: 'rated', stars: '4', order: 'differs', mode: 'climb' }],
    [[{ show: 'uncategorised' }, { needsReview: true }, { uncertain: true }, { suggested: 'other' }], { show: 'uncategorised', needsReview: true, uncertain: true, suggested: 'other' }],
    [[{ noPrefix: true }, { aiMode: 'ctf' }, { show: 'excluded' }], { noPrefix: true, aiMode: 'ctf', show: 'excluded' }],
    // Stars and no stars
    [[{ order: 'best' }, { show: 'rated' }], { show: 'rated' }],
    [[{ show: 'unrated' }, { stars: '3' }], { stars: '3' }],
    [[{ stars: '3' }, { order: 'weak' }], { order: 'weak' }],
    [[{ show: 'unrated' }, { order: 'differs' }], { order: 'differs' }],
    // His category and none
    [[{ category: '4' }, { show: 'uncategorised' }], { show: 'uncategorised' }],
    [[{ needsReview: true }, { category: '4' }], { category: '4' }],
    [[{ mode: 'climb' }, { disagreement: true }], { disagreement: true }],
    [[{ show: 'excluded' }, { mistakes: true }, { stars: '4' }], { mistakes: true, stars: '4' }],
    [[{ mistakes: true }, { show: 'uncategorised' }], { show: 'uncategorised' }],
    [[{ labels: 'labelled' }, { uncertain: true }], { uncertain: true }],
    // Excluded maps have no estimate and stand in no queue
    [[{ order: 'best' }, { category: '6' }], { category: '6' }],
    [[{ show: 'excluded' }, { category: '4' }], { category: '4' }],
    [[{ show: 'excluded' }, { order: 'uncertain' }], { order: 'uncertain' }],
    // One state of the labels at a time
    [[{ show: 'rated' }, { labels: 'corrected' }], { labels: 'corrected' }],
    [[{ labels: 'labelled' }, { show: 'excluded' }], { show: 'excluded' }],
    // The guess from the file name
    [[{ suggested: 'ctf' }, { needsReview: true }], { needsReview: true }],
    [[{ needsReview: true }, { disagreement: true }], { disagreement: true }],
    [[{ stale: true }, { order: 'best' }], { order: 'best' }],
  ];
  for (const [changes, left] of cases) assert.deepEqual(on(choose(...changes)), left, JSON.stringify(changes));
});

test('taking a filter away leaves the others alone', () => {
  assert.deepEqual(on(choose({ category: '4' }, { show: 'unrated' }, { show: '' })), { category: '4' });
  assert.deepEqual(on(choose({ order: 'best' }, { uncertain: true }, { uncertain: false })), { order: 'best' });
});

test('the request says each filter once, and only the ones behind "More filters" are counted', () => {
  const request = filterRequest(choose({ category: '4' }, { show: 'unrated' }, { order: 'best' }, { noPrefix: true }, { aiMode: 'ctf' }), library);
  assert.deepEqual(JSON.parse(JSON.stringify(request)), { query: { searchQuery: 'dust' }, search: '', categoryId: 4, rating: 0, qualityOrder: 'best', aiMode: 'ctf', noPrefix: true,
    rscsCandidates: false, needsReview: false, uncertain: false, disagreement: false, stale: false, excludedCopies: false, mistakes: false });
  assert.equal(moreFilters(choose({ category: '4' }, { show: 'unrated' }, { noPrefix: true }, { aiMode: 'ctf' })), 2);
  assert.equal(filterRequest(choose({ show: 'uncategorised' }), library).categoryId, 0);
  assert.equal(filterRequest(choose({ show: 'excluded' }), library).labelState, 'excluded');
  assert.deepEqual(filterRequest(choose({ scope: 'pack' }), library).query, { statusFilter: 'in_pack', packMapIds: ['a', 'b'] });
  assert.equal(filterRequest(choose({ scope: 'current' }), library).onlyId, 'a');
  const special = filterRequest(choose({ candidates: 'db' }), library);
  assert.deepEqual([special.candidatesFor, special.rscsCandidates], ['db', false]);
});

test('the window remembers its filters, and the place only while the same maps are meant', () => {
  assert.deepEqual(rememberedFilters(library), { filters: NO_FILTERS, offset: 0 });
  const filters = choose({ category: '4' }, { show: 'unrated' });
  rememberFilters(filters, filterRequest(filters, library), 36);
  assert.deepEqual(rememberedFilters(library), { filters, offset: 36 });
  assert.deepEqual(rememberedFilters({ ...library, query: { searchQuery: 'kz' } }), { filters, offset: 0 });
  const ticked = choose({ scope: 'pack' });
  rememberFilters(ticked, filterRequest(ticked, library), 18);
  assert.equal(rememberedFilters({ ...library, ids: [] }).filters.scope, 'results', 'nothing is ticked any more');
  sessionStorage.setItem('sms.training.filters', '{"filters":{"search":7,"category":"4"},"offset":"x"}');
  assert.deepEqual(on(rememberedFilters(library).filters), { category: '4' });
});
