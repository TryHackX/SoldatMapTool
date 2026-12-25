import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  accountFiles, BINS, binOf, check, checkAnswer, collectAnswers, contentGroup, defaultOut, planSheets, resolveName, SEED_TAXONOMY,
  sheetRanges, STORE, taxonomyProblems, type BuildRecord, type DescriptionRecord,
} from '../scripts/ai/scenery-sheets';
import { readSceneryDescriptions } from '../src/server/sceneryDescriptions';
import { tempDir } from './scratch';

test('scenery sheets: identical and mirrored renders share a group, hidden colour under alpha 0 is ignored', () => {
  const side = 4;
  const img = new Uint8Array(side * side * 4);
  for (let y = 0; y < side; y++) for (let x = 0; x < 2; x++) { const i = (y * side + x) * 4; img[i] = 255; img[i + 3] = 255; }
  const mirrored = new Uint8Array(img.length);
  for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) for (let c = 0; c < 4; c++) {
    mirrored[(y * side + side - 1 - x) * 4 + c] = img[(y * side + x) * 4 + c];
  }
  const keyed = img.slice();
  for (let i = 0; i < keyed.length; i += 4) if (!keyed[i + 3]) keyed[i + 1] = 255;
  assert.equal(contentGroup(img, side), contentGroup(mirrored, side));
  assert.equal(contentGroup(img, side), contentGroup(keyed, side));
  const other = img.slice();
  other[0] = 0;
  assert.notEqual(contentGroup(img, side), contentGroup(other, side));
});

test('scenery sheets: sorted by size, one size bin per sheet, numbered cells', () => {
  const g = (key: string, width: number, height: number) => ({ key, names: [key], width, height, uses: 0, group: key });
  const sheets = planSheets([g('scenery/big', 600, 20), g('scenery/b', 30, 30), g('scenery/a', 10, 12), g('scenery/c', 40, 8), g('scenery/d', 64, 64)], 2, 1, 'jpg');
  assert.deepEqual(sheets.map((s) => [s.bin, s.cells.map((c) => c.key)]), [
    ['1-up-to-32px', ['scenery/a', 'scenery/b']],
    ['2-up-to-64px', ['scenery/c', 'scenery/d']],
    ['6-over-512px', ['scenery/big']],
  ]);
  assert.equal(sheets[2].file, '6-over-512px/sheet-0003.jpg');
  assert.deepEqual(sheets[0].cells.map((c) => c.cell), [1, 2]);
  assert.equal(planSheets([g('scenery/a', 10, 10), g('scenery/b', 11, 11), g('scenery/c', 12, 12)], 1, 1, 'png', 2).length, 2);
  const appended = planSheets([g('scenery/x', 300, 300)], 4, 4, 'jpg', Infinity, 897);
  assert.deepEqual([appended[0].sheet, appended[0].file], [897, '5-up-to-512px/sheet-0897.jpg']);
  assert.equal(binOf(32, 1), 0);
  assert.equal(binOf(33, 1), 1);
  assert.equal(binOf(5000, 10), BINS.length - 1);
});

test('scenery sheets: the seed taxonomy is valid and aliases keep older answers usable', () => {
  assert.deepEqual(taxonomyProblems(SEED_TAXONOMY), []);
  const t = { ...SEED_TAXONOMY, aliases: { 'structure/bunker': 'fortification/bunker', misc: 'other' } };
  assert.deepEqual(resolveName(t, 'structure', 'bunker'), ['fortification', 'bunker']);
  assert.deepEqual(resolveName(t, 'misc', 'unknown'), ['other', 'unknown']);
  assert.equal(taxonomyProblems({ ...SEED_TAXONOMY, categories: { 'Bad Name': { description: '', subcategories: {} } } }).length, 3);
});

const item = (cell: number, extra: Record<string, unknown> = {}) => ({
  cell, category: 'vegetation', subcategory: 'tree', role: 'ground-prop', layer: 'any', tags: ['pine'],
  tileable: false, text: false, unsuitable: false, caption: 'A pine tree.', confidence: 0.9, ...extra,
});

