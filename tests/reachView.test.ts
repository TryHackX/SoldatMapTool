import { all, click, get, render, settle } from './dom';
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { createElement } from 'react';
import { ReachLegend } from '../src/client/editor/components/ReachLegend';
import { canRuleOut, reachHints } from '../src/client/editor/reachHints';
import { drawReach, REACHED_BY_ALPHA, REACHED_BY_BRAVO, type ReachPicture, type ReachRequest } from '../src/client/editor/reachPicture';
import { REACH_DELAY } from '../src/client/editor/useReach';
import { translateSelection, emptySelection } from '../src/client/editor/EditorDocument';
import { makeQuadPolys } from '../src/shared/emptyMap';
import type { PmsMapData } from '../src/shared/pmsParser';
import { REACH_CELL } from '../src/shared/soldierReach';
import { mapOf, openEditor, spawn } from './openEditor';

const block = (left: number, top: number, right: number, bottom: number, polyType = 0) => makeQuadPolys(left, top, right, bottom, { polyType });
/** Two rooms side by side, 400 wide, with a wall between them that a door of 60 units may open. */
function rooms({ door = false, wallType = 0, jet = 60 } = {}): PmsMapData {
  return {
    ...mapOf({
      polygons: [...block(-440, 0, 440, 40), ...block(-440, -240, 440, -200), ...block(-440, -240, -400, 40), ...block(400, -240, 440, 40),
        ...block(-10, -200, 10, door ? -60 : 0, wallType)],
      spawnpoints: [spawn(-300, -10, 1), spawn(300, -10, 2, 1), spawn(-350, -10, 5, 2), spawn(350, -10, 6, 3)],
    }),
    startJet: jet, startJetGame: jet,
  };
}
const at = (picture: ReachPicture, x: number, y: number) =>
  picture.cells[Math.floor((y - picture.top) / REACH_CELL) * picture.columns + Math.floor((x - picture.left) / REACH_CELL)];
const BOTH = REACHED_BY_ALPHA | REACHED_BY_BRAVO;

/** The workers of the page run the real search, and are counted. */
function searches(t: TestContext) {
  const asked: ReachRequest[] = [], before = globalThis.Worker;
  const all = { asked, ended: 0, wait: 5 };
  globalThis.Worker = class {
    onmessage: ((event: { data: unknown }) => void) | null = null;
    over = false;
    postMessage(request: ReachRequest) {
      // The open checks also look for floors that hold a soldier, which is another worker
      if (!request.map) return;
      asked.push(request);
      setTimeout(() => { if (!this.over) this.onmessage?.({ data: drawReach(request) }); }, all.wait);
    }
    terminate() { if (!this.over) all.ended++; this.over = true; }
  } as unknown as typeof Worker;
  t.after(() => { globalThis.Worker = before; });
  return all;
}

test('the picture shows who gets where, up to his feet and his head', () => {
  const closed = drawReach({ map: rooms() });
  assert.deepEqual([at(closed, -200, -4), at(closed, 200, -4), at(closed, -390, -190)], [REACHED_BY_ALPHA, REACHED_BY_BRAVO, REACHED_BY_ALPHA]);
  assert.equal(at(closed, 0, -100), 0);
  assert.deepEqual(closed.teams.map(team => team.missedFlags), [[6], [5]]);
  assert.ok(closed.columns * REACH_CELL <= 800 && closed.rows * REACH_CELL <= 224, 'only the part somebody gets to');

  const open = drawReach({ map: rooms({ door: true }) });
  assert.deepEqual([at(open, -200, -4), at(open, 200, -4)], [BOTH, BOTH]);
  assert.deepEqual(open.teams.map(team => team.missedFlags), [[], []]);

  const fromRight = drawReach({ map: rooms(), from: { x: 200, y: -20 } });
  assert.deepEqual([at(fromRight, 300, -4), fromRight.teams.length, fromRight.teams[0].everybody], [BOTH, 1, true]);
  assert.ok(fromRight.left > 0);
  assert.deepEqual(reachHints(fromRight, rooms().spawnpoints), [], 'one point says nothing about the flags of the map');
  // A wall for Alpha only: from the same point the teams get to different places
  assert.deepEqual(drawReach({ map: rooms({ wallType: 11 }), from: { x: 200, y: -20 } }).teams.map(team => team.everybody), [false, false]);
});

