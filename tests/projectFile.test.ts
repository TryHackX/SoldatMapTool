import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { decodeDraftMap, decodeProjectFile, downloadProjectFile, encodeProjectFile, readProjectFile, type WrittenProject } from '../src/client/editor/projectFile';
import { mapAssetOriginId, mapAssetSource, setMapAssetSource } from '../src/client/renderer/mapAssetSource';
import { createEmptyMap } from '../src/shared/emptyMap';
import { fixtureMap } from './fixtures/maps';
import { EditorDocument } from '../src/client/editor/EditorDocument';
import { soldatCrc32, serializePms } from '../src/shared/pmsParser';
import { createTunnelMap, DEFAULT_TUNNEL, generateClimbTunnel } from '../src/shared/climbTunnel';
import { createTunnelProject } from '../src/shared/tunnelProject';
import { type TunnelSketch } from '../src/shared/tunnelSketch';
import { SoldatMapEditorService } from '../src/server/editorService';
import { SoldatMapScanner } from '../src/server/soldatScanner';
import { GeneratedOutputRegistry } from '../src/server/safeFileWriter';

const sketch: TunnelSketch = {
  method: 'draw',
  path: [{ x: -117, y: 30 }, { x: 0, y: -44 }, { x: 83, y: 32 }],
  settings: {
    ...DEFAULT_TUNNEL,
    seed: 741,
    profile: {
      measuredMaps: 1, pairs: 1, bounceMaps: 1,
      jumps: [{ gap: 83.25, rise: 7 }], rebounds: [1.25],
      bounceJumps: [{ gap: 106, rise: 15.75, rebound: 1.25 }],
    },
  },
};
const clearance = {
  trace:[{x:-80,y:0},{x:-10.375,y:-26.625},{x:76,y:0}],
  width:11,height:18,steps:2,
};

// Independently construct the published v1 envelope to test compatibility and error paths.
function envelope(manifest: unknown, pms: Uint8Array, version = 1) {
  const json = new TextEncoder().encode(JSON.stringify(manifest));
  const buffer = new Uint8Array(20 + json.length + pms.length);
  buffer.set([83,77,83,80]);
  const view = new DataView(buffer.buffer);
  view.setUint32(4, version, true);
  view.setUint32(8, json.length, true);
  view.setUint32(12, pms.length, true);
  buffer.set(json, 20);
  buffer.set(pms, 20 + json.length);
  view.setUint32(16, soldatCrc32(buffer.subarray(20)), true);
  return buffer;
}

test('a portable project restores the editable sketch, local measurements and the complete PMS', async () => {
  const map = fixtureMap('ctf', { title: 'Próba w Łodzi', texture: 'test.bmp' });
  map.editorSketch = structuredClone(sketch);
  map.rawTail = new Uint8Array([31, 7, 109]);
  const pmsBefore = serializePms(map);
  const encoded = encodeProjectFile('ctf_Łódź', map);
  const doc = await readProjectFile(new File([encoded], 'renamed.smaproj'));
  assert.equal(decodeProjectFile(encodeProjectFile('ctf_ai', map, 'request-1-0')).drawing, 'request-1-0', 'the drawing it was made from');
  assert.equal(doc.drawing, undefined);
  assert.equal(doc.baseName, 'ctf_Łódź');
  assert.deepEqual(doc.map.editorSketch, sketch);
  assert.equal(doc.map.editorTunnels, undefined);
  assert.deepEqual(serializePms(doc.map), pmsBefore);
  assert.deepEqual(encodeProjectFile(doc.baseName, doc.map), encoded);
});

test('the native save picker completes the project write, honours cancel and aborts an interrupted write', async t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis,'window');
  t.after(() => {
    if (previous) Object.defineProperty(globalThis,'window',previous);
    else Reflect.deleteProperty(globalThis,'window');
  });
  const map = createEmptyMap();
  let cancelled = false, failWrite = false, closed = 0, aborted = 0;
  const files: Blob[] = [];
  const picker = async (options: { suggestedName: string }) => {
    assert.equal(options.suggestedName,'time_trial.smaproj');
    if (cancelled) throw new DOMException('cancelled','AbortError');
    return { name: 'time_trial.smaproj', getFile: async () => ({ lastModified: 1 }), createWritable: async () => ({
      async write(file: Blob) { if (failWrite) throw new Error('write interrupted'); files.push(file); },
      async close() { closed++; }, async abort() { aborted++; },
    }) };
  };
  Object.defineProperty(globalThis,'window',{configurable:true,value:{showSaveFilePicker:picker}});
  const written = await downloadProjectFile('time_trial',{...map,editorSketch:sketch});
  assert.ok(written && typeof written === 'object' && written.baseName === 'time_trial');
  assert.equal(closed,1);
  assert.deepEqual(decodeProjectFile(new Uint8Array(await files[0].arrayBuffer())).map.editorSketch,sketch);
  cancelled = true;
  assert.equal(await downloadProjectFile('time_trial',map),false);
  cancelled = false;
  failWrite = true;
  await assert.rejects(downloadProjectFile('time_trial',map), /write interrupted/);
  assert.equal(closed,1);
  assert.equal(aborted,1);
});