test('scenery sheets: an answer describes every cell once, with known names and valid fields', () => {
  const sheet = { sheet: 3, bin: '1-up-to-32px', file: 'x.jpg', cells: [1, 2].map((cell) => (
    { cell, key: `scenery/${cell}.bmp`, names: [`scenery/${cell}.bmp`], width: 8, height: 8, uses: 1, group: String(cell) })) };
  const ok = checkAnswer({ build: 'b001', sheet: 3, taxonomy: 0, items: [item(1), item(2)] }, sheet, 'b001', SEED_TAXONOMY);
  assert.ok('items' in ok && ok.items.size === 2);
  const bad = checkAnswer({ build: 'b002', sheet: 3, items: [item(1, { category: 'plants' }), item(1), item(9)] }, sheet, 'b001', SEED_TAXONOMY);
  assert.ok('errors' in bad);
  const errors = bad.errors.join('\n');
  for (const part of ['"build" must be "b001"', 'unknown category "plants"', 'cell 1: described twice', 'must be a number from 1 to 2', 'cell 2: missing']) {
    assert.ok(errors.includes(part), part);
  }
  const typed = checkAnswer({ build: 'b001', sheet: 3, items: [item(1, { tags: ['Big Tree'], confidence: 2, tileable: 'no' }), item(2, { caption: '' })] },
    sheet, 'b001', SEED_TAXONOMY);
  assert.ok('errors' in typed);
  assert.equal(typed.errors.length, 4);
});

test('scenery sheets: collected answers cover every copy of a picture and report stray files', () => {
  const store = tempDir('sms-sheets-');
  const build: BuildRecord = {
    build: 'b001', created: '', out: store, cols: 2, rows: 1, format: 'jpg', kinds: ['scenery'], empty: [],
    sheets: [{ sheet: 1, bin: '1-up-to-32px', file: '1-up-to-32px/sheet-0001.jpg', cells: [
      { cell: 1, key: 'scenery/a.bmp', names: ['scenery/a.bmp', 'scenery/a_copy.bmp'], width: 8, height: 8, uses: 3, group: 'g1' },
      { cell: 2, key: 'scenery/b.bmp', names: ['scenery/b.bmp'], width: 9, height: 9, uses: 1, group: 'g2' },
    ] }],
  };
  fs.mkdirSync(path.join(store, 'builds'), { recursive: true });
  fs.writeFileSync(path.join(store, 'builds', 'b001.json'), JSON.stringify(build));
  fs.writeFileSync(path.join(store, 'taxonomy.json'), JSON.stringify(SEED_TAXONOMY));
  const dir = path.join(store, 'answers', 'b001');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'sheet-0001.json'), JSON.stringify({ build: 'b001', sheet: 1, items: [item(1), item(2, { subcategory: 'bush', caption: 'Small bush.' })] }));
  fs.writeFileSync(path.join(dir, 'sheet-0002.json'), '{}');
  const { records, errors, answered } = collectAnswers(store);
  assert.deepEqual([...records.keys()].sort(), ['scenery/a.bmp', 'scenery/a_copy.bmp', 'scenery/b.bmp']);
  assert.equal(records.get('scenery/a_copy.bmp')?.group, 'g1');
  assert.equal(records.get('scenery/b.bmp')?.caption, 'Small bush.');
  assert.equal(errors.length, 1, 'an answer for a sheet the build does not have is reported');
  assert.deepEqual([...answered.get('b001')!], [1]);
});

