import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { TSX_ARGS } from '../src/server/platform';
import { tempDir } from './scratch';

const from = (file: string) => JSON.stringify(pathToFileURL(path.resolve(file)).href);
/** A server with the restart route: an answer that takes long, a file that is written slowly, and work that only a restart ends. */
const SERVER = `import express from ${from('node_modules/express/index.js')};
import fs from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { installLocalRestart } from ${from('src/server/localRestart.ts')};
const app = express(), port = Number(process.env.PORT);
let work = [];
app.use(express.json());
app.get('/api/admin/status', (_req, res) => { res.json({}); });
app.get('/slow', async (req, res) => { await delay(Number(req.query.ms)); res.json({}); });
app.post('/work', (_req, res) => { work = ['a training']; res.json({}); });
app.post('/api/system/pick-folder', () => {});
app.post('/write', async (_req, res) => {
  fs.writeFileSync('written', 'half');
  await delay(1500);
  fs.writeFileSync('written', 'whole');
  res.json({});
});
const enable = installLocalRestart(app, 'data', port, () => work);
const server = app.listen(port, '127.0.0.1', () => { enable(server); console.log('ready'); });
`;

async function serverIn(t: TestContext) {
  const root = tempDir('sms-restart-'), probe = http.createServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const port = (probe.address() as { port: number }).port;
  await new Promise(done => probe.close(done));
  fs.writeFileSync(path.join(root, 'server.mts'), SERVER);
  const env = { ...process.env, PORT: String(port), SMS_MANAGED_RESTART: '1' };
  const child = spawn(process.execPath, [...TSX_ARGS, path.join(root, 'server.mts')], { cwd: root, env, stdio: ['ignore', 'pipe', 'inherit'] });
  const ended = once(child, 'exit').then(([code]) => ({ code, at: Date.now() }));
  t.after(async () => { child.kill('SIGKILL'); await ended; });
  await once(createInterface({ input: child.stdout }), 'line');
  const url = `http://127.0.0.1:${port}`;
  return {
    root, port, url, ended, env, running: () => child.exitCode === null,
    fromWindow: (body: object = {}) => fetch(url + '/api/system/restart', { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }),
    restart: (body: object = {}) => fetch(url + '/api/system/local-restart', { method: 'POST', body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json', 'X-Studio-Restart': fs.readFileSync(path.join(root, 'data', 'runtime', `restart-${port}`), 'utf8') } }),
  };
}

test('a page that keeps asking over a busy connection holds a restart up for a few seconds at most', async t => {
  const { port, ended, restart, url } = await serverIn(t);
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  t.after(() => agent.destroy());
  let over = false;
  const poll = (ms: number) => {
    http.get({ port, host: '127.0.0.1', path: `/slow?ms=${ms}`, agent }, res => { res.resume(); res.once('end', () => { if (!over) poll(300); }); })
      .on('error', () => { over = true; });
  };
  poll(2000);
  const longest = fetch(url + '/slow?ms=20000').then(() => 'answered', () => 'cut');
  await new Promise(done => setTimeout(done, 300));
  const from = Date.now();
  assert.equal((await restart()).status, 202);
  const { code, at } = await ended;
  over = true;
  assert.equal(code, 75);
  assert.ok(at - from < 8000, `${at - from} ms`);
  assert.equal(await longest, 'cut');
});

test('a restart waits until a file is written, also when the page that asked for it is gone', async t => {
  for (const gone of [false, true]) {
    const { root, url, ended, restart } = await serverIn(t), page = new AbortController();
    const answer = fetch(url + '/write', { method: 'POST', signal: page.signal }).then(res => res.status, () => 'gone');
    await new Promise(done => setTimeout(done, 300));
    if (gone) page.abort();
    assert.equal((await restart()).status, 202);
    assert.equal(await answer, gone ? 'gone' : 200);
    assert.equal((await ended).code, 75);
    assert.equal(fs.readFileSync(path.join(root, 'written'), 'utf8'), 'whole');
  }
});

test('a window of the program restarts it with the same question, hears that files are being written, and an open folder window holds nothing up', async t => {
  const { root, url, ended, fromWindow, running } = await serverIn(t);
  await fetch(url + '/work', { method: 'POST' });
  const refused = await fromWindow();
  assert.deepEqual([refused.status, await refused.json()], [409, { running: ['a training'] }]);
  assert.ok(running());
  void fetch(url + '/api/system/pick-folder', { method: 'POST' }).catch(() => {});
  void fetch(url + '/write', { method: 'POST' }).catch(() => {});
  await new Promise(done => setTimeout(done, 300));
  const asked = Date.now(), answer = await fromWindow({ force: true });
  assert.deepEqual([answer.status, await answer.json()], [202, { restarting: true, writing: 1 }]);
  const { code, at } = await ended;
  assert.equal(code, 75);
  assert.equal(fs.readFileSync(path.join(root, 'written'), 'utf8'), 'whole');
  assert.ok(at - asked < 6000, `${at - asked} ms`);
});

test('a window cannot reset the login of the administration with a restart', async t => {
  const { root, ended, fromWindow } = await serverIn(t), account = path.join(root, 'data', 'admin', 'account.json');
  fs.mkdirSync(path.dirname(account), { recursive: true });
  fs.writeFileSync(account, '{}');
  assert.equal((await fromWindow({ reset: true })).status, 202);
  assert.equal((await ended).code, 75);
  assert.ok(fs.existsSync(account));
});

test('a restart that would end a training asks first', async t => {
  const { root, url, env, ended, restart, running } = await serverIn(t);
  await fetch(url + '/work', { method: 'POST' });
  const refused = await restart();
  assert.deepEqual([refused.status, await refused.json()], [409, { running: ['a training'] }]);
  const command = (...args: string[]) => {
    const child = spawn(process.execPath, [path.resolve('scripts/restart.mjs'), ...args], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
    // Its folder can only be removed when it has ended
    const closed = once(child, 'close');
    t.after(async () => { child.kill('SIGKILL'); await closed; });
    let text = '';
    for (const out of [child.stdout, child.stderr]) out.on('data', part => { text += part; });
    return closed.then(([code]) => ({ code, text }));
  };
  // Nobody is there to answer the question.
  const { code, text } = await command();
  assert.equal(code, 1);
  assert.match(text, /A restart now would end:\s+- a training\.\s[^]*Add --force/);
  assert.ok(running());
  void command('--force');
  assert.equal((await ended).code, 75);
});
