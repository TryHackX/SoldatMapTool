import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { currentEditorChoices, editorChoicesRouter } from '../src/server/editorChoices';
import { trainEditorChoices, type ChoicePoint, type EditorChoice } from '../src/shared/editorChoices';

const tree: ChoicePoint = { file: 'dąb.png', x: .2, y: .32, width: 70, height: 85, angle: .04, flip: false, level: 0 };
const rock: ChoicePoint = { ...tree, file: 'stone.bmp', x: .44, level: 1 };
const added: EditorChoice = { mode: 'ctf', terrain: 'terrain:191:aac6', texture: '', after: tree };
const removed: EditorChoice = { mode: 'trenchwars', terrain: 'terrain:56:88', texture: 'ice.bmp', before: rock };
const replaced: EditorChoice = { ...added, before: rock };
const moved: EditorChoice = { ...added, before: { ...tree, x: .7, flip: true, angle: -Math.PI } };
const empty = { sessions: 0, examples: 0, added: 0, removed: 0, replaced: 0, moved: 0, terrains: 0 };

async function fixture(t: TestContext) {
  const tmp = mkdtempSync(join(tmpdir(), 'sms-editor-choices-'));
  const dir = join(tmp, 'generator');
  const server = express().use('/choices', editorChoicesRouter(dir)).listen(0, '127.0.0.1');
  t.after(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(tmp, { recursive: true, force: true });
  });
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/choices';
  const send = (body: string) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
  const post = (session: string, seq: number, examples: unknown) => send(JSON.stringify({ session, seq, examples }));
  const read = async () => {
    const response = await fetch(url);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    return response.json();
  };
  return { dir, post, read, send };
}

test('editor persists RGB and independent PMS alpha, including zero, and validates every byte',async t=>{
  const {post,dir}=await fixture(t);
  const session=randomUUID();
  for(const rgba of [[0,12,23],[0,0,0,256],[3,-1,0,0],[1,1,1,0.5]]){
    assert.equal((await post(session,1,[{...added,after:{...tree,rgba}}])).status,400);
  }
  const rgba=[255,12,25,0];
  assert.equal((await post(session,1,[{...added,after:{...tree,rgba}}])).status,200);
  assert.equal(currentEditorChoices(dir)?.examples,1);
  // The same step again is known by its content, and an alpha of 1 instead of 0 is another content.
  assert.equal((await post(session,1,[{...added,after:{...tree,rgba}}])).status,200);
  assert.equal((await post(session,1,[{...added,after:{...tree,rgba:[255,12,25,1]}}])).status,409);
});

test('editor lessons count active sessions and unique terrains, and rebuild from each current snapshot', async t => {
  const { dir, post, read } = await fixture(t);
  const a = randomUUID(), b = randomUUID();
  assert.deepEqual(await read(), empty);
  assert.equal(currentEditorChoices(dir), undefined);
  assert.equal(existsSync(dir), false);

  const all = [added, removed, replaced, moved];
  assert.deepEqual(await (await post(a, 1, all)).json(),
    { sessions: 1, examples: 4, added: 1, removed: 1, replaced: 1, moved: 1, terrains: 2 });
  assert.deepEqual(currentEditorChoices(dir), trainEditorChoices(all));
  assert.equal((await post(b, 1, [added])).status, 200);
  assert.deepEqual(await read(), { sessions: 2, examples: 5, added: 2, removed: 1, replaced: 1, moved: 1, terrains: 2 });

  assert.equal((await post(a, 2, [replaced])).status, 200);
  assert.deepEqual(await read(), { ...empty, sessions: 2, examples: 2, added: 1, replaced: 1, terrains: 1 });
  assert.deepEqual(currentEditorChoices(dir), trainEditorChoices([replaced, added]));
  assert.equal((await post(a, 3, [])).status, 200);
  assert.deepEqual(currentEditorChoices(dir), trainEditorChoices([added]));
  assert.deepEqual(await (await post(b, 2, [])).json(), empty);
  assert.equal(currentEditorChoices(dir), undefined);
});

test('retry, undo and redo keep their order even when an empty snapshot arrives first', async t => {
  const { dir, post, read } = await fixture(t);
  const id = randomUUID();
  assert.equal((await post(id, 2, [])).status, 200);
  assert.equal((await post(id, 1, [removed])).status, 409);
  assert.equal((await post(id, 2, [added])).status, 409);
  assert.equal((await post(id, 2, [])).status, 200);
  assert.deepEqual(await read(), empty);
  assert.equal((await post(id, 3, [added])).status, 200);
  const reordered = { after: { file: tree.file, ...Object.fromEntries(Object.entries(tree).slice(1).reverse()) },
    texture: added.texture, mode: added.mode, terrain: added.terrain };
  assert.equal((await post(id.toUpperCase(), 3, [reordered])).status, 200);
  assert.equal((await post(id, 3, [removed])).status, 409);
  assert.deepEqual(await read(), { ...empty, examples: 1, sessions: 1, terrains: 1, added: 1 });
  const responses = await Promise.all([7, 5, 6, 8, 4].map(seq => post(id, seq, seq === 8 ? [removed] : [])));
  assert.equal(responses[3].status, 200);
  assert.deepEqual(currentEditorChoices(dir), trainEditorChoices([removed]));
});

test('editor choices reject invalid payloads atomically and allow the 1000-example boundary', async t => {
  const { post, send, dir, read } = await fixture(t);
  const id = randomUUID();
  assert.equal((await post('../wrong', 1, [added])).status, 400);
  for (const seq of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])
    assert.equal((await post(id, seq, [added])).status, 400);
  assert.equal((await send('invalid')).status, 400);
  assert.equal((await send(' '.repeat(1024 * 1024 + 1))).status, 413);
  assert.equal((await post(id, 1, Array(1001).fill(added))).status, 400);
  assert.equal(existsSync(dir), false);
  assert.equal((await post(id, 1, [added])).status, 200);
  for (const invalid of [
    null, {}, { ...added, after: undefined }, { ...added, before: null }, { ...moved, before: {} },
    { ...added, terrain: 'example' }, { ...added, texture: '../bad' }, { ...added, mode: 'unsupported' },
    { ...added, extra: true }, { ...removed, texture: 'a'.repeat(25) },
    ...[{ file: '../bad.png' }, { file: 'bad.txt' }, { file: 'a'.repeat(47) + '.png' },
      { width: 0 }, { height: null }, { x: 11 }, { y: -11 }, { angle: 4 },
      { level: 1.5 }, { level: 3 }, { flip: 1 }].map(p => ({ ...added, after: { ...tree, ...p } })),
  ]) {
    assert.equal((await post(id, 2, [removed, invalid])).status, 400);
  }
  assert.deepEqual(await read(), { ...empty, examples: 1, sessions: 1, added: 1, terrains: 1 });
  const bulk = Array.from({ length: 1000 }, (_, i) => ({ ...moved, after: { ...tree, x: i / 1000 } }));
  assert.deepEqual(await (await post(id, 2, bulk)).json(), { ...empty, examples: 1000, moved: 1000, sessions: 1, terrains: 1 });
});