test('scenery sheets: check writes every copy with its own size and never loses a description', (t) => {
  const home = tempDir('sms-sheets-'), store = path.join(home, 'scenery-descriptions'), elsewhere = path.join(home, 'elsewhere');
  const write = (file: string, value: unknown) => {
    fs.mkdirSync(path.dirname(path.join(store, file)), { recursive: true });
    fs.writeFileSync(path.join(store, file), JSON.stringify(value));
  };
  const sheet = (n: number, names: string[]) => ({ sheet: n, bin: '1-up-to-32px', file: `1-up-to-32px/sheet-000${n}.jpg`,
    cells: [{ cell: 1, key: names[0], names, width: 8, height: 8, uses: 1, group: `g${n}` }] });
  write('builds/b001.json', { build: 'b001', created: '', out: elsewhere, cols: 1, rows: 1, format: 'jpg', kinds: ['scenery'], empty: [],
    sheets: [sheet(1, ['scenery/a.bmp', 'scenery/a_copy.bmp']), sheet(2, ['scenery/b.bmp'])] });
  write('answers/b001/sheet-0001.json', { build: 'b001', sheet: 1, items: [item(1)] });
  write('answers/b001/sheet-0002.json', { build: 'b001', sheet: 2, items: [item(1, { subcategory: 'bush', unsuitable: true })] });
  fs.mkdirSync(elsewhere);
  const asset = (name: string, side: number) => ({ name, kind: 'scenery', width: side, height: side, coverage: 0.5, valid: true });
  const assets = [asset('a.bmp', 8), asset('a_copy.bmp', 32)];
  const written = () => fs.readFileSync(path.join(store, 'descriptions.jsonl'), 'utf8');
  const said: string[] = [];
  t.mock.method(console, 'log', (line: string) => { said.push(line); });
  t.after(() => { process.exitCode = undefined; });

  // Entries were added and the version raised: the application reads the new answers
  write('taxonomy.json', { ...SEED_TAXONOMY, version: 2 });
  check(store, assets);
  assert.deepEqual(written().trim().split('\n').map((line) => { const r = JSON.parse(line); return [r.key, r.width]; }),
    [['scenery/a.bmp', 8], ['scenery/a_copy.bmp', 32], ['scenery/b.bmp', 8]]);
  assert.deepEqual(readSceneryDescriptions(home).map((r) => [r.name, r.unsuitable]), [['a.bmp', false], ['a_copy.bmp', false], ['b.bmp', true]]);
  assert.deepEqual(fs.readdirSync(elsewhere), [], 'the sheets of another store stay as they are');

  // "tree" is renamed and the alias forgotten
  const { tree, ...others } = SEED_TAXONOMY.categories.vegetation.subcategories;
  const renamed = { ...SEED_TAXONOMY, categories: { ...SEED_TAXONOMY.categories,
    vegetation: { description: 'Plants.', subcategories: { ...others, 'big-tree': tree } } } };
  const before = written();
  write('taxonomy.json', renamed);
  check(store, assets);
  assert.equal(written(), before);
  assert.equal(process.exitCode, 1);
  assert.match(said.join('\n'), /unknown subcategory "vegetation\/tree"[^]*Nothing was written: 2 files/);
  write('taxonomy.json', { ...renamed, aliases: { 'vegetation/tree': 'vegetation/big-tree' } });
  check(store, assets);
  assert.match(written(), /big-tree/);

  fs.rmSync(path.join(store, 'answers'), { recursive: true });
  const all = written();
  check(store, assets);
  assert.equal(written(), all, 'missing answers do not empty the file either');
});

test('scenery sheets: a store for a dry run keeps its sheets to itself', () => {
  const store = path.resolve('somewhere');
  assert.equal(defaultOut(store), path.join(store, 'sheets'));
  assert.notEqual(defaultOut(STORE), defaultOut(store));
});

test('scenery sheets: the sheet page accounts for every file and names sheet ranges', () => {
  assert.equal(sheetRanges([3, 1, 2, 709, 5]), '1–3, 5, 709');
  const build: BuildRecord = {
    build: 'b002', created: '', out: '', cols: 2, rows: 1, format: 'jpg', kinds: ['scenery'], empty: ['scenery/blank.png'],
    sheets: [{ sheet: 1, bin: '1-up-to-32px', file: '1-up-to-32px/sheet-0001.jpg', cells: [
      { cell: 1, key: 'scenery/a.bmp', names: ['scenery/a.bmp', 'scenery/a_copy.gif'], width: 8, height: 8, uses: 3, group: 'g1' },
    ] }],
  };
  const asset = (name: string, valid = true, kind = 'scenery') => ({ name, kind, width: 8, height: 8, coverage: 0.5, valid });
  const records = new Map([['scenery/done.png', { build: 'b001', sheet: 38 } as DescriptionRecord]]);
  const a = accountFiles(build, records, [
    asset('a.bmp'), asset('a_copy.gif'), asset('done.png'), asset('blank.png'), asset('sc.txt', false), asset('new.png'), asset('t.png', true, 'texture'),
  ]);
  assert.deepEqual([a.total, a.cells, a.files, a.copies, a.described, a.empty, a.unreadable, a.newer], [6, 1, 2, 1, 1, 1, 1, 1]);
  assert.equal(a.cells + a.copies + a.described + a.empty + a.unreadable + a.newer, a.total);
  assert.equal(a.notShown.find((n) => n.key === 'scenery/done.png')?.detail, 'described in build b001, sheet 38');
});
