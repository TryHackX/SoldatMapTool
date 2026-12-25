import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import express from 'express';
import type { IndexMetaResponse, OwnWorkNotice, ProgramState, PythonState, TroublesResponse, WrongNow } from '../src/shared/apiTypes';
import { APP_VERSION } from '../src/shared/version';
import { recentTroubles, rememberTrouble } from '../src/server/logger';
import { askPython, PythonCheck } from '../src/server/pythonCheck';
import { fullDisks, systemRouter } from '../src/server/systemRouter';
import { GeneratorService } from '../src/server/generatorService';
import { saveTrainingCheckpoint, saveTrainingFailure } from '../src/server/trainingCheckpoint';
import { tempDir } from './scratch';

const READY: PythonState = { state: 'ready', at: 1, python: '3.14.0', torch: '2.9.0', card: { name: 'RTX', bytes: 24e9 } };

async function program(t: TestContext, answers: PythonState[] = [READY]) {
  const root = tempDir('sms-system-'), clientDir = path.join(root, 'client'), packageFile = path.join(root, 'package.json');
  fs.mkdirSync(clientDir);
  fs.writeFileSync(path.join(clientDir, 'index.html'), 'a');
  fs.writeFileSync(packageFile, JSON.stringify({ version: APP_VERSION }));
  const meta = { soldatPath: root, validSoldatDir: true, incompatibleMapsCount: 0, scanStatus: { scanning: false, unavailableSources: [] as object[] } };
  const wrong = { failures: [] as Array<{ which: 'maps'; at: number; reason: string }>, copies: { broken: [], needsSecond: false } as OwnWorkNotice & { needsSecond: boolean } };
  let asked = 0;
  const python = new PythonCheck(path.join(root, 'python.json'), async () => answers[Math.min(asked++, answers.length - 1)]);
  const app = express().use('/api/system', systemRouter({ dataDir: root, clientDir, packageFile, canRestart: () => true, meta: () => meta as unknown as IndexMetaResponse,
    failures: () => wrong.failures, copies: () => wrong.copies, python }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(done => server.once('listening', done));
  t.after(() => server.close());
  const get = async <T,>(route: string) => (await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/api/system/${route}`)).json() as Promise<T>;
  return { root, clientDir, packageFile, meta, wrong, python, asked: () => asked, state: () => get<ProgramState>('state'), troubles: () => get<TroublesResponse>('troubles'),
    computer: (again = '') => get<{ game: object; python: PythonState }>('computer' + again) };
}

test('a new version on the disk and an interface that was built again are seen, but not while it is being built', async t => {
  const app = await program(t), page = path.join(app.clientDir, 'index.html');
  const first = await app.state();
  assert.deepEqual([first.newer, first.version, first.canRestart, first.wrong], [false, APP_VERSION, true, 0]);
  fs.rmSync(page);
  assert.equal((await app.state()).newer, false);
  fs.writeFileSync(page, 'b');
  fs.utimesSync(page, new Date(), new Date(Date.now() + 5000));
  const built = await app.state();
  assert.deepEqual([built.newer, built.built !== first.built, built.started === first.started], [true, true, true]);
  const other = await program(t);
  fs.writeFileSync(other.packageFile, '{"version":"99.0.0"}');
  assert.deepEqual([(await other.state()).newer, (await other.state()).version], [true, '99.0.0']);
});

test('what is wrong now is counted and named, and nothing of the maps is said while they are being read', async t => {
  const app = await program(t);
  Object.assign(app.meta, { validSoldatDir: false, incompatibleMapsCount: 3 });
  app.meta.scanStatus = { scanning: true, unavailableSources: [{ id: 'a', label: 'Old maps', path: 'X:/maps' }] };
  app.wrong.copies = { broken: [{ file: 'user-data.json', keptAs: 'x' }], needsSecond: true };
  app.wrong.failures = [{ which: 'maps', at: 5, reason: 'Too few maps' }];
  const kinds = async () => (await app.troubles()).now.map(one => one.kind);
  assert.deepEqual(await kinds(), ['source', 'file', 'no-second-copy', 'training']);
  app.meta.scanStatus.scanning = false;
  app.wrong.copies = { broken: [], needsSecond: true, copy: { place: 'here', message: 'no space' } };
  assert.deepEqual(await kinds(), ['game', 'source', 'maps', 'copy', 'training']);
  assert.equal((await app.state()).wrong, 5);
});

test('a drive with hardly any room is named once', () => {
  const root = tempDir('sms-disk-'), space = (free: number) => (() => ({ bavail: free / 4096, bsize: 4096 })) as unknown as typeof fs.statfsSync;
  assert.deepEqual(fullDisks([root, root, path.join(root, 'gone')], space(1e9)), [{ kind: 'disk', path: root, freeBytes: 1e9 }] satisfies WrongNow[]);
  assert.deepEqual(fullDisks([root], space(9e9)), []);
});

test('the last hundred warnings and errors are kept, the same one in one place, with a reason a person understands', async t => {
  recentTroubles.length = 0;
  t.after(() => { recentTroubles.length = 0; });
  rememberTrouble('error', ['[Soldat Map Studio] API error:', Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' })]);
  rememberTrouble('error', ['[Soldat Map Studio] API error:', new TypeError('x is undefined')]);
  for (let i = 0; i < 3; i++) rememberTrouble('warning', ['the same']);
  const { log } = await (await program(t)).troubles();
  assert.deepEqual(log.map(({ level, times, reason }) => [level, times, reason]), [['warning', 3, undefined], ['error', 1, undefined], ['error', 1, 'There is no space left on the disk.']]);
  assert.match(log[1].detail, /TypeError: x is undefined\n\s+at /);
  for (let i = 0; i < 200; i++) rememberTrouble('warning', ['number ' + i]);
  assert.deepEqual([recentTroubles.length, recentTroubles[0].detail], [100, 'number 100']);
});

test('Python is asked once, a good answer outlives a restart, a bad one is asked for again', async t => {
  const missing: PythonState = { state: 'no-torch', at: Date.now(), python: '3.14.0' }, app = await program(t, [missing, READY]);
  assert.deepEqual([(await app.computer()).python.state, (await app.computer()).python.state, app.asked()], ['no-torch', 'no-torch', 1]);
  assert.ok(!fs.existsSync(path.join(app.root, 'python.json')));
  assert.deepEqual((await app.computer('?again=1')).python, READY);
  const never = async () => { throw Error('asked again'); };
  assert.deepEqual(await new PythonCheck(path.join(app.root, 'python.json'), never).check(), READY);
  assert.equal((await askPython(path.join(app.root, 'no-such-program'))).state, 'no-python');
});

test('a training that is due does not start by itself without Python, and starts when it is there', async t => {
  const dir = tempDir('sms-python-');
  let clock = Date.now();
  const app = await program(t, [{ state: 'no-python', at: clock }, READY]);
  t.mock.method(Date, 'now', () => clock);
  let started = 0;
  const service = new GeneratorService(dir, () => ({ tree: 'ok' }), (() => { started++; throw Error('stop here'); }) as never, app.python);
  service.configure({ device: 'cpu', automatic: { enabled: true, maps: 0, scenery: 1, quietMinutes: 1, intervalMinutes: 5 } });
  service.checkSchedule();
  clock += 2 * 60_000;
  for (let i = 0; i < 3; i++) { assert.equal(service.checkSchedule(), false); await new Promise(done => setTimeout(done, 5)); }
  assert.deepEqual([started, app.asked(), service.status().noPython], [0, 1, true]);
  await app.python.check(true);
  assert.throws(() => service.checkSchedule(), /stop here/);
  assert.deepEqual([started, service.status().noPython], [1, undefined]);
});

test('a training that failed is named until one of its kind succeeds', () => {
  const dir = tempDir('sms-failed-'), service = new GeneratorService(dir, () => ({}));
  assert.deepEqual(service.failures(), []);
  saveTrainingFailure(dir, 'maps', 'Too few maps', 1000);
  assert.deepEqual(service.failures(), [{ which: 'maps', at: 1000, reason: 'Too few maps' }]);
  saveTrainingCheckpoint(dir, 'maps', {}, 2000);
  assert.deepEqual(service.failures(), []);
});