test('a second save goes to the same file under the name chosen for it, until somebody else touches the file', async t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis,'window');
  t.after(() => {
    if (previous) Object.defineProperty(globalThis,'window',previous);
    else Reflect.deleteProperty(globalThis,'window');
  });
  const map = createEmptyMap();
  let asked = 0, clock = 1, gone = false;
  const files: string[] = [];
  const handle = {
    name: 'my climb.smaproj', getFile: async () => ({ lastModified: clock }),
    createWritable: async () => {
      if (gone) throw new DOMException('gone', 'NotFoundError');
      return { write: async (file: Blob) => { files.push(decodeProjectFile(new Uint8Array(await file.arrayBuffer())).baseName); clock++; }, close: async () => {}, abort: async () => {} };
    },
  };
  Object.defineProperty(globalThis,'window',{configurable:true,value:{showSaveFilePicker:async () => { asked++; gone = false; return handle; }}});
  const save = async (name: string, last?: WrittenProject) => {
    const result = await downloadProjectFile(name, map, last);
    assert.ok(result && result !== 'download-started');
    return result;
  };
  const first = await save('ctf_trial');
  assert.deepEqual([first.baseName, asked, files], ['my climb', 1, ['my climb']]);
  const second = await save(first.baseName, first);
  assert.deepEqual([asked, files.length], [1, 2]);
  clock++; // another tab wrote the file
  const third = await save(second.baseName, second);
  assert.equal(asked, 2);
  gone = true; // moved or deleted
  await save(third.baseName, third);
  assert.equal(asked, 3);
});

test('download-only browsers report a transfer without confirming a disk write', async t => {
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  t.after(() => {
    for (const [name, previous] of [['document', previousDocument], ['window', previousWindow]] as const) {
      if (previous) Object.defineProperty(globalThis,name,previous);
      else Reflect.deleteProperty(globalThis,name);
    }
  });
  let clicked = false, removed = false, attached = false;
  const anchor = { href:'', download:'', click() { clicked = true; }, remove() { removed = true; } };
  Object.defineProperty(globalThis,'window',{
    configurable:true, value:{setTimeout(callback:()=>void) { callback(); }},
  });
  Object.defineProperty(globalThis,'document',{
    configurable:true, value:{createElement:()=>anchor, body:{append() { attached = true; }}},
  });
  assert.equal(await downloadProjectFile('demo',createEmptyMap()),'download-started');
  assert.ok(clicked && removed && attached);
  assert.equal(anchor.download,'demo.smaproj');
});

test('a project that still holds a time plan and the settings of a timed route opens with its tunnel', () => {
  const draft = generateClimbTunnel(DEFAULT_TUNNEL);
  const map = createTunnelMap(draft, DEFAULT_TUNNEL, { title: 'Timed', texture: 'default.bmp' });
  const tunnel = createTunnelProject(draft, DEFAULT_TUNNEL);
  const old = { ...tunnel, pace: { targetSeconds: 60, profile: 'progressive', seed: 1 }, settings: { ...tunnel.settings, automaticLength: 1300, terrainProgression: 'steady' } };
  const opened = decodeProjectFile(encodeProjectFile('ctf_timed',{...map,editorTunnels:[old]}));
  assert.deepEqual(opened.map.editorTunnels![0].faces, tunnel.faces);
});

test('a recovered draft is unsaved although nothing differs, and tunnel settings do not change that', () => {
  const map = createEmptyMap();
  const idle = { ...sketch, method: 'draw' as const, path: [] };
  for (const startDirty of [false, true]) {
    const doc = new EditorDocument({ map, startDirty });
    assert.equal(doc.isDirty(), startDirty);
    doc.commit({ label: 'tunnel_settings', nextMap: { ...map, editorSketch: idle } });
    assert.equal(doc.isDirty(), startDirty);
    assert.equal(doc.isGeometryDirty(), false);
    doc.commit({ label: 'rename', nextMap: { ...doc.getSnapshot().map, mapName: 'Changed' } });
    assert.equal(doc.isDirty(), true);
    doc.markSaved(doc.getSnapshot().map, 'ctf_saved', 'ctf_saved');
    assert.equal(doc.isDirty(), false);
    assert.equal(doc.undo().map.mapName, map.mapName);
    assert.equal(doc.isDirty(), true);
  }
});

