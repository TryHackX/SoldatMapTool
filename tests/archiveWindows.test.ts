import { all, click, get, render, serve, settle, type as enter, unnamed } from './dom';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { ArchiveCleanerPanel } from '../src/client/components/ArchiveCleanerPanel';
import { ArchiveInspector } from '../src/client/components/ArchiveInspector';
import { LibraryToolsModal } from '../src/client/components/LibraryToolsModal';
import { PackBuilderModal } from '../src/client/components/PackBuilderModal';
import { SettingsModal } from '../src/client/components/SettingsModal';
import { speak } from '../src/client/i18n';
import type { ArchiveCleanerJob } from '../src/shared/archiveCleanerTypes';
import { packNameOf } from '../src/client/utils/packName';
import { ENGLISH } from '../src/shared/i18n';
import { POLISH } from './helpers';

const ONE_MAP = ['ctf_a'];
const jobs = '/api/archive-cleaner/jobs';
const text = () => document.body.textContent!;
const emptyPreview = { files: [], missingWarnings: [], collisionWarnings: [] };
const packBuilder = (props: Partial<Parameters<typeof PackBuilderModal>[0]> = {}) => createElement(PackBuilderModal, { open: true, onClose: () => {},
  packMapIds: ONE_MAP, getMapLabelById: (id: string) => id, onRemoveMapFromPack: () => {}, onClearPack: () => {}, shownCount: 0, onAddAllShown: async () => {}, ...props });

test('Clean archive leaves deleted and excluded maps out unless asked, and says how many', async (t) => {
  let job: ArchiveCleanerJob | null = null;
  const { calls, restore } = serve({
    [`GET ${jobs}/current`]: () => Response.json(job),
    [`POST ${jobs}`]: (body: unknown) => (job = { id: 'one', status: 'ready', ...(body as object),
      summary: { maps: 9, readyMaps: 4, unresolvedMaps: 0, duplicateMaps: 1, leftOutMaps: 3, assets: 0, duplicateAssets: 0, renamedAssets: 0, issues: 0 } } as ArchiveCleanerJob),
  });
  t.after(restore);
  await render(createElement(ArchiveCleanerPanel, { onMetaUpdated: () => {} }));
  await settle();
  const include = get('checkbox', /Also maps you deleted or excluded/) as HTMLInputElement;
  assert.equal(include.checked, false);
  await enter(get('field', 'Source archive folder'), 'C:\\archive');
  await click(get('button', 'Analyse archive'));
  await settle();
  assert.equal((calls.at(-1)!.body as ArchiveCleanerJob).includeRemoved, false);
  assert.match(document.body.textContent!, /Left out: deleted or excluded3/);
  assert.equal(get('link', 'Left out maps (CSV)').getAttribute('href'), `${jobs}/one/left-out.csv`);
  assert.equal((get('button', 'Export clean copy') as HTMLButtonElement).disabled, false);
  // Another choice needs another analysis before the export.
  await click(include);
  assert.equal((get('button', 'Export clean copy') as HTMLButtonElement).disabled, true);
  await click(get('button', 'Analyse archive'));
  await settle();
  assert.equal((calls.at(-1)!.body as ArchiveCleanerJob).includeRemoved, true);
});

const summary = { maps: 9, readyMaps: 4, unresolvedMaps: 1, duplicateMaps: 1, assets: 0, duplicateAssets: 0, renamedAssets: 0, issues: 1,
  storedBytes: 3 * 1024 ** 3, exportBytes: 2 * 1024 ** 3 };
const finished = (more: object) => ({ id: 'one', source: 'C:\\archive', includeLoose: true, includeArchives: true, status: 'ready', summary, ...more });

test('a ready analysis says what it takes on the disk and can be discarded', async (t) => {
  const { calls, restore } = serve({ [`GET ${jobs}/current`]: finished({}), [`DELETE ${jobs}/one`]: () => Response.json(null) });
  t.after(restore);
  await render(createElement(ArchiveCleanerPanel, { onMetaUpdated: () => {} }));
  await settle();
  assert.match(text(), /exports\/clean-archives and needs 2\.0 GB.*it takes 3\.0 GB on the disk/);
  await click(get('button', 'Discard'));
  await settle();
  assert.equal(calls.at(-1)!.path, `${jobs}/one`);
  assert.doesNotMatch(text(), /Analysis ready/);
  assert.equal((get('field', 'Source archive folder') as HTMLInputElement).value, 'C:\\archive');
});

