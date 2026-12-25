import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { all, click, get, press, render, serve, settle, type } from './dom';
import { act, createElement, useState } from 'react';
import type { IndexMetaResponse, MapQueryRequest, ModeGroupCountItem, StatusFilterMode } from '../src/shared/apiTypes';
import type { MapWork } from '../src/shared/mapWork';
import { noOwnWords, type OwnWordFilter } from '../src/shared/ownWord';
import { savedSidebar, useLibraryFilters, type ExtraFilterState } from '../src/client/utils/useLibraryFilters';
import { PrefixSidebar } from '../src/client/components/PrefixSidebar';
import { OwnWordFields } from '../src/client/components/OwnWordChoice';
import { RateButton } from '../src/client/components/LearningTools';

const prefix = (name: string, count: number) => ({ prefix: name, label: name, modeGroupId: '', modeName: '', badgeColor: '#fff', count });
const group = (id: string, name: string, shortName: string, prefixes: ReturnType<typeof prefix>[]): ModeGroupCountItem =>
  ({ id, name, shortName, badgeColor: '#fff', isCustom: false, count: prefixes.reduce((n, p) => n + p.count, 0), prefixes });
const groups = [
  group('trenchwars', 'Trenchwars (TW / TTW)', 'Trenchwars', [prefix('tw_', 20), prefix('ttw_', 5)]),
  group('hns_zombie', 'Hide & Seek / Zombie / RPG', 'HNS & Zombie', [prefix('hns_', 4)]),
];

type Props = Parameters<typeof PrefixSidebar>[0];
/** The sidebar with filters that work, over a library with these numbers. */
async function sidebar(more: Partial<Props> = {}) {
  const selected: MapQueryRequest[] = [], toggled: Array<[string, boolean]> = [];
  function Whole() {
    const [statusFilter, onChangeStatusFilter] = useState<StatusFilterMode>(more.statusFilter ?? 'all');
    const [extraFilters, onChangeExtraFilters] = useState<ExtraFilterState>(more.extraFilters ?? { weather: 'any', requireColliders: false, requireWaypoints: false, requireCaseMismatch: false });
    const [aiMinStars, onChangeAiMinStars] = useState(0);
    const [works, onChangeWorks] = useState<MapWork[]>(more.works ?? []);
    const [view, setView] = useState(more.view ?? savedSidebar(undefined, {}));
    return createElement(PrefixSidebar, {
      totalMaps: 1300, customMapsCount: 1290, vanillaMapsCount: 10, brokenMapsCount: 0, duplicateMapsCount: 0, incompatibleMapsCount: 0, caseMismatchMapsCount: 0,
      favoriteMapsCount: 0, selectedCount: 0, userTags: [], onSearchTag() {}, modeGroups: groups, sources: [], unavailableSources: [], selectedModeGroupIds: [],
      selectedPrefixes: [], selectedSourceIds: [], onToggleModeGroup: (id, multi) => { toggled.push([id, multi]); }, onTogglePrefix: (id, multi) => { toggled.push([id, multi]); },
      onToggleSource() {}, onClearCategories() {}, onSelectMaps: (query) => { selected.push(query); }, onOpenPrefixStudio() {}, onOpenCaseTools() {}, aiCategories: [], views: [], suggestedViewName: '', onShowView() {}, onSaveView: async () => true, onRenameView: async () => true, onRemoveView() {}, onChangeOwnWord() {},
      onToggleAiCategory: (id, multi) => { toggled.push([id, multi]); }, aiRefreshKey: 0, ...more, statusFilter, onChangeStatusFilter, extraFilters, onChangeExtraFilters, aiMinStars, onChangeAiMinStars, works, onChangeWorks, view, onChangeView: (patch) => setView((now) => ({ ...now, ...patch })),
    });
  }
  await render(createElement(Whole));
  return { selected, toggled };
}
test('a saved view opens without the category and the folder that are gone, and names them', async () => {
  const meta = { modeGroups: groups, sources: [], scanStatus: { scanning: false } } as unknown as IndexMetaResponse;
  let filters!: ReturnType<typeof useLibraryFilters>;
  const Whole = () => { filters = useLibraryFilters({ aiMinStars: 2, searchQuery: 'x' }, meta); return null; };
  await render(createElement(Whole));
  let gone: string[] = [];
  await act(() => {
    gone = filters.openView({ id: 'v', name: 'Old', sortField: 'name', sortDir: 'asc', names: { custom_1: 'My arenas', src9: 'Old disk' },
      filters: { selectedModeGroupIds: ['custom_1', 'trenchwars'], selectedSourceIds: ['src9'], aiMinStars: 4, ownWord: 'nonsense' as 'excluded', works: ['fixed', 'nonsense' as 'merged'], statusFilter: 'custom' } });
  });
  assert.deepEqual(gone, ['My arenas', 'Old disk']);
  const { modeGroupIds, sourceIds, aiMinStars, ownWord, works, statusFilter, searchQuery } = filters.query;
  assert.deepEqual([works, filters.active.map(({ label }) => label).filter((label) => /1\.7\.1/.test(label)), savedSidebar(undefined, filters.remembered).tab], [['fixed'], ['Repaired for 1.7.1 (_f)'], 'ai']);
  assert.deepEqual([modeGroupIds, sourceIds, aiMinStars, ownWord, statusFilter, searchQuery], [['trenchwars'], undefined, 4, undefined, 'custom', undefined]);
});

