import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import express from 'express';
import { renameInLists, savedRatingListsRouter, undoInLists } from '../src/server/savedRatingLists';
import type { ListPosition, SavedListInfo, SavedRatingList } from '../src/shared/savedRatingLists';

const initial: ListPosition = {offset:0, state:'all', search:'', skipped:[], view:'rows'};
const position: ListPosition = {
  offset:32, state:'unrated', search:'Żółć', skipped:['r/'+'a'.repeat(24)], resumeId:'source:10', view:'queue'
};

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'saved-rating-lists-'));
  let server: Server;
  async function close() {
    if (server?.listening) await new Promise<void>(resolve => server.close(() => resolve()));
  }
  async function restart() {
    await close();
    const app = express();
    app.use('/lists', express.json({limit:'12mb'}), savedRatingListsRouter(dir));
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
  }
  t.after(async () => {
    await close();
    await rm(dir, {recursive:true, force:true});
  });
  await restart();
  async function send<T = SavedRatingList>(action: string, body?: unknown, status = 200): Promise<T> {
    const url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/lists/' + action;
    const response = await fetch(url, body === undefined ? {} : {
      method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)
    });
    assert.equal(response.status, status);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    return await response.json() as T;
  }
  return {dir, send, restart};
}

test('Lists and progress survive reopening, preserve exact pasted text and remain independent of training', async t => {
  const {dir, send, restart} = await fixture(t);
  assert.deepEqual(await send(''), {items:[]});
  const list = '\uFEFF ctf_Żółć.pms \r\n\r\n   \t \rclimb 🌙\n"Map 3"; Map 4 \n';
  const first = await send('save', {name:' Zażółć ', list});
  assert.equal(first.name, 'Zażółć');
  assert.equal(first.version, 1);
  assert.equal(first.lines, 3);
  assert.equal(first.list, list);
  assert.deepEqual(first.position, initial);
  const second = await send('save', {name:'Other', list:'A'});
  const index = () => send<{items:SavedListInfo[]}>('');
  assert.deepEqual((await index()).items.map(item => item.id), [second.id, first.id]);
  const saved = await send<SavedListInfo>('position', {id:first.id, version:first.version, position});
  assert.equal(saved.version, first.version);
  assert.deepEqual(saved.position, position);
  assert.ok(saved.updatedAt > second.updatedAt);
  assert.ok(!('list' in saved));
  await restart();
  assert.deepEqual(await send(first.id), {...saved, list});
  assert.deepEqual(await send(second.id), second);
  const {items} = await index();
  assert.deepEqual(items.map(item => item.id), [first.id, second.id]);
  assert.deepEqual(items[0], saved);
  assert.ok(items.every(item => !('list' in item)));
  assert.deepEqual(await readdir(dir), ['saved-rating-lists.sqlite']);
});

test('Renaming retains progress while content changes reset it unless an explicit position is supplied', async t => {
  const {send} = await fixture(t);
  const original = {name:'List', list:'A\nB'};
  const {id,version} = await send('save', {...original, position});
  const renamed = await send('save', {...original, id, version, name:'LIST'});
  assert.equal(renamed.version, 2);
  assert.deepEqual(renamed.position, position);
  const changed = await send('save', {id,version:2,name:'Updated',list:'A\r\nB'});
  assert.equal(changed.version, 3);
  assert.deepEqual(changed.position, initial);
  const custom: ListPosition = {offset:0,state:'rated',search:'C',skipped:[],view:'preview',resumeId:'C'};
  const updated = await send('save', {id,version:3,name:'Final',list:'C',position:custom});
  assert.equal(updated.version, 4);
  assert.deepEqual(updated.position, custom);
  assert.deepEqual(await send(id), updated);
});

test('Unicode duplicate names and stale writes fail atomically, including late position updates', async t => {
  const {send} = await fixture(t);
  const first = await send('save', {name:'Żółć',list:'a'});
  const second = await send('save', {name:'Beta',list:'b'});
  const duplicate = {name:' ŻÓŁĆ '.normalize('NFD'),list:'duplicate'};
  assert.deepEqual(await send('save', duplicate, 409), {error:'duplicate'});
  assert.deepEqual(await send('save', {...duplicate,id:second.id,version:1}, 409), {error:'duplicate'});
  assert.deepEqual(await send(second.id), second);
  const changed = await send('save', {name:first.name,list:'changed',id:first.id,version:1});
  assert.deepEqual(await send('save', first, 409), {error:'conflict'});
  assert.deepEqual(await send('position', {id:first.id,version:1,position}, 409), {error:'conflict'});
  assert.deepEqual(await send(first.id), changed);
  assert.deepEqual(await send('00000000-0000-0000-0000-000000000000', undefined, 404), {error:'missing'});
});