test('the cancel button says that it was heard', async (t) => {
  const { restore } = serve({ [`GET ${jobs}/current`]: finished({ status: 'scanning', summary: undefined }),
    [`POST ${jobs}/one/cancel`]: finished({ status: 'scanning', summary: undefined, cancelling: true }) });
  t.after(restore);
  await render(createElement(ArchiveCleanerPanel, { onMetaUpdated: () => {} }));
  await settle();
  await click(get('button', 'Cancel archive job'));
  await settle();
  assert.equal((get('button', 'Cancelling…') as HTMLButtonElement).disabled, true);
});

test('a finished job without its folder offers the reports and nothing that needs the folder', async (t) => {
  let job = finished({ status: 'complete', outputPath: 'C:\\out', versionsReport: true });
  let answers = true;
  const { restore } = serve({ [`GET ${jobs}/current`]: () => job, '/api/system/open-path': () => {
    if (!answers) throw new TypeError('Failed to fetch');
    return Response.json({ error: 'Path does not exist.' }, { status: 404 });
  } });
  t.after(restore);
  const said: string[] = [], alert = window.alert;
  window.alert = (message) => { said.push(message); };
  t.after(() => { window.alert = alert; });
  const page = await render(createElement(ArchiveCleanerPanel, { onMetaUpdated: () => {} }));
  await settle();
  assert.equal(all('link', /game ZIP|Map versions/).length, 2);
  await click(get('button', 'Open folder'));
  await settle();
  assert.deepEqual(said, ['Could not open the folder: Path does not exist.']);
  answers = false;
  await click(get('button', 'Open folder'));
  await settle();
  assert.match(said[1], /^Could not open the folder: the program does not answer/);
  await page.close();
  job = finished({ status: 'complete', outputMissing: true });
  await render(createElement(ArchiveCleanerPanel, { onMetaUpdated: () => {} }));
  await settle();
  assert.match(text(), /The exported folder was moved or deleted\. Analyse the archive again/);
  assert.equal(all('button', /Open folder|Add exported maps/).length + all('link', /game ZIP|Map versions/).length, 0);
  assert.deepEqual(all('link').map((link) => link.getAttribute('href')), [`${jobs}/one/report`, `${jobs}/one/review.csv`]);
});

test('the clean-up window shows near copies, the bin and unused sceneries, the rest under More, exact copies only when there are some', async (t) => {
  const { restore } = serve({ '/api/library/manage': { enabled: true }, [`GET ${jobs}/current`]: () => Response.json(null) });
  t.after(restore);
  const tools = (props: object) => createElement(LibraryToolsModal, { open: true, onClose: () => {}, initialTab: 'near', libraryReady: true, onMetaUpdated: () => {}, similarity: { ids: [], query: {}, totalFiltered: 0, activeId: null, onOpenMap() {}, onCompare() {} }, ...props });
  const page = await render(tools({}));
  await settle();
  const tabs = () => all('button').filter((button) => button.hasAttribute('aria-pressed')).map((button) => button.textContent);
  assert.deepEqual(tabs(), ['Near copies', 'Bin', 'Unused sceneries']);
  assert.doesNotMatch(text(), /more than once/);
  await click(get('button', 'More'));
  assert.deepEqual(tabs(), ['Near copies', 'Bin', 'Unused sceneries', 'Faults in maps', 'Names with a random ending', 'Similar pictures', 'Letter case (Linux)', 'Clean archive']);
  await page.rerender(tools({ exactCopies: 2 }));
  assert.match(text(), /2 map files are in the library more than once\./);
  await page.close();
  const early = await render(tools({ libraryReady: false }));
  await settle();
  assert.match(text(), /The maps are still being read/);
  await early.rerender(tools({ libraryReady: true }));
  assert.doesNotMatch(text(), /The maps are still being read/);
  await early.close();
  await render(tools({ initialTab: 'archive', libraryReady: false }));
  await settle();
  assert.equal(get('button', 'Clean archive').getAttribute('aria-pressed'), 'true');
});

