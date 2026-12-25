import { click, get, render, serve, settle } from './dom';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { createElement } from 'react';
import { EditorSaveModal } from '../src/client/editor/components/EditorSaveModal';
import type { CarriedRecords, EditorSaveResponse } from '../src/shared/apiTypes';

let restore = () => {};
afterEach(() => restore());

/** What the window says about the owner's rating and category after it saved a map. */
async function sentence(records?: CarriedRecords, more: Partial<EditorSaveResponse> = {}) {
  restore = serve({ '/api/editor/save-check': { baseName: 'ctf_x', fileName: 'ctf_x.pms', outputPath: 'C:/maps/ctf_x.pms', exists: false, isSameAsSource: false } }).restore;
  const saved: EditorSaveResponse = { baseName: 'ctf_x', fileName: 'ctf_x.pms', outputPath: 'C:/maps/ctf_x.pms', newMapId: 'ctf_x', backupDir: null, crc32: 1, fileSize: 9, records, ...more };
  const { box, close } = await render(createElement(EditorSaveModal, { open: true, leaveAfterSave: false, onClose() {}, onSave: async () => saved,
    snapshot: { currentBaseName: 'ctf_x', sourceBaseName: 'ctf_x', map: { scenery: [] } } as never }));
  await settle(200);
  get('dialog', 'Save Map (.pms)');
  await click(get('button', 'Save .pms'));
  const result = get('button', 'Show in folder').parentElement!.parentElement!;
  assert.match(box.textContent!, /Saved ctf_x\.pms/);
  const said = [...result.children].slice(1).map(line => line.textContent);
  await close();
  return said;
}

test('the save window says what became of the rating, the category and the exclusion', async () => {
  assert.deepEqual(await sentence(), []);
  assert.deepEqual(await sentence({ sameName: true, category: 'CTF', rating: 4.5 }), ['Your rating and category stay: 4.5 ★ · CTF']);
  assert.deepEqual(await sentence({ sameName: true, excluded: true }), ['Still excluded from training.']);
  assert.deepEqual(await sentence({ sameName: false, excluded: true }), ['Excluded from training, like the map it was made from.']);
  assert.deepEqual(await sentence({ sameName: false, category: 'Climb' }), ['Has the category of the map it was made from: Climb. The stars are up to you.']);
  assert.deepEqual(await sentence({ sameName: false, error: 'locked' }), ['The map is saved, but its rating and category could not follow: locked']);
  assert.match((await sentence(undefined, { correctionsFull: true })).join(), /the place for such corrections is full/);
});
