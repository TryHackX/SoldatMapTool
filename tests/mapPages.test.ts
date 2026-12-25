import assert from 'node:assert/strict';
import { test } from 'node:test';
import './dom';
import { MapPages, PAGE_SIZE } from '../src/client/utils/mapPages';
import type { MapCompactEntry, MapQueryRequest } from '../src/shared/apiTypes';

const turn = () => new Promise((done) => { setTimeout(done, 0); });

/** The pages over a library of 2000 maps. Answers wait until `answer` lets them go. */
function library() {
  let maps = Array.from({ length: 2000 }, (_, i) => 'm' + i), state = 0, stopped = false;
  const asked: MapQueryRequest[] = [], waiting: Array<() => void> = [], events: string[] = [];
  let broken: (request: MapQueryRequest) => boolean = () => false;
  const pages = new MapPages({
    changed() {}, rows() {},
    outdated: () => events.push('outdated'),
    open: (id) => events.push('open ' + id),
  }, async (request) => {
    asked.push(request);
    const offset = request.offset ?? 0, index = String(state);
    const list = request.statusFilter === 'in_pack' ? maps.filter((id) => request.packMapIds!.includes(id)) : maps;
    const items = list.slice(offset, offset + request.limit!).map((id) => ({ id }) as MapCompactEntry);
    if (stopped) await new Promise<void>((done) => waiting.push(done));
    if (broken(request)) throw new Error('no answer');
    return { items, totalFiltered: list.length, offset, limit: request.limit!, index, ...(request.locateId ? { locatedIndex: list.indexOf(request.locateId) } : {}) };
  });
  return {
    pages, asked, events,
    change: (next: (maps: string[]) => string[]) => { maps = next(maps); state++; },
    hold: () => { stopped = true; },
    answer: async () => { stopped = false; for (const go of waiting.splice(0)) go(); await turn(); },
    fail: (when: typeof broken) => { broken = when; },
  };
}
const offsets = (asked: MapQueryRequest[]) => asked.splice(0).map((request) => request.offset);

test('after a deletion the rows stay until the first page and the one on the screen are both there', async () => {
  const { pages, asked, change, hold, answer } = library();
  pages.activeId = 'm0';
  await pages.read({});
  pages.ensure(1000, 1020);
  await turn();
  pages.select('m1010', 1010);
  assert.deepEqual(offsets(asked), [0, 2 * PAGE_SIZE]);

  change((maps) => maps.filter((id) => id !== 'm1009'));
  hold();
  const read = pages.read({});
  assert.deepEqual(offsets(asked), [0, 2 * PAGE_SIZE], 'asked for at the same time');
  assert.equal(pages.at(1010)?.id, 'm1010', 'the old rows');
  await answer();
  await read;
  assert.deepEqual([pages.at(1009)?.id, pages.activeIndex, pages.total], ['m1010', 1009, 1999]);
  assert.deepEqual(pages.jump, { to: 'active' }, 'nothing asks for another place');
  assert.equal(asked.length, 0);
});

test('the first list and a map opened from elsewhere show the open map, another filter the top', async () => {
  const { pages, asked } = library();
  pages.activeId = 'm1500';
  await pages.read({});
  assert.deepEqual([pages.activeIndex, pages.jump.to], [1500, 'active']);
  const start = pages.jump;
  await pages.read({});
  assert.equal(pages.jump, start, 'the same list keeps its place');
  await pages.read({ sortField: 'polys' });
  assert.deepEqual([pages.activeIndex, pages.jump.to], [1500, 'top']);

  assert.equal(pages.show('m3'), true);
  assert.deepEqual([pages.activeIndex, pages.jump.to], [3, 'active']);
  offsets(asked);
  assert.equal(pages.show('m900'), false, 'its row was never loaded');
  await pages.read({ sortField: 'polys' }, true);
  assert.deepEqual([pages.activeIndex, pages.jump.to], [900, 'active']);
});

test('a library that is empty at the start goes to the open map once it is read', async () => {
  const { pages, change } = library();
  change(() => []);
  pages.activeId = 'm700';
  await pages.read({});
  const empty = pages.jump;
  change(() => Array.from({ length: 900 }, (_, i) => 'm' + i));
  await pages.read({});
  assert.notEqual(pages.jump, empty);
  assert.deepEqual([pages.activeIndex, pages.jump.to], [700, 'active']);
});

test('without an open map the first one of the list is opened', async () => {
  const { pages, events } = library();
  await pages.read({});
  assert.deepEqual([events, pages.activeId, pages.activeIndex], [['open m0'], 'm0', 0]);
});

test('a tick less in the view of the selected maps keeps the place', async () => {
  const { pages } = library();
  const view = (ids: string[]) => ({ statusFilter: 'in_pack', packMapIds: ids }) as MapQueryRequest;
  await pages.read(view(['m1', 'm2', 'm3']));
  const before = pages.jump;
  await pages.read(view(['m1', 'm3']));
  assert.deepEqual([pages.total, pages.at(1)?.id, pages.jump === before], [2, 'm3', true]);
});

test('pages of two states of the library are never put together', async () => {
  const { pages, events, change, hold, answer } = library();
  await pages.read({});
  pages.ensure(1000, 1020);
  await turn();
  events.length = 0;
  hold();
  const read = pages.read({});
  await answer();
  await read;
  assert.deepEqual(events, []);
  change((maps) => maps.slice(5));
  pages.ensure(1700, 1720);
  await turn();
  assert.deepEqual([events, pages.at(1700)], [['outdated'], undefined]);
  assert.equal(await pages.ids(1690, 1710), undefined);
});

test('a page that fails leaves the others, a filter that fails shows nothing of the list before', async () => {
  const { pages, fail } = library();
  await pages.read({});
  fail((request) => request.offset === 2 * PAGE_SIZE);
  pages.ensure(790, 810);
  await turn();
  assert.deepEqual([pages.error, pages.at(790)?.id, pages.at(810)], ['no answer', 'm790', undefined]);
  fail(() => false);
  await pages.read({});
  assert.deepEqual([pages.error, pages.at(810)?.id], [null, 'm810']);
  fail(() => true);
  await pages.read({});
  assert.deepEqual([pages.error, pages.total, pages.at(810)?.id], ['no answer', 2000, 'm810'], 'the same list stays');
  await pages.read({ searchQuery: 'x' });
  assert.deepEqual([pages.error, pages.total, pages.at(810)], ['no answer', 0, undefined]);
});

test('an answer that comes after the next question is dropped', async () => {
  const { pages, hold, answer } = library();
  hold();
  const first = pages.read({}), second = pages.read({ statusFilter: 'in_pack', packMapIds: ['m7'] });
  await answer();
  await Promise.all([first, second]);
  assert.deepEqual([pages.total, pages.at(0)?.id], [1, 'm7']);
});
