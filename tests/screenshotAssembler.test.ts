import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import type {AddressInfo} from 'node:net';
import express from 'express';
import sharp from 'sharp';
import {addSessionTile, cancelTileSession, createTileSession, finalizeTileSession, publishScreenshot} from '../src/server/screenshotAssembler';
import {createScreenshotRouter} from '../src/server/screenshotRouter';

async function fixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sms-screenshot-'));
  t.after(() => {
    assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir()));
    assert.match(path.basename(root), /^sms-screenshot-[a-zA-Z0-9]+$/);
    fs.rmSync(root, {recursive:true, force:true});
  });
  const outDir = path.join(root, 'output');
  fs.mkdirSync(outDir);
  const target = path.join(outDir, 'map.png');
  const png = (background: string) => sharp({create:{width:2,height:1,channels:4,background}}).png().toBuffer();
  const previous = await png('red');
  fs.writeFileSync(target, previous);
  const id = createTileSession({mapName:'map', width:2, height:1, format:'png', cacheRoot:root});
  addSessionTile(id, 0, 0, await png('blue'));
  const assertClosed = () => {
    assert.deepEqual(fs.readdirSync(outDir), ['map.png']);
    assert.deepEqual(fs.readdirSync(path.join(root, 'tile-sessions')), []);
    assert.throws(() => addSessionTile(id, 0, 0, previous), {status:404});
  };
  return {id,outDir,target,previous,assertClosed};
}

test('existing screenshot survives an encoder failure after the first output bytes', async t => {
  const {id,outDir,target,previous,assertClosed} = await fixture(t);
  t.mock.method(sharp.prototype, 'toFile', async (output: string) => {
    fs.writeFileSync(output, Buffer.from('partial encoded image'));
    throw new Error('encoder failed');
  });
  await assert.rejects(finalizeTileSession(id, outDir, 'map.png'), /encoder failed/);
  assert.deepEqual(fs.readFileSync(target), previous);
  assertClosed();
});

test('cancelling a running composition discards staged output and releases input tiles', async t => {
  const {id,outDir,target,previous,assertClosed} = await fixture(t);
  const pending = finalizeTileSession(id, outDir, 'map.png');
  cancelTileSession(id);
  await assert.rejects(pending, {status:404});
  assert.deepEqual(fs.readFileSync(target), previous);
  assertClosed();
});

test('one finalizer publishes the image and rejects late tiles or concurrent finalization', async t => {
  const {id,outDir,target,previous,assertClosed} = await fixture(t);
  const pending = finalizeTileSession(id, outDir, 'map.png');
  assert.throws(() => addSessionTile(id, 0, 0, previous), {status:409});
  await assert.rejects(finalizeTileSession(id, outDir, 'map.png'), {status:409});
  const result = await pending;
  assert.equal(result.outputPath, target);
  assert.equal(result.sizeBytes, fs.statSync(target).size);
  const pixels = await sharp(target).ensureAlpha().raw().toBuffer();
  assert.deepEqual([...pixels], [0,0,255,255,0,0,255,255]);
  assertClosed();
});

test('skip existing keeps an image that is already at the target, even one written during rendering', async t => {
  const {id,outDir,target,previous,assertClosed} = await fixture(t);
  const result = await finalizeTileSession(id, outDir, 'map.png', undefined, 'skip');
  assert.equal(result.skipped, true);
  assert.equal(result.outputPath, target);
  assert.deepEqual(fs.readFileSync(target), previous);
  assertClosed();
});

test('skip existing still publishes a new image and never leaves its temporary file', async t => {
  const {outDir} = await fixture(t);
  const tmp = path.join(outDir, 'fresh.png.tmp');
  const fresh = path.join(outDir, 'fresh.png');
  fs.writeFileSync(tmp, 'new image');
  assert.deepEqual(publishScreenshot(tmp, fresh, 'skip', 9), {outputPath:fresh, fileName:'fresh.png', sizeBytes:9});
  assert.equal(fs.readFileSync(fresh, 'utf8'), 'new image');
  fs.writeFileSync(tmp, 'second image');
  assert.equal(publishScreenshot(tmp, fresh, 'skip', 12).skipped, true);
  assert.equal(fs.readFileSync(fresh, 'utf8'), 'new image');
  assert.deepEqual(fs.readdirSync(outDir).sort(), ['fresh.png', 'map.png']);
});

test('a WebP that no file can hold is refused before the first tile, the same size as PNG is not', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sms-screenshot-'));
  t.after(() => fs.rmSync(root, {recursive:true, force:true}));
  const start = (format: 'png' | 'webp' | 'jpeg', width: number) => createTileSession({mapName:'map', width, height:10, format, cacheRoot:root});
  assert.throws(() => start('webp', 16384), /16383 px per side/);
  assert.throws(() => start('png', 65001), /65000 px per side/);
  for (const id of [start('webp', 16383), start('png', 16384), start('jpeg', 16384)]) cancelTileSession(id);
});