test('after an extraction the window names the files left out and where replaced ones are', async (t) => {
  const { restore } = serve({
    '/api/packs/inspect-archive': { archivePath: 'C:\\pack.zip', fileName: 'pack.zip', totalFiles: 2, mapFiles: 1, maps: [], files: [] },
    '/api/packs/extract-archive': { outputPath: 'C:\\out', skippedNames: ['maps/a?b.pms', 'maps/con.pms'], replaced: 1, backupDir: 'C:\\backups\\today', meta: {} },
  });
  t.after(restore);
  await render(createElement(ArchiveInspector, { onMetaUpdated: () => {}, onBusy: () => {} }));
  await enter(get('field', /Path to a \.zip/), 'C:\\pack.zip');
  await click(get('button', 'Analyse'));
  await settle();
  await click(get('button', /Extract/));
  await settle();
  assert.match(document.body.textContent!, /1 file had other content here\. Your version is in C:\\backups\\today/);
  assert.match(document.body.textContent!, /2 files left out, this system cannot use their names: maps\/a\?b\.pms, maps\/con\.pms/);
});

test('a .smap that is already there is replaced only after a yes, and another option drops the question', async (t) => {
  const file = 'C:\\packs\\ctf_a.smap';
  const { calls, restore } = serve({
    '/api/pack-presets': { presets: [] },
    '/api/packs/preview': emptyPreview,
    '/api/packs/build': (body: unknown) => (body as { replaceFile?: string }).replaceFile === file
      ? { outputPath: file, fileName: 'ctf_a.smap', sizeBytes: 5, fileCount: 1, downloadUrl: null, warnings: [] }
      : Response.json({ error: 'exists', existingFile: file }, { status: 409 }),
  });
  t.after(restore);
  const builds = () => calls.filter((call) => call.path === '/api/packs/build').map((call) => (call.body as { replaceFile?: string }).replaceFile);
  await render(packBuilder());
  await settle();
  await click(get('button', /^Build the pack .*map/));
  await settle();
  assert.match(document.body.textContent!, /already has the file C:\\packs\\ctf_a\.smap/);
  await enter(get('field', 'Pack name'), 'Other');
  await settle();
  assert.equal(all('button', 'Replace the file').length, 0);
  await click(get('button', /^Build the pack .*map/));
  await settle();
  await click(get('button', 'Replace the file'));
  await settle();
  assert.deepEqual(builds(), [undefined, undefined, file]);
  assert.match(document.body.textContent!, /Created: ctf_a\.smap/);
});

test('an empty pack says how to add maps and offers the maps the list shows', async (t) => {
  const { calls, restore } = serve({ '/api/pack-presets': { presets: [] } });
  t.after(restore);
  let added = 0;
  const page = await render(packBuilder({ packMapIds: [], shownCount: 2, onAddAllShown: async () => { added++; } }));
  await settle(250);
  assert.match(text(), /Tick maps in the list, or add all maps it shows now\./);
  assert.doesNotMatch(text(), /No files to show/);
  await click(get('button', 'Add the 2 maps shown in the list'));
  assert.equal(added, 1);
  await page.rerender(packBuilder({ packMapIds: [], shownCount: 2, onAddAllShown: () => Promise.reject(new Error('The maps are being read.')) }));
  await click(get('button', 'Add the 2 maps shown in the list'));
  assert.match(text(), /Could not select the maps: The maps are being read\./, 'the window itself says what went wrong');
  await page.rerender(packBuilder({ packMapIds: [], shownCount: 0 }));
  assert.equal(all('button', /shown in the list/).length, 0);
  assert.ok(!calls.some((call) => call.path === '/api/packs/preview'));
});

test('the name of a pack says what the filters show, in words a file name takes', () => {
  const groups: Record<string, string> = { ctf: 'Capture the Flag (CTF)', climb: 'Climb / Kreedz / Race' }, name = (filters: Parameters<typeof packNameOf>[0]) => packNameOf(filters, (id) => groups[id]);
  assert.equal(name({ selectedModeGroupIds: ['ctf'], aiMinStars: 4 }), 'CTF 4 stars');
  assert.equal(name({ selectedModeGroupIds: ['climb', 'ctf'], ownWord: { stars: 'without', category: 'with' } }), 'Climb CTF Without my stars With my category');
  assert.equal(name({ selectedPrefixes: ['ctf_', '__none__'], aiMinStars: 1, statusFilter: 'favorites' }), 'ctf Favourites 1 star');
  assert.equal(name({ searchQuery: 'snow uses:"a/b.png" -ice polys>300' }), 'snow a b.png');
  assert.equal(name({ searchQuery: 'x'.repeat(200) }).length, 60);
  assert.equal(name({}), 'Whole library');
  speak({ id: 'pl', name: 'Polski', locale: 'pl-PL', texts: POLISH });
  try { assert.equal(name({ selectedModeGroupIds: ['ctf'], aiMinStars: 4.5 }), 'CTF 4,5 gwiazdki'); } finally { speak(ENGLISH); }
});

