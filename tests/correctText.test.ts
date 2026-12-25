import { act, all, click, press, render, serve, settle, type } from './dom';
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { createElement, memo, type ReactNode } from 'react';
import { CorrectText } from '../src/client/components/CorrectText';
import { memoIgnoringCallbacks } from '../src/client/editor/memoIgnoringCallbacks';
import { speak, t, tp, tr, useWords } from '../src/client/i18n';
import { LanguageStore } from '../src/server/languages';
import { ENGLISH } from '../src/shared/i18n';
import { tempDir } from './scratch';

/** Buttons and texts of several kinds in Polish, with the store of the languages behind them */
async function polishPage(t0: TestContext) {
  const store = new LanguageStore(tempDir('sms-correct-'));
  const state = () => ({ language: store.get('pl'), own: store.own('pl'), keys: store.keys() });
  const server = serve({ 'GET /api/languages/pl/texts': state, 'PATCH /api/languages/pl': (body: unknown) => { const faults = store.change('pl', (body as { texts: object }).texts as never); return { ...state(), faults }; } });
  speak(store.get('pl')!);
  t0.after(() => { server.restore(); speak(ENGLISH); });
  const clicked: string[] = [];
  const kept = t('Refresh');
  const Kept = memo(() => createElement('i', { title: kept }, kept));
  const Panel = memoIgnoringCallbacks(({ n }: { n: number }) => createElement('p', null, tp(n, '{n} map', '{n} maps')));
  const Page = () => {
    useWords();
    return createElement('div', null,
      createElement('button', { onClick: () => clicked.push('delete'), title: t('Move the map file to the backup folder (Del)') }, t('Delete')),
      createElement('button', { disabled: true, onClick: () => clicked.push('off') }, t('Cancel')),
      createElement('b', null, 'ctf_Ash'), createElement(Kept), createElement(Panel, { n: 3 }),
      createElement('em', null, tr('Click to filter • {ctrl}+click for several', { ctrl: createElement('kbd', null, 'Ctrl') }) as ReactNode),
      createElement('small', null, t('Folder does not exist: {path}', { path: 'D:\\x' })), createElement('canvas'), createElement(CorrectText));
  };
  await render(createElement(Page));
  const point = (element: Element) => click(element, { altKey: true, shiftKey: true });
  return { store, clicked, point, find: (tag: string) => document.querySelector(tag)! };
}
/** The window without its translated names */
const dialog = () => all('dialog')[0];
const area = () => dialog().querySelector('textarea')!;
const send = async () => { await press('Enter', { on: area() }); await settle(); };

test('Alt, Shift and a click change a text where it stands, and the button behind it does nothing', async (t0) => {
  const page = await polishPage(t0), button = page.find('button');
  const before = button.textContent!;
  await page.point(button);
  await settle();
  assert.deepEqual(page.clicked, []);
  assert.equal(area().value, before);
  await type(area(), 'Do kosza');
  await send();
  assert.equal(all('dialog').length, 0);
  assert.equal(button.textContent, 'Do kosza');
  assert.equal(page.store.own('pl').Delete, 'Do kosza');
  // The words of the program come back with one press
  await page.point(button);
  await settle();
  await click(all('button', undefined, dialog()).find((one) => (one as HTMLButtonElement).type === 'button' && one.textContent)!);
  await settle();
  assert.equal(button.textContent, before);
  assert.deepEqual(page.store.own('pl'), {});
  await click(button);
  assert.deepEqual(page.clicked, ['delete']);
});

test('a text that was kept, one of a switched off button, a counted one and one with a part in between are seen at once', async (t0) => {
  const page = await polishPage(t0);
  await page.point(page.find('i'));
  await settle();
  await type(area(), 'Wczytaj jeszcze raz');
  await send();
  assert.deepEqual([page.find('i').textContent, page.find('i').getAttribute('title')], ['Wczytaj jeszcze raz', 'Wczytaj jeszcze raz']);

  await page.point(page.find('button[disabled]'));
  await settle();
  await type(area(), 'Zostaw');
  await send();
  assert.equal(page.find('button[disabled]').textContent, 'Zostaw');

  await page.point(page.find('p'));
  await settle();
  const forms = [...dialog().querySelectorAll('textarea')];
  assert.deepEqual(forms.map((one) => one.value), ['{n} mapa', '{n} mapy', '{n} map']);
  await type(forms[1], '{n} mapki');
  await send();
  assert.equal(page.find('p').textContent, '3 mapki');

  await page.point(page.find('em'));
  await settle();
  await type(area(), 'Kliknij, a z {ctrl} kilka naraz');
  await send();
  assert.equal(page.find('em').textContent, 'Kliknij, a z Ctrl kilka naraz');

  await page.point(page.find('small'));
  await settle();
  await type(area(), 'Brak folderu');
  await send();
  assert.match(all('dialog')[0].textContent!, /\{path\}/, 'a lost part is refused with the reason');
  await type(area(), 'Brak folderu {path}');
  await send();
  assert.equal(page.find('small').textContent, 'Brak folderu D:\\x');
});

test('a name says that it is one, the picture of a map keeps its click, and in English there is only a hint', async (t0) => {
  const page = await polishPage(t0);
  await page.point(page.find('b'));
  await settle();
  assert.equal(dialog().querySelector('textarea'), null);
  await press('Escape');
  assert.equal(all('dialog').length, 0);
  let reached = 0;
  page.find('canvas').addEventListener('click', () => { reached++; });
  await page.point(page.find('canvas'));
  assert.deepEqual([reached, all('dialog').length], [1, 0]);
  await act(() => speak(ENGLISH));
  await page.point(page.find('button'));
  assert.match(dialog().textContent!, /The English texts are part of the program/);
  assert.equal(dialog().querySelector('textarea'), null);
});
