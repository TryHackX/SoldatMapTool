import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import express from 'express';
import { sendError } from '../src/server/apiErrors';
import { LibraryError } from '../src/server/libraryTools';
import { DialogUnavailableError } from '../src/server/platform';
import { WorkshopError } from '../src/server/safeFileWriter';
import { ZipSafetyError } from '../src/server/zipSafety';
import { tempDir } from './scratch';

/** What a route answers and what the log gets when its work throws this */
async function answer(t: TestContext, work: () => unknown, fallback?: number) {
  const log = t.mock.method(console, 'error', () => {});
  const app = express();
  app.get('/', (_req, res) => { try { res.json(work()); } catch (err) { sendError(res, err, fallback); } });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  try {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
    return { status: res.status, error: (await res.json() as { error: string }).error,
      // Node 22 also says here that its SQLite is experimental
      logged: log.mock.calls.filter((call) => !/ExperimentalWarning/.test(String(call.arguments[0]))).map((call) => call.arguments[1]) };
  } finally {
    server.close();
    log.mock.restore();
  }
}
const failing = (err: unknown) => () => { throw err; };

test('a failure of the system or a mistake in the program is logged and never a wrong request', async (t) => {
  const file = path.join(tempDir('sms-errors-'), 'maps');
  fs.mkdirSync(file);
  const real = await answer(t, () => fs.readFileSync(file), 400);
  assert.equal(real.status, 500);
  assert.equal(real.logged.length, 1);
  for (const [code, text] of [['ENOSPC', /no space left/], ['EBUSY', /Another program uses this file/], ['EACCES', /Another program uses this file/]] as const) {
    const err = Object.assign(new Error(code + ': something'), { code, path: file });
    const said = await answer(t, failing(err), 400);
    assert.deepEqual([said.status, said.logged], [500, [err]]);
    assert.match(said.error, text);
    assert.ok(said.error.includes(file), 'and names the file');
  }
  const written = Object.assign(new Error('EPERM: rename'), { code: 'EPERM', path: file + '.1.tmp', dest: file });
  assert.ok((await answer(t, failing(written))).error.endsWith(`(${file})`));
  assert.equal((await answer(t, () => (undefined as unknown as string[]).length, 400)).status, 500);
});

test('a wrong request keeps its status; only an error without one leaves a trace', async (t) => {
  const plain = await answer(t, failing(new Error('Enter a name for the options.')), 400);
  assert.deepEqual([plain.status, plain.error, plain.logged.length], [400, 'Enter a name for the options.', 1]);
  for (const [err, status] of [[new WorkshopError('exists', 409), 409], [new LibraryError('none'), 400], [new ZipSafetyError('unsafe'), 400]] as const) {
    assert.deepEqual(await answer(t, failing(err)), { status, error: err.message, logged: [] });
  }
  assert.equal((await answer(t, failing(new DialogUnavailableError('type it in')))).status, 501);
});
