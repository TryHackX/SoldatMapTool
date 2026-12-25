import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { crc32 } from 'node:zlib';
import { tmpdir } from 'node:os';
import AdmZip from 'adm-zip';
import { classifyArchivePath, scanArchiveInputs, ScanLimit, type ArchiveInputIssue } from '../src/server/archiveInputs';
import { scanInstalledMaps } from '../src/server/archiveInstalledMaps';
import { withZipMembers } from '../src/server/archiveZipReader';
import { PYTHON } from '../src/server/platform';
import { RAR_VOLUMES, SEVEN_ZIP } from './fixtures/archives';

function zip(entries:Record<string,string|Buffer>) {
  const z=new AdmZip();
  for(const [name,value] of Object.entries(entries))z.addFile(name,Buffer.from(value));
  return z.toBuffer();
}
async function temporary(t:{after(fn:()=>Promise<void>):void}) {
  const dir=await fs.mkdtemp(path.join(tmpdir(),'soldat-input-test-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));return dir;
}
test('intake retains case collisions, original package scope and independent bytes across nested ZIPs',async t=>{
  const dir=await temporary(t), issues:ArchiveInputIssue[]=[];
  const a=zip({'Maps/One.PMS':'map-a','Scenery-Gfx/TREE.bmp':'tree-a','scenery-gfx/tree.bmp':'tree-b','Textures/Edges/snow.png':'edge'});
  await fs.writeFile(path.join(dir,'bundle.zip'),zip({'p/a.zip':a,'p/a.png':'overview','p/b.zip':zip({'mApS/One.pms':'map-b'})}));
  await fs.writeFile(path.join(dir,'loose.pms'),'loose');
  const found: Array<[string,string,string,string]>=[]; const summary=await scanArchiveInputs(dir,{
    onEntry:async e=>{found.push([e.path,e.kind,e.scope,(await e.read()).toString()]);},onIssue:i=>issues.push(i)});
  assert.equal(summary.archives,3);assert.equal(summary.entries,7);assert.deepEqual(issues,[]);
  assert.ok(found.some(([p,k,scope,b])=>p==='bundle.zip!/p/a.zip!/Scenery-Gfx/TREE.bmp'&&k==='scenery'&&scope==='bundle.zip!/p/a.zip'&&b==='tree-a'));
  assert.ok(found.some(([p,k,,b])=>p.endsWith('/tree.bmp')&&k==='scenery'&&b==='tree-b'));
  assert.ok(found.some(([,k,,b])=>k==='overview'&&b==='overview'));
  assert.ok(found.some(([,k,,b])=>k==='edge'&&b==='edge'));
  assert.equal(classifyArchivePath('Maps/assets/variants/myMap.png')?.kind,'overview');
});
test('intake reports corrupt and unsafe members, missing RAR parts, and continues independent archives',async t=>{
  const dir=await temporary(t);
  const source=zip({'valid/evil.pms':'bad','good.pms':'good'});
  for(let i=source.indexOf('valid/evil.pms');i!==-1;i=source.indexOf('valid/evil.pms',i+1))source.write('../xx/evil.pms',i,'ascii');
  await fs.writeFile(path.join(dir,'safe.zip'),source);
  await fs.writeFile(path.join(dir,'bad.zip'),'not a zip');
  await fs.writeFile(path.join(dir,'set.part02.rar'),'missing first volume');
  const issues:ArchiveInputIssue[]=[], names:string[]=[];
  await scanArchiveInputs(dir,{onEntry:async e=>{names.push((await e.read()).toString());},onIssue:i=>issues.push(i)});
  assert.deepEqual(names,['good']);assert.equal(issues.length,3);
  assert.ok(issues.some(i=>i.reason.includes('A file of the archive has an unsafe path')));
  assert.ok(issues.some(i=>i.reason.includes('A part of the archive is missing')));
});
test('original and case-colliding ZIP entries are located by central record including exact repeated names',async t=>{
  const dir=await temporary(t);
  const source=zip({'fileA.pms':'one','fileB.pms':'two'});
  for(let i=source.indexOf('fileB.pms');i!==-1;i=source.indexOf('fileB.pms',i+1))source.write('fileA.pms',i,'ascii');
  await fs.writeFile(path.join(dir,'dup.zip'),source);const items:{name:string;path:string;value:string}[]=[];
  await scanArchiveInputs(dir,{onEntry:async e=>{items.push({name:e.name,path:e.path,value:(await e.read()).toString()});}});
  assert.deepEqual(items.map(e=>e.name),['fileA.pms','fileA.pms']);assert.equal(new Set(items.map(e=>e.path)).size,2);
  assert.deepEqual(items.map(e=>e.value),['one','two']);
});
test('corrupt ZIP CRC is attributed to a member and consumer failures abort the scan',async t=>{
  const dir=await temporary(t), source=zip({'good.pms':'map'});
  const central=source.indexOf(Buffer.from([0x50,0x4b,1,2])); source.writeUInt32LE(0,central+16);
  await fs.writeFile(path.join(dir,'broken.zip'),source);
  const issues:ArchiveInputIssue[]=[];await scanArchiveInputs(dir,{onEntry:async e=>{await e.read();},onIssue:i=>issues.push(i)});
  assert.ok(issues.some(i=>i.path==='broken.zip!/good.pms'&&i.reason.includes('the content of a file is not right')));
  await assert.rejects(scanArchiveInputs(dir,{onEntry:()=>{throw Error('full output disk');}}),/full output disk/);
});
test('ZIP reader rejects reused local offsets',async()=>{
  const source=zip({'a.pms':'one','b.pms':'two'}),sig=Buffer.from([0x50,0x4b,1,2]);
  const first=source.indexOf(sig),second=source.indexOf(sig,first+1);source.writeUInt32LE(source.readUInt32LE(first+42),second+42);
  await assert.rejects(withZipMembers(source,async()=>{}),/two of its files overlap/);
});
test('ZIP edition dates prefer the precise UTC NTFS modification time over the DOS clock',async()=>{
  const z=new AdmZip();
  z.addFile('Race.PMS',Buffer.from('terrain'));
  const e=z.getEntry('Race.PMS')!;
  e.header.time=new Date(2020,7,1,19,32,40);
  const time=Date.UTC(2020,7,1,17,32,40)+877;
  const field=Buffer.alloc(36);
  field.writeUInt16LE(0x000a);field.writeUInt16LE(32,2);
  field.writeUInt16LE(1,8);field.writeUInt16LE(24,10);
  field.writeBigUInt64LE(BigInt(time)*10000n+116444736000000000n,12);
  e.extra=field;
  await withZipMembers(z.toBuffer(),async members=>assert.equal(members[0].mtimeMs,time));
});

test('a game map saved during the scan is read a second time; only one that never holds still is left out',async t=>{
  const dir=await temporary(t),maps=path.join(dir,'maps'),issues:ArchiveInputIssue[]=[],read:Record<string,string>={};
  await fs.mkdir(maps);
  for(const name of ['busy.pms','good.pms','saved.pms'])await fs.writeFile(path.join(maps,name),name);
  let changes=0,saved=false;
  const accept=async(e:{name:string;read():Promise<Buffer>})=>{
    if(e.name==='busy.pms' || e.name==='saved.pms' && !saved){
      saved||=e.name==='saved.pms';
      await fs.writeFile(path.join(maps,e.name),e.name+'!'.repeat(++changes));
    }
    read[e.name]=(await e.read()).toString();
  };
  await scanInstalledMaps(dir,accept,i=>issues.push(i));
  assert.deepEqual(read,{'good.pms':'good.pms','saved.pms':'saved.pms!!!'});
  assert.deepEqual(issues,[{path:'@installed/maps/busy.pms',reason:'The file changed while it was read'}]);
  // An error of the work with a file is no error of the file.
  await assert.rejects(scanInstalledMaps(dir,async()=>{throw Error('The disk is full');},i=>issues.push(i)),/The disk is full/);
  assert.equal(issues.length,1);
});

/** Why RAR or 7z archives cannot be read on this computer, or false */
function missingReader(program:'libarchive'|'UnRAR'):string|false {
  const probe=program==='libarchive'
    ? 'import ctypes.util, os, sys; sys.exit(0 if os.name == "nt" or ctypes.util.find_library("archive") else 1)'
    : 'import os, shutil, sys; sys.exit(0 if shutil.which("unrar") or os.path.isfile(os.path.join(os.environ.get("ProgramFiles", ""), "WinRAR", "UnRAR.exe")) else 1)';
  const {status}=spawnSync(PYTHON,['-I','-c',probe],{windowsHide:true});
  return status===0?false:`needs Python 3 and ${program}`;
}
async function read(dir:string) {
  const issues:ArchiveInputIssue[]=[], found:Record<string,[string,string,number,Buffer]>={};
  await scanArchiveInputs(dir,{onEntry:async e=>{found[e.path]=[e.kind,new Date(e.mtimeMs).toISOString(),e.size,await e.read()];},onIssue:i=>issues.push(i)});
  return {issues,found};
}
const packed='2023-11-14T22:13:20.000Z';
/** The archive with one letter of a stored file changed */
function damaged(archive:Buffer,text:string) {
  const copy=Buffer.from(archive),at=copy.indexOf(text);assert.ok(at>0);copy[at]^=1;return copy;
}
test('a 7z archive gives names, dates and bytes, and a damaged file in it is reported',{skip:missingReader('libarchive')},async t=>{
  const dir=await temporary(t);
  await fs.writeFile(path.join(dir,'pack.7z'),SEVEN_ZIP);
  assert.deepEqual(await read(dir),{issues:[],found:{
    'pack.7z!/maps/one.pms':['map',packed,9,Buffer.from('first map')],
    'pack.7z!/maps/two.pms':['map',packed,10,Buffer.from('second map')],
    'pack.7z!/scenery-gfx/żółw.png':['scenery',packed,10,Buffer.from('a tortoise')]}});
  await fs.writeFile(path.join(dir,'pack.7z'),damaged(SEVEN_ZIP,'second map'));
  const {issues,found}=await read(dir);
  assert.ok(issues.length>0);assert.ok(!('pack.7z!/maps/two.pms' in found));
});
test('a RAR in two volumes gives a file that goes over both, and a damaged file in it is reported',{skip:missingReader('UnRAR')},async t=>{
  const dir=await temporary(t);
  const write=(volumes:Buffer[])=>Promise.all(volumes.map((bytes,i)=>fs.writeFile(path.join(dir,`set.part${i+1}.rar`),bytes)));
  await write(RAR_VOLUMES);
  const {issues,found}=await read(dir);
  assert.deepEqual(issues,[]);
  assert.deepEqual(Object.entries(found).map(([name,[kind,date,size]])=>[name,kind,date,size]),[
    ['set.part1.rar!/maps/one.pms','map',packed,900],['set.part1.rar!/maps/two.pms','map',packed,10],
    ['set.part1.rar!/scenery-gfx/żółw.png','scenery',packed,10]]);
  assert.equal(crc32(found['set.part1.rar!/maps/one.pms'][3]),0x587d0ea0);
  assert.equal(found['set.part1.rar!/maps/two.pms'][3].toString(),'second map');
  await write([RAR_VOLUMES[0],damaged(RAR_VOLUMES[1],'second map')]);
  const broken=await read(dir);
  assert.ok(broken.issues.length>0);assert.ok(!('set.part1.rar!/maps/two.pms' in broken.found));
  assert.ok('set.part1.rar!/maps/one.pms' in broken.found);
});

test('a scan for a pack ends when it holds more files or bytes than a pack may have',async t=>{
  const dir=await temporary(t);
  await fs.writeFile(path.join(dir,'a.zip'),zip({'one.pms':'1'.repeat(600),'two.pms':'2'.repeat(600),'three.pms':'3'}));
  const read=(limits:object)=>scanArchiveInputs(dir,{onEntry:async e=>{await e.read();},...limits});
  assert.equal((await read({maxFiles:10,maxBytes:5000})).entries,3);
  await assert.rejects(read({maxBytes:1000}),ScanLimit);
  await assert.rejects(read({maxFiles:2}),ScanLimit);
});