test('Invalid names, body, identifiers, text, versions and checkpoints never overwrite a stored list', async t => {
  const {send} = await fixture(t);
  const good = {name:'Test',list:'ctf_A'};
  const saved = await send('save', good);
  assert.deepEqual(await send('bad-id', undefined, 400), {error:'invalid'});
  for (const body of [[], {}, {...good,id:saved.id}, {...good,version:1}, {...good,id:'bad',version:1},
    {...good,name:'  '}, {...good,name:'a\nb'}, {...good,name:'x'.repeat(121)},
    {...good,list:'   '}, {...good,list:'x\u0000y'}, {...good,list:'x'.repeat(2_000_001)},
    {...good,list:'\ud800'}, {...good,position:null}]) {
    assert.deepEqual(await send('save', body, 400), {error:'invalid'});
  }
  for (const bad of [{offset:-1}, {offset:1.5}, {state:'unknown'}, {view:'unknown'}, {resumeId:42},
    {search:'x'.repeat(161)}, {skipped:'x'}, {skipped:['r/12']}, {skipped:[{}]}]) {
    assert.deepEqual(await send('position', {id:saved.id,version:1,position:{...position,...bad}}, 400), {error:'invalid'});
  }
  assert.deepEqual(await send(saved.id), saved);
});

test('The skipped-key budget covers every position and replacing one releases its allocation', async t => {
  const {send} = await fixture(t);
  const first = await send('save', {name:'One',list:'A',position});
  const skipped = Array.from({length:50_000},(_,i) => 'r/'+i.toString(16).padStart(24,'0'));
  const body = {name:'Two',list:'B',position:{...initial,skipped}};
  assert.deepEqual(await send('save', body, 400), {error:'invalid'});
  await send('position', {id:first.id,version:1,position:initial});
  const second = await send('save', body);
  assert.equal(second.position.skipped.length, 50_000);
});

test('A list is deleted only in the version that was shown', async t => {
  const {send} = await fixture(t);
  const first = await send('save', {name:'One',list:'A'});
  const second = await send('save', {name:'Two',list:'B'});
  assert.deepEqual(await send('delete', {id:first.id,version:2}, 409), {error:'conflict'});
  assert.deepEqual(await send('delete', {id:first.id}, 400), {error:'invalid'});
  await send('delete', {id:first.id,version:1});
  assert.deepEqual((await send<{items:SavedListInfo[]}>('')).items.map(item => item.id), [second.id]);
  assert.equal((await send('save', {name:'One',list:'A'})).version, 1, 'the name is free again');
});

test('A renamed map keeps its place in the saved lists, and only whole names change', async t => {
  const {dir, send} = await fixture(t);
  const renamed = (from: string, to: string) => renameInLists(dir, {id:from.toLowerCase(),name:from}, {id:to.toLowerCase(),name:to});
  const rename = (from: string, to: string) => renamed(from, to).length;
  assert.equal(rename('a', 'b'), 0);
  const list = '\uFEFFctf_Ash.pms\r\nctf_ash2\r\nmy ctf_ash\n"D:\\maps\\CTF_ASH.pms"; ctf_ash ,x_ctf_ash\tctf_ash\nctf_ash b';
  const saved = await send('save', {name:'One',list,position:{...position,resumeId:'ctf_ash'}});
  const other = await send('save', {name:'Two',list:'other'});
  assert.equal(rename('ctf_Ash', 'ctf_$&New'), 1);
  const now = await send(saved.id);
  assert.equal(now.list, '\uFEFFctf_$&New.pms\r\nctf_ash2\r\nmy ctf_ash\n"D:\\maps\\ctf_$&New.pms"; ctf_$&New ,x_ctf_ash\tctf_$&New\nctf_ash b');
  assert.deepEqual([now.version, now.position.resumeId, now.lines], [2, 'ctf_$&new', saved.lines]);
  assert.deepEqual(await send(other.id), other);
  assert.equal(rename('.*', 'x'), 0);
});

test('A renaming is taken back in the lists where it changed something, also when the new name was in them before', async t => {
  const {dir, send} = await fixture(t);
  const rename = (from: string, to: string) => renameInLists(dir, {id:from,name:from}, {id:to,name:to});
  const list = 'ctf_ex1\nCTF_ex1_7aa8e487.pms, ctf_ex1_7aa8e487\nctf_b_98a96';
  const {id} = await send('save', {name:'One',list,position:{...position,resumeId:'ctf_ex1_7aa8e487'}});
  const edited = await send('save', {name:'Two',list:'ctf_ex1_7aa8e487'});
  const changes = [...rename('ctf_ex1_7aa8e487', 'ctf_ex1'), ...rename('ctf_b_98a96', 'ctf_b')];
  assert.equal((await send(id)).list, 'ctf_ex1\nctf_ex1.pms, ctf_ex1\nctf_b');
  await send('save', {id:edited.id,version:2,name:'Two',list:'ctf_ex1\nctf_c'});
  undoInLists(dir, changes);
  const now = await send(id);
  assert.deepEqual([now.list, now.position.resumeId, now.version], [list, 'ctf_ex1_7aa8e487', 4]);
  assert.equal((await send(edited.id)).list, 'ctf_ex1\nctf_c', 'a list he saved since stays as he left it');
});