test('over HTTP: a second picture gets the next free name, and one request tells what a folder holds', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sms-screenshot-'));
  const app = express();
  app.use(express.json());
  const screens = path.join(root, 'screens');
  app.use('/api/screenshots', createScreenshotRouter({screensDir:screens, cacheDir:root, downloadLink: file => 'link:' + path.basename(file)}));
  const server = app.listen(0, '127.0.0.1');
  t.after(() => { server.closeAllConnections(); server.close(); fs.rmSync(root, {recursive:true, force:true}); });
  await new Promise(done => server.once('listening', done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/screenshots`;
  const json = (url: string, body: unknown) => fetch(base + url, {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)}).then(r => r.json());
  const save = (body: string, query: string) => fetch(`${base}/save-direct?fileName=map_100pct.png&${query}`, {method:'POST', headers:{'Content-Type':'image/png'}, body}).then(r => r.json());

  const empty = await json('/check', {files:[{fileName:'map_100pct.png'}]});
  assert.deepEqual([empty.folder, empty.existing, empty.freeBytes > 0], [screens, [], true], 'the folder need not be there yet');
  const first = await save('one', 'ifExists=number'), second = await save('two', 'ifExists=number');
  assert.deepEqual([first.fileName, second.fileName, second.downloadUrl], ['map_100pct.png', 'map_100pct-2.png', 'link:map_100pct-2.png']);
  assert.equal(second.outputPath, path.join(screens, 'map_100pct-2.png'));

  const tile = await sharp({create:{width:2,height:1,channels:4,background:'blue'}}).png().toBuffer();
  const {sessionId} = await json('/tile-session/start', {mapName:'map', width:2, height:1, format:'png'});
  await fetch(`${base}/tile-session/${sessionId}/tile?left=0&top=0`, {method:'POST', headers:{'Content-Type':'image/png'}, body:new Uint8Array(tile)});
  assert.equal((await json(`/tile-session/${sessionId}/finalize`, {fileName:'map_100pct.png', ifExists:'number'})).fileName, 'map_100pct-3.png');

  assert.equal((await save('three', 'ifExists=skip')).skipped, true);
  assert.equal(fs.readFileSync(path.join(screens, 'map_100pct.png'), 'utf8'), 'one');
  await save('four', 'ifExists=replace&subfolder=CTF');
  await save('five', 'ifExists=replace&subfolder=CTF');
  assert.equal(fs.readFileSync(path.join(screens, 'CTF', 'map_100pct.png'), 'utf8'), 'five');
  assert.deepEqual(fs.readdirSync(screens).sort(), ['CTF', 'map_100pct-2.png', 'map_100pct-3.png', 'map_100pct.png']);
  const files = [{fileName:'other.png'}, {fileName:'map_100pct.png'}, {fileName:'map_100pct.png', subfolder:'CTF'}, {fileName:'map_100pct-2.png', subfolder:'CTF'}];
  assert.deepEqual((await json('/check', {files})).existing, [1, 2]);
});

test('the see-through places of the tiles stay see-through in a large picture, and a JPG gets none', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sms-screenshot-'));
  t.after(() => fs.rmSync(root, {recursive:true, force:true}));
  const pixels = async (format: 'png' | 'webp' | 'jpeg') => {
    const id = createTileSession({mapName:'map', width:4, height:2, format, quality:100, cacheRoot:root});
    addSessionTile(id, 0, 0, await sharp({create:{width:2,height:2,channels:4,background:{r:0,g:0,b:0,alpha:0}}}).png().toBuffer());
    addSessionTile(id, 2, 0, await sharp({create:{width:2,height:2,channels:4,background:'white'}}).png().toBuffer());
    const {outputPath} = await finalizeTileSession(id, root, 'map', undefined, 'number');
    const {data, info} = await sharp(fs.readFileSync(outputPath)).raw().toBuffer({resolveWithObject:true});
    return {channels:info.channels, alpha:[data[3], data[2 * info.channels + 3]]};
  };
  assert.deepEqual(await pixels('png'), {channels:4, alpha:[0, 255]});
  assert.deepEqual(await pixels('webp'), {channels:4, alpha:[0, 255]});
  assert.equal((await pixels('jpeg')).channels, 3);
});

test('over HTTP: a film is saved like a picture, any other kind of file is refused', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sms-screenshot-'));
  const app = express();
  app.use('/api/screenshots', createScreenshotRouter({screensDir:root, cacheDir:root, downloadLink: file => 'link:' + path.basename(file)}));
  const server = app.listen(0, '127.0.0.1');
  t.after(() => { server.closeAllConnections(); server.close(); fs.rmSync(root, {recursive:true, force:true}); });
  await new Promise(done => server.once('listening', done));
  const save = (name: string) => fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/screenshots/save-direct?fileName=${name}&ifExists=number`,
    {method:'POST', headers:{'Content-Type':'video/webm'}, body:'film'}).then(async r => [r.status, (await r.json()).fileName]);
  assert.deepEqual([await save('map_5s.webm'), await save('map_5s.webm'), await save('map.exe')], [[200, 'map_5s.webm'], [200, 'map_5s-2.webm'], [400, undefined]]);
  assert.equal(fs.readFileSync(path.join(root, 'map_5s.webm'), 'utf8'), 'film');
});