test('a flag out of reach is said only where the search can be trusted', () => {
  const { spawnpoints } = rooms(), closed = drawReach({ map: rooms() });
  const hints = reachHints(closed, spawnpoints);
  assert.deepEqual(hints.map(hint => [hint.severity, hint.message, hint.focusPoint?.x]),
    [['hint', 'Alpha cannot reach the flag of Bravo', 350], ['hint', 'Bravo cannot reach the flag of Alpha', -350]]);
  assert.deepEqual(reachHints(closed, spawnpoints, true).map(hint => hint.message), ['Alpha cannot reach the flag of Bravo'], 'Bravo takes no flag there');
  assert.deepEqual(reachHints({ ...closed, complete: false }, spawnpoints), []);
  assert.deepEqual(reachHints(null, spawnpoints), []);
  assert.deepEqual([canRuleOut({ startJetGame: 60 }, 'ctf'), canRuleOut({ startJetGame: 60 }, 'climb'), canRuleOut({ startJetGame: 0 }, 'ctf'), canRuleOut({ startJetGame: 0 }, 'trenchwars')],
    [true, false, false, true]);
  const message = (team: 1 | 2, everybody: boolean, flag: number) => reachHints({ ...closed, teams: [{ team, everybody, missedFlags: [flag] }] }, [])[0].message;
  assert.deepEqual([message(1, false, 5), message(2, false, 14), message(1, true, 6), message(1, true, 14)],
    ['Alpha cannot reach its own flag', 'Bravo cannot reach the yellow flag', 'Nobody can reach the flag of Bravo', 'Nobody can reach the yellow flag']);
});

test('the view searches once the map has rested, follows edits of the terrain and stops when it is closed', async t => {
  const editor = await openEditor(t, rooms()), work = searches(t);
  const rest = () => settle(REACH_DELAY + 250);
  await rest();
  assert.equal(work.asked.length, 0, 'nobody asked');

  await editor.act(() => editor.now.viewportBridge.onToggleReach());
  assert.equal(editor.now.reach.pending, true);
  await rest();
  assert.equal(work.asked.length, 1);
  assert.deepEqual([editor.now.reach.pending, editor.now.reach.picture!.teams.map(team => team.missedFlags)], [false, [[6], [5]]]);
  assert.ok(editor.now.reach.overlay);

  // Dragging the wall up: no search before it rests, and the old colours stay until the new ones are there
  const wall = { ...emptySelection(), polygons: [8, 9] }, start = editor.map;
  for (let i = 1; i <= 7; i++) {
    await editor.act(() => { editor.now.commitMutation('move_selection', translateSelection(start, wall, 0, -10 * i), wall, 'drag'); });
    await settle(60);
  }
  assert.equal(work.asked.length, 1);
  assert.ok(editor.now.reach.pending && editor.now.reach.picture);
  await rest();
  assert.equal(work.asked.length, 2);
  assert.deepEqual(editor.now.reach.picture!.teams.map(team => team.missedFlags), [[], []]);

  // What a soldier does not touch needs no search, and one that is under way ends with the next edit
  await editor.act(() => editor.now.updateHeader({ mapName: 'Another name' }));
  await rest();
  assert.equal(work.asked.length, 2);
  work.wait = 2000;
  await editor.act(() => { editor.now.commitMutation('move_selection', translateSelection(editor.map, wall, 0, 70), wall); });
  await settle(REACH_DELAY + 100);
  assert.equal(work.asked.length, 3);
  const ended = work.ended;
  await editor.act(() => editor.now.viewportBridge.onToggleReach());
  assert.deepEqual([work.ended, editor.now.reach.overlay, editor.now.viewportBridge.reachShown], [ended + 1, null, false]);
});