test('a pack of the maps a filter shows gets a name made from it, which goes again with them', async (t) => {
  t.after(serve({ '/api/pack-presets': { presets: [] }, '/api/packs/preview': emptyPreview }).restore);
  const page = await render(packBuilder({ suggestedName: 'CTF 4 stars' })), name = () => (get('field', 'Pack name') as HTMLInputElement).value;
  assert.equal(name(), 'CTF 4 stars');
  await page.rerender(packBuilder());
  assert.equal(name(), 'Soldat_MapPack');
  await enter(get('field', 'Pack name'), 'Mine');
  await page.rerender(packBuilder({ open: false }));
  await page.rerender(packBuilder());
  assert.equal(name(), 'Mine', 'a name he typed stays');
});

test('a pack of more than 500 maps says its size first and is built after a yes', async (t) => {
  let counted = () => {};
  const counting = new Promise<void>((done) => { counted = done; });
  const { calls, restore } = serve({
    '/api/pack-presets': { presets: [] }, '/api/packs/build': { warnings: [] },
    '/api/packs/preview': async () => { await counting; return { ...emptyPreview, totalFilesCount: 1234, totalUncompressedBytes: 3 * 1024 ** 3 }; },
  });
  t.after(restore);
  const builds = () => calls.filter((call) => call.path === '/api/packs/build').length;
  await render(packBuilder({ packMapIds: Array.from({ length: 501 }, (_, i) => 'ctf_' + i) }));
  assert.ok((get('button', 'Counting the size…') as HTMLButtonElement).disabled);
  counted();
  for (let i = 0; i < 100 && !all('button', 'Build the pack (501 maps)').length; i++) await settle(50);
  await click(get('button', 'Build the pack (501 maps)'));
  assert.match(text(), /This is a large pack: 501 maps with 1,234 files, 3\.0 GB before packing\./);
  assert.equal(builds(), 0);
  await click(get('button', 'Cancel'));
  assert.equal(all('button', 'Build it').length, 0);
  await click(get('button', 'Build the pack (501 maps)'));
  await click(get('button', 'Build it'));
  await settle();
  assert.equal(builds(), 1);
});

test('the preview is asked again for what changes the pack, not while the name or the folder is typed', async (t) => {
  const { calls, restore } = serve({ '/api/pack-presets': { presets: [] }, '/api/packs/preview': emptyPreview, '/api/packs/build': { warnings: [] } });
  t.after(restore);
  const previews = () => calls.filter((call) => call.path === '/api/packs/preview').map((call) => call.body as { packName: string; customOutputFolder?: string });
  await render(packBuilder());
  await settle(250);
  assert.equal(previews().length, 1);
  const name = get('field', 'Pack name');
  await enter(name, 'Server');
  await enter(get('field', /Default project folder/), 'C:\\packs');
  assert.equal(previews().length, 1);
  await click(get('button', /^Build the pack .*map/));
  await settle();
  const built = calls.find((call) => call.path === '/api/packs/build')!.body as { packName: string; customOutputFolder: string };
  assert.deepEqual([built.packName, built.customOutputFolder], ['Server', 'C:\\packs']);
  await settle(250);
  assert.deepEqual(previews().map((body) => [body.packName, body.customOutputFolder]), [['Soldat_MapPack', undefined], ['Server', undefined]]);
});

test('clearing the list while its preview is loading leaves nothing loading and no old error', async (t) => {
  let fail = false;
  const { restore } = serve({ '/api/pack-presets': { presets: [] },
    '/api/packs/preview': () => (fail ? Response.json({ error: 'broken preview' }, { status: 400 }) : new Promise(() => {})) });
  t.after(restore);
  const page = await render(packBuilder());
  await settle(250);
  assert.match(text(), /recalculating/);
  await page.rerender(packBuilder({ packMapIds: [] }));
  assert.doesNotMatch(text(), /recalculating/);
  fail = true;
  await page.rerender(packBuilder());
  await settle(250);
  assert.match(text(), /broken preview/);
  await page.rerender(packBuilder({ packMapIds: [] }));
  assert.doesNotMatch(text(), /broken preview/);
});

