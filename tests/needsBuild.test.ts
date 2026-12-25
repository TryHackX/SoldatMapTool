import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { spawn, spawnSync } from 'node:child_process';

test('the interface is built again when it is missing, of another version or older than its sources', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sms-needs-build-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const put = (file: string, text: string, daysAgo: number) => {
    const full = path.join(dir, file), time = new Date(Date.now() - daysAgo * 86_400_000);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, text);
    fs.utimesSync(full, time, time);
  };
  const needed = () => spawnSync(process.execPath, [path.resolve('scripts/needs-build.mjs')], { cwd: dir }).status === 1;
  put('package.json', '{"version":"2.0.0"}', 9);
  put('src/client/App.tsx', '', 9);
  put('node_modules/vite/package.json', '{}', 9);
  assert.equal(needed(), true, 'nothing is built');
  put('dist/client/index.html', '', 5);
  put('dist/client/version.txt', '2.0.0', 5);
  assert.equal(needed(), false);
  // A newer version from a ZIP: its files are dated before the last build
  put('package.json', '{"version":"2.1.0"}', 7);
  assert.equal(needed(), true, 'another version');
  put('dist/client/version.txt', '2.1.0', 5);
  assert.equal(needed(), false);
  put('src/client/App.tsx', '// changed', 1);
  assert.equal(needed(), true, 'a newer source');
  fs.rmSync(path.join(dir, 'node_modules'), { recursive: true });
  assert.equal(needed(), false, 'without the tools to build, the interface that is there is used');
});

test('the libraries are installed again when an update names others, and never for another system or for tools left out on purpose', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sms-needs-install-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  type Entry = { version: string; dev?: boolean; optional?: boolean };
  const put = (file: string, packages: Record<string, Entry>) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), JSON.stringify({ packages }));
  };
  const needed = () => spawnSync(process.execPath, [path.resolve('scripts/needs-install.mjs')], { cwd: dir }).status === 1;
  const old = { 'node_modules/express': { version: '5.1.0' }, 'node_modules/vite': { version: '6.0.0', dev: true } };
  const elsewhere = { 'node_modules/@esbuild/linux-x64': { version: '1.0.0', optional: true } };
  put('package-lock.json', { '': { version: '2.7.0' }, ...old, ...elsewhere });
  assert.equal(needed(), true, 'nothing is installed');
  put('node_modules/.package-lock.json', old);
  assert.equal(needed(), false);
  put('package-lock.json', { '': { version: '2.8.0' }, ...old, ...elsewhere, 'node_modules/earcut': { version: '3.0.0' } });
  assert.equal(needed(), true, 'a new library');
  put('package-lock.json', { ...old, 'node_modules/express': { version: '5.2.0' } });
  assert.equal(needed(), true, 'another version');
  put('node_modules/.package-lock.json', { 'node_modules/express': { version: '5.2.0' } });
  assert.equal(needed(), false, 'the download without the tools to build');
});

/** The supervisor with a stand-in for the server that ends with the given code. */
function startWith(t: TestContext, code: number, port: number) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sms-serve-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [file, text] of [['src/server/index.ts', `process.exit(${code})`], ['node_modules/tsx/index.js', ''], ['node_modules/tsx/package.json', '{"name":"tsx","main":"index.js"}']]) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  }
  const child = spawn(process.execPath, [path.resolve('scripts/serve.mjs')], { cwd: dir, env: { ...process.env, PORT: String(port) } });
  let said = '';
  child.stdout.on('data', (text) => { said += text; });
  return new Promise<{ status: number | null; said: string }>((done) => child.on('close', (status) => done({ status, said })));
}

test('a second start finds the running application, and another program on the port stays an error', async (t) => {
  let answer: unknown = { configured: true, signedIn: false, font: false };
  const server = http.createServer((_req, res) => res.end(JSON.stringify(answer))).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  const running = await startWith(t, 76, port);
  assert.equal(running.status, 0);
  assert.match(running.said, new RegExp(`already running at http://127.0.0.1:${port}/`));
  answer = { status: 'something else' };
  assert.equal((await startWith(t, 76, port)).status, 76);
  assert.equal((await startWith(t, 1, port)).status, 1, 'a server that failed');
});