test('projects without a tunnel remain regular editable maps', () => {
  const pms = serializePms(fixtureMap('arena'));
  const bytes = envelope({baseName:'dm_arena'}, pms);
  const padded = new Uint8Array(bytes.length + 8);
  padded.set(bytes, 3);
  const doc = decodeProjectFile(padded.subarray(3, 3 + bytes.length));
  assert.equal(doc.map.editorSketch, undefined);
  assert.equal(doc.map.editorTunnels, undefined);
  assert.deepEqual(serializePms(doc.map), pms);
});

test('fields of removed tools in an old project or draft are left out and do not stop it from opening',()=>{
  const map=createEmptyMap();
  const bytes=serializePms(map);
  for(const old of [{clearance,layout:{version:1,mode:'ctf',cols:64,rows:40,start:.5,seed:1,planes:'AAAA'}},{clearance:null,layout:7}]){
    const opened=decodeProjectFile(envelope({baseName:'kz_test',sketch,...old},bytes)).map;
    for(const read of [opened,decodeDraftMap(bytes,{sketch,...old})]){
      assert.deepEqual(read.editorSketch,sketch);
      assert.deepEqual(serializePms(read),bytes);
    }
    assert.deepEqual(encodeProjectFile('kz_test',opened),envelope({baseName:'kz_test',tunnels:[],sketch},bytes));
  }
});

test('reopened projects find current package graphics and retain their origin when moved offline', async t => {
  const map=fixtureMap('arena'),id='archive:subfolder/map';
  setMapAssetSource(map,id,'old-scope');
  const bytes=encodeProjectFile('demo',map);
  const file=new File([bytes],'demo.smaproj');
  let available=true;
  t.mock.method(globalThis,'fetch',async(url:string,init:RequestInit)=>{
    assert.equal(url,'/api/maps/'+encodeURIComponent(id)+'/raw');
    assert.equal(init.method,'HEAD');
    return available ? new Response(null,{headers:{'X-Soldat-Asset-Scope':'new-scope'}}) : new Response(null,{status:404});
  });
  const opened=await readProjectFile(file);
  assert.deepEqual(mapAssetSource(opened.map),{mapId:id,key:'new-scope'});
  available=false;
  const moved=await readProjectFile(file);
  assert.equal(mapAssetSource(moved.map),undefined);
  const roundTrip=decodeProjectFile(encodeProjectFile('demo',moved.map));
  assert.equal(mapAssetOriginId(roundTrip.map),id);
  assert.deepEqual(serializePms(moved.map),serializePms(map));
});

test('a project stays primary after exporting a plain PMS even with no sketch or tunnel', () => {
  const base = createEmptyMap();
  const doc = new EditorDocument({ map: base, initialBaseName: 'ctf_project', projectFile: true });
  const edited = { ...base, mapName: 'Changed' };
  const before = doc.commit({ label: 'rename', nextMap: edited });
  assert.equal(doc.markSaved({ ...edited }, 'different_export', 'game-id', edited, 'pms'), before);
  assert.equal(doc.getSnapshot().projectFile, true);
  assert.equal(doc.getSnapshot().currentBaseName, 'ctf_project');
  assert.ok(doc.isDirty());

  const ordinary = new EditorDocument({ map: base });
  ordinary.commit({ label: 'rename', nextMap: edited });
  ordinary.markSaved(edited, 'game_file', 'game-id', edited);
  assert.equal(ordinary.getSnapshot().currentBaseName, 'game_file');
  assert.equal(ordinary.getSnapshot().projectFile, false);
  assert.equal(ordinary.isDirty(), false);
  ordinary.markSaved(edited, 'portable_copy', null, edited, 'project');
  assert.equal(ordinary.getSnapshot().projectFile, true);
  assert.equal(ordinary.getSnapshot().currentBaseName, 'portable_copy');
});

