import { all, click, get, render, settle } from './dom';
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { createElement } from 'react';
import { emptySelection, translateSelection } from '../src/client/editor/EditorDocument';
import { BotPathsButton } from '../src/client/editor/components/BotPathsButton';
import { placeWaypoint } from '../src/client/editor/placeObjects';
import { layBotPaths } from '../src/shared/botPaths';
import { makeQuadPolys } from '../src/shared/emptyMap';
import type { PmsMapData } from '../src/shared/pmsParser';
import type { SoldierMap } from '../src/shared/soldierMotion';
import { mapOf, openEditor, spawn } from './openEditor';

const block = (left: number, top: number, right: number, bottom: number) => makeQuadPolys(left, top, right, bottom, { polyType: 0 });
/** A closed room with a base at each end; the wall in the middle leaves no way when there is one */
const room = (wall = false): PmsMapData => ({
  ...mapOf({
    polygons: [...block(-440, 0, 440, 40), ...block(-440, -240, 440, -200), ...block(-440, -240, -400, 40), ...block(400, -240, 440, 40), ...(wall ? block(-10, -200, 10, 0) : [])],
    spawnpoints: [spawn(-300, -10, 1), spawn(300, -10, 2, 1), spawn(-350, -10, 5, 2), spawn(350, -10, 6, 3)],
  }),
  startJet: 60, startJetGame: 60,
});

/** The worker of the page lays the real paths, but answers only when the test waits for it. */
function workers(t: TestContext) {
  const before = globalThis.Worker, seen = { asked: 0, ended: 0, answer: () => {} };
  globalThis.Worker = class {
    onmessage: ((event: { data: unknown }) => void) | null = null;
    over = false;
    postMessage(map: SoldierMap) {
      seen.asked++;
      seen.answer = () => { if (!this.over) this.onmessage?.({ data: layBotPaths(map)?.waypoints ?? [] }); };
    }
    terminate() { if (!this.over) seen.ended++; this.over = true; }
  } as unknown as typeof Worker;
  t.after(() => { globalThis.Worker = before; });
  return seen;
}
const settled = async (seen: ReturnType<typeof workers>, editor: Awaited<ReturnType<typeof openEditor>>) => {
  await editor.act(() => seen.answer());
  for (let i = 0; i < 200 && editor.now.botPaths.laying; i++) await settle(10);
};

test('paths for bots are laid in one step that can be undone, and points that are there are only replaced after a question', async (t) => {
  const seen = workers(t), editor = await openEditor(t, room());
  await editor.act(() => editor.now.botPaths.lay());
  assert.equal(editor.now.botPaths.laying, true);
  await settled(seen, editor);
  const laid = editor.now.snapshot!.map.waypoints.length;
  assert.ok(laid > 5);
  assert.equal(editor.now.snapshot!.undoStack.length, 1);
  assert.match(editor.now.toasts.at(-1)!.message, new RegExp(`^Paths for bots laid with ${laid} points\\.`));
  await editor.act(() => editor.now.undo());
  assert.equal(editor.now.snapshot!.map.waypoints.length, 0);

  // One point of his own
  await editor.act(() => editor.now.commitMutation('Place waypoint', placeWaypoint(editor.now.snapshot!.map, { x: 5, y: -50 }, { pathNum: 1, action: 0 })));
  await editor.act(() => editor.now.botPaths.lay());
  assert.deepEqual([editor.now.botPaths.asking, seen.asked, editor.now.snapshot!.map.waypoints.length], [true, 1, 1]);
  const page = await render(createElement(BotPathsButton, { paths: editor.now.botPaths, points: 1 }));
  assert.match(document.querySelector('[role=alert]')!.textContent!, /The map has 1 bot point\. Replace it with new paths\?/);
  await click(get('button', 'Cancel'));
  await page.rerender(createElement(BotPathsButton, { paths: editor.now.botPaths, points: 1 }));
  assert.equal(editor.now.snapshot!.map.waypoints.length, 1);
  await click(get('button', 'Lay paths for bots'));
  await page.rerender(createElement(BotPathsButton, { paths: editor.now.botPaths, points: 1 }));
  await click(get('button', 'Replace'));
  await page.rerender(createElement(BotPathsButton, { paths: editor.now.botPaths, points: 1 }));
  assert.deepEqual(all('button').map((b) => b.textContent), ['Cancel'], 'while it works it can be stopped');
  await settled(seen, editor);
  assert.equal(editor.now.snapshot!.map.waypoints.length, laid);
});

test('nothing is laid on a map without a way, on one that changed meanwhile, or on a locked layer', async (t) => {
  const seen = workers(t), editor = await openEditor(t, room(true));
  await editor.act(() => editor.now.botPaths.lay());
  await settled(seen, editor);
  assert.equal(editor.now.snapshot!.undoStack.length, 0);
  assert.match(editor.now.toasts.at(-1)!.message, /^No paths were laid/);

  await editor.act(() => editor.now.botPaths.lay());
  const { map } = editor.now.snapshot!;
  await editor.act(() => editor.now.commitMutation('Move selection', translateSelection(map, { ...emptySelection(), spawns: [0] }, 5, 0)));
  await settled(seen, editor);
  assert.match(editor.now.toasts.at(-1)!.message, /^You changed the map meanwhile/);
  assert.equal(editor.now.snapshot!.map.waypoints.length, 0);

  await editor.act(() => editor.now.setLocks((locks) => ({ ...locks, waypoints: true })));
  await editor.act(() => editor.now.botPaths.lay());
  assert.equal(seen.asked, 2);
  assert.match(editor.now.toasts.at(-1)!.message, /Unlock the layer first/);
});
