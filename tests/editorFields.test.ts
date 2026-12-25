import { act, get, press, render, type } from './dom';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { CommitTextInput, NumberInput } from '../src/client/editor/components/EditorFields';
import { memoIgnoringCallbacks } from '../src/client/editor/memoIgnoringCallbacks';

type FieldProps = Parameters<typeof NumberInput>[0];
/** One field, with every value it applied; `show` stands for a new value of the map */
async function field(kind: typeof NumberInput | typeof CommitTextInput, props: Partial<FieldProps>) {
  const applied: string[] = [];
  const node = (more: Partial<FieldProps> = {}) => createElement(kind as typeof NumberInput, {
    'aria-label': 'Value', value: '', onChange: change => { applied.push(change.target.value); }, ...props, ...more });
  const page = await render(node());
  const input = get('field', 'Value') as HTMLInputElement;
  return { applied, input, show: (more: Partial<FieldProps>) => page.rerender(node(more)), leave: () => act(() => input.blur()) };
}

test('a number is applied once when the field is left, within its limits, and not on every key', async () => {
  const { applied, input, leave } = await field(NumberInput, { value: 5, min: 0, max: 100 });
  for (const text of ['', '-', '4', '40', '400']) await type(input, text);
  assert.deepEqual(applied, []);
  await leave();
  assert.deepEqual(applied, ['100']);
  await type(input, '7,5');
  await press('Enter', { on: input });
  assert.deepEqual(applied, ['100', '7.5'], 'Enter leaves the field, so it counts once');
  for (const nothing of ['', 'abc', '5']) { await type(input, nothing); await leave(); }
  assert.equal(applied.length, 2, 'nothing, no number and the same number change nothing');
  assert.equal(input.value, '5');
});

test('Escape takes the typed value back and does not reach the editor', async () => {
  for (const kind of [NumberInput, CommitTextInput]) {
    const { applied, input } = await field(kind, { value: '5' });
    let heard = 0;
    const listen = () => { heard++; };
    window.addEventListener('keydown', listen);
    await type(input, '9');
    await press('Escape', { on: input });
    window.removeEventListener('keydown', listen);
    assert.deepEqual([applied, input.value, heard, document.activeElement === input], [[], '5', 0, false]);
    await type(input, '8');
    await act(() => input.blur());
    assert.deepEqual(applied, ['8'], 'the next value counts again');
    input.closest('div')!.remove();
  }
});

test('the arrow keys step at once, ten steps with Shift, without the noise of decimals', async () => {
  const { applied, input, show } = await field(NumberInput, { value: 0.1, step: 0.1, max: 1 });
  await act(() => input.focus());
  await press('ArrowUp', { on: input });
  await press('ArrowUp', { on: input });
  assert.deepEqual(applied, ['0.2', '0.3']);
  await press('ArrowDown', { on: input, shiftKey: true });
  await press('ArrowUp', { on: input, shiftKey: true });
  await press('ArrowUp', { on: input, shiftKey: true });
  assert.deepEqual(applied.slice(2), ['-0.7', '0.3', '1']);
  await show({ value: 1 });
  await act(() => input.blur());
  assert.equal(applied.length, 5);
});

test('a field that only had the focus does not write back a value that changed meanwhile', async () => {
  for (const kind of [NumberInput, CommitTextInput]) {
    const { applied, input, show, leave } = await field(kind, { value: '5' });
    await act(() => input.focus());
    await show({ value: '6' });
    await leave();
    assert.deepEqual([applied, input.value], [[], '6']);
    input.closest('div')!.remove();
  }
});

test('a panel that is not drawn again still calls the newest handler', async () => {
  let drawn = 0;
  const Panel = memoIgnoringCallbacks<{ label: string; onPress: () => void }>(({ label, onPress }) => {
    drawn++;
    return createElement('button', { onClick: onPress }, label);
  });
  const heard: number[] = [];
  const node = (label: string, step: number) => createElement(Panel, { label, onPress: () => { heard.push(step); } });
  const page = await render(node('Go', 1));
  await page.rerender(node('Go', 2));
  assert.equal(drawn, 1);
  await act(() => get('button', 'Go').click());
  await page.rerender(node('Stop', 3));
  await act(() => get('button', 'Stop').click());
  assert.deepEqual([drawn, heard], [2, [2, 3]]);
});