test('saving a normalized revision preserves the clean state through Undo, Redo and concurrent edits', () => {
  const initial = createEmptyMap();
  for (const finishWhileAtSavedRevision of [false, true]) {
    const doc = new EditorDocument({ map: initial });
    const intermediate = { ...initial, editorSketch: sketch };
    const latest = { ...intermediate, mapName: 'Newest revision' };
    const prepared = { ...intermediate };
    doc.commit({ label: 'edit_tunnel_sketch', nextMap: intermediate });
    doc.commit({ label: 'rename', nextMap: latest });
    if (finishWhileAtSavedRevision) doc.undo();
    doc.markSaved(prepared, 'ctf_saved', null, intermediate, 'project');
    if (finishWhileAtSavedRevision) {
      assert.equal(doc.isDirty(), false);
      doc.redo();
    }
    assert.equal(doc.getSnapshot().map, latest);
    assert.equal(doc.isDirty(), true);
    assert.equal(doc.undo().map, prepared);
    assert.equal(doc.isDirty(), false);
    assert.equal(doc.undo().map, initial);
    assert.equal(doc.isDirty(), true);
    assert.equal(doc.redo().map, prepared);
    assert.equal(doc.isDirty(), false);
  }
});

test('the loader rejects unsupported, incomplete and inconsistent files before opening a document', async () => {
  const map = createEmptyMap();
  const pms = serializePms(map);
  const bytes = encodeProjectFile('kz_test', map);
  const wrongChecksum = bytes.slice();
  wrongChecksum[wrongChecksum.length-1] ^= 1;
  assert.throws(() => decodeProjectFile(pms), /choose.*project/i);
  assert.throws(() => decodeProjectFile(envelope({baseName:'kz_test'},pms,89)), /version/i);
  assert.throws(() => decodeProjectFile(bytes.subarray(0,bytes.length-1)), /incomplete|damaged/i);
  assert.throws(() => decodeProjectFile(wrongChecksum), /incomplete|damaged/i);
  assert.throws(() => decodeProjectFile(envelope({baseName:'kz_test'},pms.subarray(0,50))), /map.*damaged/i);
  assert.throws(() => decodeProjectFile(envelope({baseName:'../../folder'},pms)), /file name/i);
  assert.throws(() => decodeProjectFile(envelope({baseName:'ok', sketch:{...sketch,path:[{x:'100',y:2}]}}, pms)), /tunnel stored/i);
  assert.throws(() => decodeProjectFile(envelope({baseName:'ok', tunnels:[{version:44}]}, pms)), /tunnel stored/i);
  // Size is checked before reading the file contents, including when the OS supplied a misleading extension.
  await assert.rejects(readProjectFile({size:64*1024*1024+1} as File), /too large/i);
});

test('recovery retains editable data, can still read earlier PMS-only drafts, and preserves the previous save on an invalid update', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sms-project-recovery-'));
  t.after(() => {
    assert.equal(path.dirname(path.resolve(dir)),path.resolve(os.tmpdir()));
    assert.match(path.basename(dir),/^sms-project-recovery-[a-zA-Z0-9]+$/);
    fs.rmSync(dir,{recursive:true,force:true,maxRetries:3,retryDelay:40});
  });
  const service = () => new SoldatMapEditorService(
    Object.create(SoldatMapScanner.prototype), path.join(dir,'exports'), dir,
    path.join(dir,'backups'), new GeneratedOutputRegistry(path.join(dir,'registry.json'))
  );
  const draft = {baseName: 'ctf_tunel', pmsBase64: Buffer.from(serializePms(createEmptyMap())).toString('base64')};
  const old = service().saveDraft('original', draft);
  const current = service().saveDraft('sketch', {...draft, tunnels:[], sketch, assetMapId:'extra:demo'});
  assert.ok(!('sketch' in old) && !('sketch' in current));
  assert.equal(service().getDraft('original').sketch, undefined);
  assert.equal(service().getDraft('original').projectFile, undefined);
  assert.equal(service().getDraft('sketch').assetMapId,'extra:demo');
  service().saveDraft('blank-project', { ...draft, projectFile: true });
  assert.equal(service().getDraft('blank-project').projectFile, true);
  assert.deepEqual(service().getDraft('sketch').sketch, sketch);
  assert.throws(() => service().saveDraft('sketch', {...draft, sketch:{...sketch,settings:{seed:1}}}));
  assert.deepEqual(service().getDraft('sketch').sketch, sketch);
  // A draft of an earlier version still opens; a damaged one is refused, independently of the check at saving
  const file = path.join(dir,'editor-drafts','sketch.json'), stored = JSON.parse(fs.readFileSync(file,'utf8'));
  fs.writeFileSync(file, JSON.stringify({...stored, clearance, layout: {version: 1}}));
  const payload = service().getDraft('sketch');
  assert.deepEqual(decodeDraftMap(Buffer.from(payload.pmsBase64,'base64'),payload).editorSketch,sketch);
  assert.ok(!('clearance' in payload) && !('layout' in payload));
  fs.writeFileSync(file, JSON.stringify({...stored, sketch: {...sketch, path: [{x: '1', y: 2}]}}));
  assert.throws(()=>service().getDraft('sketch'));
});
