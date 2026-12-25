import { all, click, get, render, settle } from './dom';
import test from 'node:test';
import assert from 'node:assert/strict';
import { act, createElement, type FC } from 'react';
import { EditorChecksPanel } from '../src/client/editor/components/EditorChecksPanel';
import { EditorTopBar } from '../src/client/editor/components/EditorTopBar';
import { EditorDocument } from '../src/client/editor/EditorDocument';
import { safeRepairs } from '../src/client/editor/safeRepairs';
import { useDeferredValidation } from '../src/client/editor/useDeferredValidation';
import { createEmptyMap } from '../src/shared/emptyMap';
import { mapOf, triangle } from './openEditor';
import type { MapValidationIssue } from '../src/shared/mapValidator';
import type { PmsMapData } from '../src/shared/pmsParser';

/** A check is due when the test says so, however slow the computer is */
const DELAY = 4321, due = new Map<number, () => void>(), { setTimeout: later, clearTimeout: never } = window;
window.setTimeout = ((work: () => void, ms?: number) => {
  if (ms !== DELAY) return later.call(window, work, ms);
  due.set(-due.size - 1, work);
  return -due.size;
}) as typeof window.setTimeout;
window.clearTimeout = ((id: never) => { if (!due.delete(id)) never.call(window, id); }) as typeof window.clearTimeout;
const OPTIONS = { knownTexturesLower: null, knownSceneriesLower: null, mapBaseName: 'test', climb: false, includeHints: false };

/** The badge of the top bar and the Checks panel as the App shows them for a map */
async function openChecks(map: PmsMapData) {
  const marks: unknown[] = [], opened: string[] = [], fixed: string[] = [];
  const onMark = (point: unknown) => { marks.push(point); };
  let result!: ReturnType<typeof useDeferredValidation>;
  const Screen: FC<{ map: PmsMapData; documentId: string; panel?: boolean; issues?: MapValidationIssue[] }> = ({ map: shown, documentId, panel = true, issues }) => {
    result = useDeferredValidation(shown, { ...OPTIONS, documentId }, DELAY);
    const rows = (issues ?? result.issues).map(issue => ({ ...issue, message: issue.id }));
    const count = (severity: string) => rows.filter(issue => issue.severity === severity).length;
    return createElement('div', null,
      createElement(EditorTopBar as unknown as FC<Record<string, unknown>>, { snapshot: new EditorDocument({ map: shown }).getSnapshot(),
        validationErrors: count('error'), validationWarnings: count('warning'), validationPending: result.pending }),
      panel && createElement(EditorChecksPanel, { issues: rows, pending: result.pending, hintsEnabled: false, onOpenPolyFixer() {}, onRemoveUnusedScenery() {}, onToggleHints() {},
        findSafeRepairs: () => safeRepairs(shown, () => false), solidTexture: true, floors: { places: [], smoothing: false, smooth() {} }, onRepairEverythingSafe: () => fixed.push('everything safe'),
        onOpenIssue: issue => opened.push(issue.id), onFixIssue: issue => fixed.push(issue.id), onMark }));
  };
  const props = { map, documentId: 'a' };
  const page = await render(createElement(Screen, props));
  return {
    marks, opened, fixed, get pending() { return result.pending; },
    show: (more: Partial<Parameters<typeof Screen>[0]>) => page.rerender(createElement(Screen, Object.assign(props, more))),
    checked: () => act(() => { for (const [id, work] of [...due]) { due.delete(id); work(); } }),
  };
}
const broken = (title: string): PmsMapData => ({ ...createEmptyMap(), mapName: title });
const LONG = 'x'.repeat(39);

test('while a map is checked again the last problems stay, cannot be used and nobody reads "Valid"', async () => {
  const checks = await openChecks(broken(LONG));
  get('button', 'Checking…');
  assert.equal(all('button', 'Valid').length, 0);
  assert.ok(!document.body.textContent!.includes('The check found nothing wrong'));
  await checks.checked();
  const errors = /^\d+ errors?$/;
  const row = get('button', 'limit_title');
  const before = get('button', errors).textContent;
  await checks.show({ map: broken(LONG + 'y') });
  assert.equal(checks.pending, true);
  assert.equal(get('button', errors).textContent, before);
  assert.equal(get('button', 'limit_title'), row, 'the same row, so the list keeps its place');
  assert.equal((row as HTMLButtonElement).disabled, true);
  await click(row);
  assert.deepEqual(checks.opened, []);
  await checks.checked();
  await click(get('button', 'limit_title'));
  assert.deepEqual(checks.opened, ['limit_title']);
  // The problems of one map are never shown for another
  await checks.show({ map: broken('good'), documentId: 'b' });
  assert.equal(all('button', 'limit_title').length, 0);
  get('button', 'Checking…');
});

test('the ring of an opened problem goes with the next problem, a repair and the panel', async () => {
  const checks = await openChecks(broken('good'));
  await checks.checked();
  const issue = (id: string, more: Partial<MapValidationIssue> = {}): MapValidationIssue => ({ id, severity: 'warning', messageKey: 'map_has_no_player_spawn_points_types_0_4', ...more });
  const point = { x: 5, y: 6, radius: 7 };
  await checks.show({ issues: [issue('here', { focusPoint: point, fix: { kind: 'delete_polygons', polygons: [0] } }), issue('elsewhere')] });
  await click(get('button', 'here'));
  await click(get('button', 'elsewhere'));
  assert.deepEqual(checks.marks, [point, null]);
  await click(get('button', 'here'));
  await click(get('button', 'Fix'));
  assert.deepEqual(checks.marks.slice(2), [point, null]);
  assert.deepEqual(checks.fixed, ['here']);
  await click(get('button', 'here'));
  await checks.show({ panel: false });
  await settle();
  assert.deepEqual(checks.marks.slice(4), [point, null]);
});

test('one button repairs everything safe and says how much; without anything to repair it is not there', async () => {
  const ground = triangle([0, 0], [400, 0], [0, 400]), empty = () => triangle([50, 50], [90, 50], [70, 50]);
  const checks = await openChecks(mapOf({ polygons: [ground, empty(), empty()] }));
  assert.equal(all('button', /^Repair everything safe/).length, 0, 'not before the first check');
  await checks.checked();
  await click(get('button', 'Repair everything safe (2)'));
  assert.deepEqual([checks.fixed, checks.marks], [['everything safe'], [null]]);
  await checks.show({ map: mapOf({ polygons: [ground] }) });
  assert.equal((get('button', 'Repair everything safe (2)') as HTMLButtonElement).disabled, true, 'the count of the check before');
  await checks.checked();
  assert.equal(all('button', /^Repair everything safe/).length, 0);
});