const pressed = () => all('button').filter((one) => one.getAttribute('aria-pressed') === 'true').map((one) => one.textContent);

test('rows without a map are not there, but a filter that is on always is', async () => {
  await sidebar();
  assert.equal(all('button', /Problems|Missing files|Selected/).length, 0);
  assert.deepEqual(pressed(), ['All maps1,300', 'Modes (2)']);
});

test('a problem that filters the list stays in sight when its group is folded, also with nothing left in it', async () => {
  await sidebar({ statusFilter: 'broken', incompatibleMapsCount: 3 });
  assert.deepEqual(pressed(), ['Modes (2)', 'Missing files0']);
  assert.equal(all('button', /^Won't load/).length, 0);
  await click(get('button', 'Problems'));
  get('button', "Won't load in game3");
  assert.equal(all('button', /^Exact copies/).length, 0);
  await click(get('button', 'Missing files0'));
  assert.deepEqual(pressed(), ['All maps1,300', 'Modes (2)']);
});

test('the rarely used filters are folded and their number says how many are on', async () => {
  await sidebar({ favoriteMapsCount: 2, extraFilters: { weather: 'any', requireColliders: false, requireWaypoints: true, requireCaseMismatch: false } });
  assert.deepEqual(all('checkbox', /Favourites|colliders|waypoints/), []);
  await click(get('button', 'More filters1'));
  assert.equal(all('checkbox', /Letter case/).length, 0, 'no map has the fault');
  await click(get('checkbox', /^Favourites/));
  await type(get('field', 'Weather'), '3');
  await click(get('button', 'More filters3'));
  get('button', 'More filters3');
});

test('groups start folded, show a name that fits and give the whole one with the pointer', async () => {
  const { toggled, selected } = await sidebar();
  const rows = () => all('button').filter((one) => one.getAttribute('role') === 'button');
  assert.deepEqual(rows().map((row) => [row.querySelector('.truncate')!.textContent, row.title.split('\n')[0]]),
    [['Trenchwars (TW / TTW)', 'Trenchwars (TW / TTW)'], ['HNS & Zombie', 'Hide & Seek / Zombie / RPG']]);
  await click(get('button', 'Expand Trenchwars (TW / TTW)'));
  assert.deepEqual(rows().map((row) => row.querySelector('.truncate')!.textContent), ['Trenchwars (TW / TTW)', 'tw_', 'ttw_', 'HNS & Zombie']);
  await click(get('button', 'Select all maps of ttw_ (5)'));
  assert.deepEqual([selected, toggled], [[{ prefixes: ['ttw_'] }], []], 'the button does not change the filter');
  await press('Enter', { on: rows()[1], ctrlKey: true });
  await click(rows()[0]);
  assert.deepEqual(toggled, [['tw_', true], ['trenchwars', false]]);
});

test('the sidebar opens as it was left, and without that on the tab with the filter that is on', async () => {
  assert.equal(savedSidebar(undefined, {}).tab, 'modes');
  assert.equal(savedSidebar(undefined, { aiCategories: ['climb'] }).tab, 'ai');
  const left = savedSidebar({ tab: 'modes', groups: ['trenchwars', 7 as unknown as string], moreFilters: true, search: 'old' }, { aiCategories: ['climb'] });
  assert.deepEqual(left, { tab: 'modes', groups: ['trenchwars'], problems: false, moreFilters: true, search: '' });
  await sidebar({ view: left });
  get('button', 'Collapse Trenchwars (TW / TTW)');
  assert.ok(get('field', 'Weather'));
  await click(get('button', 'Collapse Trenchwars (TW / TTW)'));
  assert.equal(all('button', /^ttw_/).length, 0);
});

test('the search of the categories finds a prefix inside a folded group', async () => {
  await sidebar();
  await type(get('field', /^Search \(RSCS/), 'hns_');
  assert.ok(get('button', /^hns_/));
  assert.deepEqual(all('button', /^(Collapse|Expand) /), [], 'a search shows every prefix it finds, there is nothing to fold');
  await type(get('field', /^Search \(RSCS/), 'nothing');
  assert.match(document.body.textContent!, /No category or prefix has this in its name\./);
});

test('the rating filter works in both tabs, and a category of the AI tab can be selected as a whole', async (t: TestContext) => {
  const server = serve({ '/api/library/training/own-words': noOwnWords(), '/api/library/ai-categories': { available: true, total: 3, categories: [{ id: 'uncertain', count: 1, own: 0 }, { id: 'climb', count: 2, own: 1 }], works: { merged: 7, fixed: 11, renamed: 3984 } } });
  t.after(server.restore);
  const { selected } = await sidebar();
  const stars = () => all('field')[0] as HTMLSelectElement;
  await type(stars(), '4');
  await click(get('button', 'AI'));
  await settle();
  assert.equal(stars().value, '4');
  assert.equal(server.calls.find(({ path }) => path === '/api/library/ai-categories')!.query.get('minStars'), '4');
  await click(get('button', 'Select all maps of Climb (2)'));
  assert.deepEqual(selected, [{ aiCategories: ['climb'] }]);
  // What the program did with maps is asked beside the categories, and several answers add up
  const boxes = () => (all('checkbox', /_(o|f|7aa8e)\)/) as HTMLInputElement[]).map((box) => [box.closest('label')!.textContent, box.checked]);
  assert.deepEqual(boxes(), [['Merged layers (_o)7', false], ['Repaired for 1.7.1 (_f)11', false], ['Random ending (_7aa8e)3,984', false]]);
  await click(get('checkbox', /^Random ending/));
  await click(get('checkbox', /^Merged layers/));
  assert.deepEqual(boxes().map(([, on]) => on), [true, false, true]);
  await click(get('checkbox', /^Random ending/));
  assert.deepEqual(boxes().map(([, on]) => on), [true, false, false]);
});

test('his stars and his category are two questions with the number of maps behind each answer, and the excluded maps a choice of their own', async (t: TestContext) => {
  const server = serve({ '/api/library/training/own-words': { excluded: 1089, both: 2457, stars: 3, category: 731, neither: 12020 } });
  t.after(server.restore);
  let now: OwnWordFilter | undefined;
  const Whole = () => {
    const [value, onChange] = useState<OwnWordFilter>();
    now = value;
    return createElement(OwnWordFields, { value, onChange, refreshKey: 0 });
  };
  await render(createElement(Whole));
  await settle();
  const stars = () => get('field', 'My stars') as HTMLSelectElement, category = () => get('field', 'My category') as HTMLSelectElement;
  const texts = (field: HTMLSelectElement) => [...field.options].map((option) => option.textContent), excluded = () => get('checkbox', /^Excluded maps/) as HTMLInputElement;
  assert.deepEqual([texts(stars()), texts(category())], [['Every map', 'Given · 2,460', 'No stars · 12,751'], ['Every map', 'Chosen · 3,188', 'No category · 12,023']]);
  await type(stars(), 'without');
  assert.deepEqual(texts(category()), ['Every map', 'Chosen · 731', 'No category · 12,020'], 'the numbers follow the other answer');
  await type(category(), 'without');
  assert.deepEqual(now, { stars: 'without', category: 'without' });
  await click(excluded());
  assert.deepEqual([now, stars().value, category().value], ['excluded', '', '']);
  await type(category(), 'with');
  assert.deepEqual([now, excluded().checked], [{ category: 'with' }, false]);
  await type(category(), '');
  assert.equal(now, undefined);
});

test('a finished training puts a dot on the button of the ratings window until it is opened', async (t: TestContext) => {
  const server = serve({ '/api/admin/generator/results': { maps: [{ time: 5 }], scenery: [] } });
  t.after(server.restore);
  let opened = 0;
  const page = await render(createElement(RateButton, { onOpen: () => { opened++; } }));
  await settle();
  const dots = () => all('any', 'New training result').length;
  assert.equal(dots(), 1);
  await click(get('button', /Rate and sort/));
  assert.deepEqual([opened, dots()], [1, 0]);
  await page.close();
  await render(createElement(RateButton, { onOpen() {} }));
  await settle();
  assert.equal(dots(), 0);
});
