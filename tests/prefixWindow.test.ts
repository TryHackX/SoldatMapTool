import { all, click, get, press, render, settle, type, unnamed } from './dom';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { PrefixStudioModal } from '../src/client/components/PrefixStudioModal';
import type { BuiltinPrefixOverrides, CustomPrefixRule } from '../src/shared/prefixUtils';

const mine: CustomPrefixRule = { id: 'rule_1', name: 'Mine', prefixes: ['ctf_me_'], priority: 10, enabled: true, badgeColor: '#a855f7' };
const text = () => document.body.textContent!.replace(/\s+/g, ' ');

async function open(props: { rules?: CustomPrefixRule[]; overrides?: BuiltinPrefixOverrides; fail?: string } = {}) {
  const saved: Array<{ rules: CustomPrefixRule[]; overrides: BuiltinPrefixOverrides }> = [];
  let closed = 0, shown = '';
  await render(createElement(PrefixStudioModal, {
    open: true, onClose: () => { closed++; }, customRules: props.rules ?? [], builtinPrefixOverrides: props.overrides ?? {},
    discoveredSubprefixes: [{ subprefix: 'ctf_ns_', parentPrefix: 'ctf_', count: 7 }, { subprefix: 'dm_kb_', parentPrefix: 'dm_', count: 2 }],
    onShowSeries: (subprefix) => { shown = subprefix; },
    onSaveRules: async (rules, overrides) => { if (props.fail) throw new Error(props.fail); saved.push({ rules, overrides }); },
  }));
  return { saved, closed: () => closed, shown: () => shown };
}
const nameField = () => get('field', /SCTFL League|Category or rule name/);

test('every field of the window has a name, and the chosen colour is told', async () => {
  await open();
  assert.ok(get('dialog', 'Map prefixes'));
  for (const field of ['Category or rule name', 'Prefixes (separated by commas or spaces)', 'Assign to a sidebar group', 'Pattern with a star or a regular expression (optional)']) assert.ok(get('field', field));
  assert.deepEqual(unnamed(), []);
  const colours = all('button', /^#/);
  assert.equal(colours.length, 14);
  await click(colours[3]);
  assert.deepEqual(colours.map((one) => one.getAttribute('aria-pressed') === 'true').flatMap((on, i) => on ? [i] : []), [3]);
});

test('saving takes the rule that stands in the form along', async () => {
  const window = await open();
  await click(get('button', 'ctf_ns_ (7)'));
  await click(get('button', 'Save'));
  assert.deepEqual(window.saved.map(({ rules }) => rules.map(({ name, prefixes }) => [name, prefixes])), [[['Series CTF_NS', ['ctf_ns_']]]]);
  assert.equal(window.closed(), 1);
});

test('a rule that is not complete stops the saving and says what is missing', async () => {
  const window = await open();
  await type(nameField(), 'My clan');
  await click(get('button', 'Save'));
  assert.match(text(), /Enter at least one prefix/);
  assert.deepEqual([window.saved.length, window.closed()], [0, 0]);
});

test('a rule deleted while it is edited stays deleted, and what was typed can still become a new one', async () => {
  const window = await open({ rules: [mine] });
  await click(get('button', 'Edit'));
  await click(get('button', 'Delete rule'));
  get('button', 'Add the rule to the list');
  await click(get('button', 'Save'));
  assert.deepEqual(window.saved.map(({ rules }) => rules), [[]]);
});

test('closing asks only when something would be lost', async () => {
  const window = await open({ rules: [mine] });
  await click(get('button', 'Edit'));
  await press('Escape');
  assert.equal(window.closed(), 1);
  await type(nameField(), 'Other name');
  await press('Escape');
  assert.equal(window.closed(), 1);
  assert.match(text(), /Your changes are not saved/);
  await click(get('button', 'Go back'));
  await click(get('button', 'Cancel'));
  await click(get('button', 'Close without saving'));
  assert.deepEqual([window.saved.length, window.closed()], [0, 2]);
});

test('the changed built-in prefixes stand first, and a switch off and on again is no change', async () => {
  const window = await open({ overrides: { aim_: null, he_: 'dm' } });
  const boxes = () => all('checkbox').map((box) => box.closest('label')!.textContent!.trim());
  assert.match(boxes()[0], /^aim_.*off$/);
  assert.match(boxes()[1], /^he_.*changed$/);
  assert.equal(boxes().filter((name) => name.startsWith('aim_')).length, 1);
  const count = boxes().length;
  await type(get('field', 'Find a prefix or a mode'), 'climb');
  assert.ok(boxes().length > 3 && boxes().length < count);
  assert.ok(boxes().includes('kz_'));
  await type(get('field', 'Find a prefix or a mode'), '');
  const first = () => all('checkbox')[0];
  await click(first());
  assert.match(boxes()[0], /^aim_/, 'the row stays where it was clicked');
  await click(first());
  await press('Escape');
  assert.equal(window.closed(), 1);
  await click(first());
  await click(get('button', 'Save'));
  assert.deepEqual(window.saved[0].overrides, { he_: 'dm' });
});

test('a save that fails leaves the window open with the rule in the list', async () => {
  const window = await open({ fail: 'disk full' });
  await click(get('button', 'ctf_ns_ (7)'));
  await click(get('button', 'Save'));
  await settle();
  assert.match(text(), /disk full/);
  assert.match(text(), /Your own rules \(1\)/);
  assert.equal(window.closed(), 0);
});

test('every series of the library is listed, can be searched and shows its maps', async () => {
  const window = await open();
  assert.match(text(), /Series in your library \(2\)/);
  await type(get('field', 'Search the series'), 'KB');
  assert.equal(all('button', /^ctf_ns_/).length, 0);
  await click(get('button', 'Show the maps of dm_kb_'));
  assert.deepEqual([window.shown(), window.closed()], ['dm_kb_', 1]);
  await type(get('field', 'Search the series'), 'nothing');
  assert.match(text(), /No series has this in its name\./);
});