test('a pack another program holds open can be tried again with the same yes', async (t) => {
  const file = 'C:\\packs\\ctf_a.smap';
  let held = true;
  const { calls, restore } = serve({ '/api/pack-presets': { presets: [] }, '/api/packs/preview': emptyPreview,
    '/api/packs/build': (body: unknown) => !(body as { replaceFile?: string }).replaceFile ? Response.json({ error: 'exists', existingFile: file }, { status: 409 })
      : held ? Response.json({ error: 'Another program has ctf_a.smap open.' }, { status: 423 })
      : { outputPath: file, fileName: 'ctf_a.smap', sizeBytes: 5, fileCount: 1, downloadUrl: null, warnings: [] } });
  t.after(restore);
  await render(packBuilder());
  await settle(250);
  await click(get('button', /^Build the pack .*map/));
  await settle();
  await click(get('button', 'Replace the file'));
  await settle();
  assert.match(text(), /Another program has ctf_a\.smap open\./);
  held = false;
  await click(get('button', 'Try again'));
  await settle();
  assert.equal((calls.at(-1)!.body as { replaceFile?: string }).replaceFile, file);
  assert.match(text(), /Created: ctf_a\.smap/);
  assert.equal(all('button', 'Try again').length, 0);
});

test('the archive window counts every map, says that it is working, and shows only the latest analysis', async (t) => {
  const answers: Record<string, (value: unknown) => void> = {};
  const { restore } = serve({
    '/api/packs/inspect-archive': (body: unknown) => new Promise((done) => { answers[(body as { archivePath: string }).archivePath] = done; }),
  });
  t.after(restore);
  const found = (fileName: string) => ({ archivePath: fileName, fileName, totalFiles: 25, mapFiles: 20, files: [],
    maps: Array.from({ length: 17 }, (_, i) => ({ name: 'ctf_' + i, title: '', polygons: 1, props: 1, texture: 'a.bmp' })) });
  await render(createElement(ArchiveInspector, { onMetaUpdated: () => {}, onBusy: () => {} }));
  const field = get('field', /Path to a \.zip/);
  await enter(field, 'first.zip');
  await click(get('button', 'Analyse'));
  assert.equal((get('button', 'Analysing...') as HTMLButtonElement).disabled, true);
  await enter(field, 'second.zip');
  await click(get('button', 'Analyse'));
  answers['first.zip'](found('first.zip'));
  await settle();
  assert.equal(all('button', 'Analysing...').length, 1);
  assert.doesNotMatch(text(), /Archive: first/);
  answers['second.zip'](found('second.zip'));
  await settle();
  assert.match(text(), /Archive: second\.zip • 20 maps • 25 files in total/);
  assert.match(text(), /Maps in the archive \(20\)17 of them previewed below/);
  await enter(field, 'third.zip');
  assert.equal(all('button', /^Extract/).length, 0);
});

test('Save in the settings keeps the source of a pack that was just extracted there', async (t) => {
  const { restore } = serve({
    '/api/packs/inspect-archive': { archivePath: 'pack.zip', fileName: 'pack.zip', totalFiles: 1, mapFiles: 1, maps: [], files: [] },
    '/api/packs/extract-archive': { outputPath: 'C:\\out', skippedNames: [], replaced: 0, backupDir: null,
      meta: { extraSources: [{ id: 'old', path: 'C:\\old', label: 'Old', recursive: true, enabled: true }, { id: 'extra_1', path: 'C:\\out\\maps', label: 'pack', recursive: true, enabled: true }] } },
    '/api/languages': [],
    '/api/own-work': { copies: [], folder: '' },
  });
  t.after(restore);
  const saved: string[][] = [];
  await render(createElement(SettingsModal, { open: true, onClose: () => {}, wrong: 0, onShowBadMaps() {}, soldatPath: 'C:\\Soldat', management: { enabled: false, atOnce: false, change: async () => {} },
    extraSources: [{ id: 'old', path: 'C:\\old', label: 'Old', recursive: true, enabled: true }], onMetaUpdated: () => {}, onRestored: () => {}, unavailableSources: [],
    onSaveConfig: async (_path, sources) => { saved.push(sources.map((source) => source.id)); } }));
  await settle();
  assert.ok(get('dialog', 'Settings'));
  assert.ok(get('field', 'Main Soldat / OpenSoldat installation folder'));
  assert.deepEqual(unnamed(), []);
  await enter(get('field', /Path to a \.zip/), 'pack.zip');
  await click(get('button', 'Analyse'));
  await settle();
  await click(get('button', /^Extract/));
  await settle();
  await click(get('button', 'Save the folders and read them'));
  await settle();
  assert.deepEqual(saved, [['old', 'extra_1']]);
});