test('a click chooses the point to start from and changes nothing on the map; Escape gives the click back', async t => {
  const editor = await openEditor(t, rooms()), work = searches(t);
  await editor.act(() => editor.now.reach.toggle());
  await editor.act(() => editor.now.reach.setPicking(true));
  assert.equal(editor.now.viewportBridge.cursorStyle, 'crosshair');
  await editor.key('Escape');
  assert.equal(editor.now.reach.picking, false);
  await editor.act(() => editor.now.reach.setPicking(true));
  await editor.click(200, -20);
  assert.deepEqual([editor.now.reach.from, editor.now.reach.picking, editor.steps, editor.selection.polygons], [{ x: 200, y: -20 }, false, 0, []]);
  await settle(REACH_DELAY + 250);
  assert.deepEqual(work.asked.map(request => request.from), [{ x: 200, y: -20 }]);
  assert.ok(editor.now.reach.picture!.left > 0);
  await editor.act(() => editor.now.reach.fromAllStarts());
  await settle(REACH_DELAY + 250);
  assert.equal(editor.now.reach.picture!.teams.length, 2);
});

test('the open checks ask for the search too, and the colours of the view stay away', async t => {
  const editor = await openEditor(t, rooms()), work = searches(t);
  await editor.act(() => editor.now.setRightTab('validation'));
  await settle(REACH_DELAY + 250);
  assert.deepEqual([work.asked.length, editor.now.reach.overlay, reachHints(editor.now.reach.picture, editor.map.spawnpoints).length], [1, null, 2]);
  await editor.act(() => editor.now.reach.toggle());
  assert.deepEqual([editor.now.reach.pending, !!editor.now.reach.overlay], [false, true], 'the view shows the answer that is there');

  // Without jets the search rules nothing out, so the checks do not ask; the view still does
  await editor.act(() => editor.now.reach.toggle());
  await editor.act(() => editor.now.updateHeader({ startJet: 0 }));
  await settle(REACH_DELAY + 250);
  assert.deepEqual([editor.map.startJetGame, work.asked.length, editor.now.reach.pending], [0, 1, false]);
  await editor.act(() => editor.now.reach.toggle());
  await settle(REACH_DELAY + 250);
  assert.equal(work.asked.length, 2);
});

test('the legend names the colours, the flags out of reach and what it cannot know', async () => {
  const closed = drawReach({ map: rooms() }), done: string[] = [];
  const reach = { shown: true, picture: closed, overlay: null, from: undefined, picking: false, pending: false, failed: false,
    toggle: () => done.push('close'), reset() {}, choosePoint() {}, fromAllStarts: () => done.push('all'), setPicking: () => done.push('pick') };
  const legend = (more: object = {}, certain = true) => createElement(ReachLegend, { reach: { ...reach, ...more } as never, hints: certain ? reachHints((more as typeof reach).picture ?? closed, rooms().spawnpoints) : [], certain, flags: true });
  const page = await render(legend()), text = () => document.body.textContent!;
  assert.match(text(), /Only Alpha.*Only Bravo.*Both teams.*Alpha cannot reach the flag of Bravo.*Bravo cannot reach the flag of Alpha/);
  await click(get('button', 'From a point'));
  await click(get('button', 'From all starts'));
  await click(get('button', 'Close'));
  assert.deepEqual(done, ['pick', 'all', 'close']);

  await page.rerender(legend({ picture: drawReach({ map: rooms({ door: true }) }) }));
  assert.match(text(), /Every flag can be reached\./);
  await page.rerender(legend({}, false));
  assert.match(text(), /good players get further/);
  assert.doesNotMatch(text(), /cannot|Every flag/);
  await page.rerender(legend({ pending: true }));
  assert.equal(all('button').length, 3);
  assert.doesNotMatch(text(), /cannot/);
  await page.rerender(legend({ picture: drawReach({ map: { ...rooms(), spawnpoints: [] } }) }));
  assert.match(text(), /The map has no start yet/);
  await page.close();
});
