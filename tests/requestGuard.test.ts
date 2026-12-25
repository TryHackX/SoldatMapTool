import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { requestGuard, servableAsset } from '../src/server/requestGuard';
import { ExportDownloads } from '../src/server/exportDownloads';
import { tempDir } from './scratch';

function send(requestPath: string, headers: Record<string, string>) {
  const guard = requestGuard(() => ({ foreign: 'foreign', blocked: 'blocked' }));
  const sent: { status?: number; error?: string; headers: Record<string, string>; passed: boolean } = { headers: {}, passed: false };
  const res = {
    status(code: number) { sent.status = code; return this; },
    json(body: { error: string }) { sent.error = body.error; return this; },
    setHeader(name: string, value: string) { sent.headers[name.toLowerCase()] = value; },
  };
  guard({ path: requestPath, headers } as never, res as never, () => { sent.passed = true; });
  return sent;
}
const host = { host: '127.0.0.1:4321' };

test('another site cannot reach the API under any spelling of its path', () => {
  // What the application itself and a typed address send.
  assert.ok(send('/api/index/meta', { ...host, 'sec-fetch-site': 'same-origin' }).passed);
  assert.ok(send('/api/index/meta', host).passed);
  // A picture, a script or a link on a foreign page. Routes match without regard to letter case,
  // so /API/… reaches the same handler as /api/… and must be refused as well.
  for (const spelled of ['/api/exports/download', '/API/exports/download', '/Api/library/near-copies', '/aPi/admin/status'])
    for (const site of ['cross-site', 'same-site']) {
      const sent = send(spelled, { ...host, 'sec-fetch-site': site });
      assert.deepEqual([sent.passed, sent.status, sent.error], [false, 403, 'blocked'], spelled + ' ' + site);
    }
  // Following a link to the application from elsewhere still opens it.
  assert.ok(send('/', { ...host, 'sec-fetch-site': 'cross-site' }).passed);
});

test('foreign hosts and foreign origins are refused, and no page may be framed or re-typed', () => {
  assert.deepEqual([send('/api/x', { host: 'evil.example:4321' }).status, send('/', { host: 'evil.example' }).error], [403, 'foreign']);
  assert.equal(send('/api/x', { ...host, origin: 'https://evil.example' }).status, 403);
  assert.equal(send('/api/x', { ...host, origin: 'null' }).status, 403);
  const own = send('/api/x', { ...host, origin: 'http://127.0.0.1:4321' });
  assert.ok(own.passed);
  assert.equal(own.headers['x-content-type-options'], 'nosniff');
  assert.equal(own.headers['x-frame-options'], 'SAMEORIGIN');
  assert.match(own.headers['content-security-policy'], /frame-ancestors 'self'/);
  assert.ok(send('/', { host: 'localhost:4321' }).passed);
});

test('only pictures are served from texture and scenery folders', () => {
  for (const name of ['tree.png', 'TREE.BMP', 'a.gif', 'b.jpeg', 'c.jpg', 'd.webp', 'e.tga', 'f.dds']) assert.ok(servableAsset(name), name);
  for (const name of ['notes.html', 'logo.svg', 'tree.png.html', 'run.js', 'readme', 'a.png ', 'x.htm']) assert.ok(!servableAsset(name), name);
});

test('a download link never looks at a file on another machine before it is checked', () => {
  const dir = tempDir('sms-guard-');
  const downloads = new ExportDownloads([path.join(dir, 'packs')], path.join(dir, 'key'));
  // If one of these were looked at, the call would wait for the network and then throw.
  for (const remote of ['\\\\no-such-host.invalid\\share\\x.png', '//no-such-host.invalid/share/x.zip', '\\\\?\\UNC\\no-such-host.invalid\\share\\x.png'])
    assert.equal(downloads.resolve(remote, 'f'.repeat(64)), undefined, remote);
  // An ordinary file under an export folder is served as before.
  fs.mkdirSync(path.join(dir, 'packs'));
  const file = path.join(dir, 'packs', 'pack.zip');
  fs.writeFileSync(file, 'zip');
  assert.equal(downloads.resolve(file, undefined), fs.realpathSync(file));
});