test('a clean-up list that cannot be loaded says why and does not go on loading', async (t) => {
  let broken = true;
  const { restore } = serve({
    '/api/library/duplicates': () => (broken ? Response.json({ error: 'disk unplugged' }, { status: 500 }) : { groups: [], totalGroups: 0, totalRemovable: 0 }),
    '/api/library/case-mismatches': () => Response.json({ error: 'no names' }, { status: 500 }),
    '/api/library/unused-scenery': () => new Promise(() => {}),
    '/api/library/manage': { enabled: true },
  });
  t.after(restore);
  await render(createElement(LibraryToolsModal, { open: true, onClose: () => {}, initialTab: 'duplicates', libraryReady: true, exactCopies: 2, onMetaUpdated: () => {}, similarity: { ids: [], query: {}, totalFiltered: 0, activeId: null, onOpenMap() {}, onCompare() {} } }));
  await settle();
  assert.match(text(), /disk unplugged/);
  assert.doesNotMatch(text(), /Loading duplicate groups/);
  await click(get('button', 'Unused sceneries'));
  assert.match(text(), /Counting scenery files/);
  assert.doesNotMatch(text(), /disk unplugged/);
  assert.equal(all('button', 'Letter case (Linux)').length, 0);
  await click(get('button', 'More'));
  await click(get('button', 'Letter case (Linux)'));
  await settle();
  assert.match(text(), /no names/);
  assert.doesNotMatch(text(), /Checking scenery and texture/);
  await click(get('button', 'Near copies'));
  await settle();
  await click(get('button', 'Show exact copies'));
  assert.match(text(), /disk unplugged/);
  broken = false;
  await click(get('button', 'Refresh list'));
  await settle();
  assert.doesNotMatch(text(), /disk unplugged/);
  assert.match(text(), /no maps with the same content/);
});

test('installed maps that could not be read are named before the export', async (t) => {
  const { restore } = serve({ [`GET ${jobs}/current`]: finished({ includeInstalledMaps: true, summary: { ...summary, coverageIssues: 0 },
    skippedInstalled: [{ path: '@installed/maps/ctf_held.pms', reason: 'The file changed while it was read' }] }) });
  t.after(restore);
  await render(createElement(ArchiveCleanerPanel, { onMetaUpdated: () => {} }));
  await settle();
  assert.match(text(), /1 map of your Soldat folder could not be read and is not in the clean copy\..*before you replace your maps folder\..*maps\/ctf_held\.pms/);
});

test('the reasons why maps need a look and why an analysis failed stand in the language of the page', async (t) => {
  const examples = [
    { path: 'big.pms', reason: 'Bot waypoints 5200 > 5000 · PMS version 7 (expected 11)' },
    { path: 'old.pms', reason: 'scenery/box.bmp · invalid-reference' },
    { path: 'cut.pms', reason: 'Truncated PMS file: the header needs 92 bytes' },
  ];
  const { restore } = serve({ [`GET ${jobs}/current`]: finished({ examples, error: 'The work on the archive stopped suddenly (code 1). Start it again.' }) });
  t.after(restore);
  speak({ id: 'pl', name: 'Polski', locale: 'pl-PL', texts: POLISH });
  t.after(() => speak(ENGLISH));
  await render(createElement(ArchiveCleanerPanel, { onMetaUpdated: () => {} }));
  await settle();
  assert.match(text(), /Punkty botów: 5200 \(limit gry: 5000\) · PMS w wersji 7/);
  assert.match(text(), /scenery\/box\.bmp · Błędna nazwa pliku w mapie/);
  assert.match(text(), /przerwała \(kod 1\)/);
  assert.doesNotMatch(text(), /expected|invalid|needs|stopped/i);
});
