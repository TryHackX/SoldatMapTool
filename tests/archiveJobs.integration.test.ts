import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import express from 'express';
import sharp from 'sharp';
import { auditKey } from '../src/server/climbCollections';
import { leftOutRequest } from '../src/server/leftOutMaps';
import { createArchiveJobs } from '../src/server/archiveJobs';
import type { ArchiveCleanPlan } from '../src/server/archiveCleaner';
import { fixtureMap } from './fixtures/maps';
import { parsePmsFull, serializePms, soldatCrc32 } from '../src/shared/pmsParser';
import { hasRandomEnding } from '../src/shared/mapNames';
import type { ArchiveCleanerJob } from '../src/shared/archiveCleanerTypes';

/** The job routes on a folder of their own, asked over HTTP */
async function service(t:TestContext,exclude?:(copies:[string,string][])=>void,leftOut?:Parameters<typeof createArchiveJobs>[4],remember?:(names:Record<string,string>)=>void) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'sms-archive-job-'));
  const source=path.join(root,'source'),cache=path.join(root,'never-created','cache');
  const exportsDir=path.join(root,'never-created','exports','clean-archives'),linked=new Map<string,string>();
  const app=express();
  app.use(express.json());
  app.use('/api/clean',createArchiveJobs(cache,exportsDir,()=>'',async(dirname,job)=>{
    assert.equal(job.status,'complete');
    const sourceId=linked.get(dirname)??('source-'+linked.size);
    linked.set(dirname,sourceId);return sourceId;
  },leftOut,exclude,remember));
  const server=app.listen(0,'127.0.0.1');
  t.after(async()=>{
    await new Promise<void>(done=>{server.close(()=>done());server.closeAllConnections();});
    await fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  });
  await once(server,'listening');
  const url='http://127.0.0.1:'+(server.address() as AddressInfo).port+'/api/clean/jobs';
  const post=(address:string,body:object={})=>fetch(address,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  async function waitFor(endpoint:string,reached:(state:ArchiveCleanerJob)=>boolean){
    const until=Date.now()+60000;
    do{
      const state=await (await fetch(endpoint)).json() as ArchiveCleanerJob;
      assert.ok(!state.error,'Worker failed: '+state.error);
      if(reached(state))return state;
      await delay(20);
    }while(Date.now()<until);
    assert.fail('The job never got there');
  }
  /** Analyses the source and, when asked, writes the clean copy */
  async function run(options:object,exported=false){
    const res=await post(url,{source,includeArchives:false,...options});
    assert.equal(res.status,202);
    const endpoint=url+'/'+(await res.json() as ArchiveCleanerJob).id;
    let state=await waitFor(endpoint,job=>job.status==='ready');
    if(exported){
      assert.equal((await post(endpoint+'/export')).status,202);
      state=await waitFor(endpoint,job=>job.status==='complete');
    }
    return {endpoint,state};
  }
  return {root,source,cache,exportsDir,linked,url,post,waitFor,run};
}
/** Waits for work that goes on after the answer */
async function eventually(check:()=>Promise<boolean>,what:string){
  for(let i=0;i<200;i++){if(await check())return;await delay(25);}
  assert.fail(what);
}
const there=(file:string)=>fs.access(file).then(()=>true,()=>false);
async function put(file:string,bytes:Uint8Array){await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,bytes);}
const picture=(red:number,width=4)=>sharp({create:{width,height:2,channels:4,background:{r:red,g:42,b:121,alpha:1}}}).png().toBuffer();
const mapWith=(texture:string)=>Buffer.from(serializePms({...fixtureMap('arena',{texture}),randomId:7}));

test('fresh archive service forks analysis and export, publishes scoped PMS resources, review CSV and library source', {timeout:60000}, async t=>{
  // The program can be started from any folder, also from one without node_modules.
  const here=process.cwd();
  process.chdir(os.tmpdir());
  t.after(()=>process.chdir(here));
  const {source,cache,exportsDir,linked,url,post:ask,waitFor}=await service(t);
  const assets=new Map<string,Buffer>();
  const map=fixtureMap('arena',{texture:'Shared.BMP'});
  const original=Buffer.from(serializePms(map));
  for(const [pkg,red] of [['first',15],['second',240]] as const){
    const maps=path.join(source,pkg,'maps'),textures=path.join(source,pkg,'textures');
    await fs.mkdir(maps,{recursive:true});await fs.mkdir(textures,{recursive:true});
    const bytes=await sharp({create:{width:4,height:2,channels:4,background:{r:red,g:42,b:121,alpha:1}}}).png().toBuffer();
    assets.set(pkg,bytes);
    await fs.writeFile(path.join(textures,'shared.png'),bytes);await fs.writeFile(path.join(maps,'Arena.PmS'),original);
  }
  await fs.writeFile(path.join(source,'first','maps','broken.PMS'),Buffer.from('Unreadable'));
  const latePackage = path.join(source,'00-late');
  await fs.mkdir(path.join(latePackage,'maps'),{recursive:true});
  await fs.writeFile(path.join(latePackage,'maps','Arena.PMS'),
    serializePms(fixtureMap('arena',{texture:'late.png'})));
  assert.equal(await (await fetch(url+'/current')).json(),null);
  await assert.rejects(fs.access(cache));await assert.rejects(fs.access(exportsDir));
  const post=await ask(url,{source,includeArchives:false});
  assert.equal(post.status,202);
  const first=await post.json() as ArchiveCleanerJob, endpoint=url+'/'+first.id;
  const ready=await waitFor(endpoint,job=>job.status==='ready');
  assert.equal(ready.summary?.readyMaps,2);assert.equal(ready.summary?.unresolvedMaps,2);
  assert.equal((await fetch(endpoint+'/library',{method:'POST'})).status,409);
  assert.equal((await (await fetch(endpoint+'/report')).json()).maps.length,4);
  assert.match(await (await fetch(endpoint+'/review.csv')).text(),/broken\.PMS/);
  await assert.rejects(fs.access(exportsDir)); // The exporter must make ALL missing parent directories.
  assert.equal((await fetch(endpoint+'/export',{method:'POST'})).status,202);
  const completed=await waitFor(endpoint,job=>job.status==='complete'), output=path.join(exportsDir,first.id);
  assert.equal(completed.outputPath,output);
  const report=await fetch(endpoint+'/report');
  assert.equal(report.status,200);assert.match(report.headers.get('content-disposition')??'',/archive-report.json/);
  const manifest=await report.json() as ArchiveCleanPlan;
  assert.equal(manifest.portableAssetNames,true);
  assert.equal('workDir' in manifest,false);
  for(const row of manifest.maps.filter(m=>m.status==='ready')){
    assert.match(row.output!,/\.pms$/);
    const saved=parsePmsFull(await fs.readFile(path.join(output,'maps',row.output!)));
    assert.match(saved.texture,/^s_.*\.png$/);assert.ok(saved.texture.length<=24);
    assert.deepEqual(await fs.readFile(path.join(output,'textures',saved.texture)),assets.get(row.source.split('/')[0]));
  }
  const csv=await fetch(endpoint+'/review.csv');
  assert.equal(csv.status,200);assert.match(csv.headers.get('content-disposition')??'',/archive-review.csv/);
  assert.match(await csv.text(),/broken\.PMS/);
  for(let i=0;i<2;i++){
    const add=await fetch(endpoint+'/library',{method:'POST'});
    assert.equal(add.status,200);
    assert.deepEqual(await add.json(),{sourceId:'source-0',path:path.join(output,'maps')});
  }
  assert.equal(linked.size,1);
  assert.deepEqual(await fs.readFile(path.join(source,'first','maps','Arena.PmS')),original);
  const brokenHistory=path.join(cache,randomUUID());
  await fs.mkdir(brokenHistory);
  await fs.writeFile(path.join(brokenHistory,'job.json'),'{');
  const again=await ask(url,{source,includeArchives:false});
  assert.equal(again.status,202);
  const secondEndpoint=url+'/'+(await again.json() as ArchiveCleanerJob).id;
  await waitFor(secondEndpoint,job=>job.status==='ready');
  const nextPlan=await (await fetch(secondEndpoint+'/report')).json() as ArchiveCleanPlan;
  for(const old of manifest.maps.filter(row=>row.status==='ready')){
    const next=nextPlan.maps.find(row=>row.source===old.source)!;
    assert.equal(next.output,old.output);
    assert.equal(next.outputSha256,old.outputSha256);
  }
});

test('a folder that is not there any more is named instead of the error of the system',async t=>{
  const {root,url,post}=await service(t),gone=path.join(root,'gone');
  const answer=await post(url,{source:gone});
  assert.equal(answer.status,400);
  assert.deepEqual(await answer.json(),{error:`Folder does not exist: ${gone}`});
});

test('a cancelled analysis answers at once, shows that it is stopping, ends without an error and leaves no files',{timeout:180000},async t=>{
  const {source,cache,url,post,waitFor}=await service(t);
  await put(path.join(source,'textures','ground.png'),await picture(1));
  const map=mapWith('ground.png');
  for(let i=0;i<700;i++){map.writeUInt32LE(i,map.length-4);await put(path.join(source,'maps','m'+i+'.pms'),Buffer.concat([map,Buffer.from([i&255,i>>8])]));}
  const job=await (await post(url,{source,includeArchives:false})).json() as ArchiveCleanerJob,endpoint=url+'/'+job.id;
  await waitFor(endpoint,state=>!!state.progress);
  const answer=await (await post(endpoint+'/cancel')).json() as ArchiveCleanerJob;
  assert.equal(answer.status,'scanning');
  assert.equal(answer.cancelling,true);
  const ended=await waitFor(endpoint,state=>state.status!=='scanning');
  assert.equal(ended.status,'cancelled');
  assert.equal(ended.cancelling,undefined);
  await eventually(async()=>!await there(path.join(cache,job.id,'work')),'the working files stay');
});

test('an analysis that is ready can be discarded with everything it stored',{timeout:60000},async t=>{
  const {source,cache,url,post,run}=await service(t);
  await put(path.join(source,'maps','a.pms'),mapWith('ground.png'));
  await put(path.join(source,'textures','ground.png'),await picture(1));
  const {endpoint,state}=await run({});
  assert.ok(state.summary!.storedBytes!>=mapWith('ground.png').length);
  assert.ok(state.summary!.exportBytes!>0);
  assert.equal((await (await post(endpoint+'/cancel')).json() as ArchiveCleanerJob).status,'ready','a late click on cancel discards nothing');
  assert.equal(await (await fetch(endpoint,{method:'DELETE'})).json(),null);
  assert.equal(await (await fetch(url+'/current')).json(),null);
  assert.equal(await there(path.join(cache,state.id)),false);
  assert.equal(await there(path.join(cache,'current')),false);
});

test('a finished job whose folder was moved away says so and still gives its reports',{timeout:60000},async t=>{
  const {source,exportsDir,url,post,run}=await service(t);
  await put(path.join(source,'maps','a.pms'),mapWith('ground.png'));
  await put(path.join(source,'maps','broken.pms'),Buffer.from('Unreadable'));
  await put(path.join(source,'textures','ground.png'),await picture(1));
  const {endpoint,state}=await run({},true);
  assert.equal(state.outputMissing,undefined);
  await fs.rm(path.join(exportsDir,state.id),{recursive:true});
  const gone=await (await fetch(url+'/current')).json() as ArchiveCleanerJob;
  assert.equal(gone.outputMissing,true);
  assert.equal(gone.outputPath,undefined);
  assert.equal((await (await fetch(endpoint+'/report')).json() as ArchiveCleanPlan).maps.length,2);
  assert.match(await (await fetch(endpoint+'/review.csv')).text(),/broken\.pms/);
  for(const res of [await fetch(endpoint+'/game.zip'),await post(endpoint+'/library')]){
    assert.equal(res.status,404);
    assert.equal((await res.json()).error,'The exported folder was moved or deleted.');
  }
});

test('older jobs go when a newer one ends; the last export of every choice of options stays for the names',{timeout:60000},async t=>{
  const {source,cache,run}=await service(t);
  await put(path.join(source,'maps','a.pms'),mapWith('ground.png'));
  await put(path.join(source,'textures','ground.png'),await picture(1));
  const first=(await run({},true)).state.id,other=(await run({shortMapNames:true},true)).state.id,second=(await run({},true)).state.id;
  await eventually(async()=>!await there(path.join(cache,first)),'the replaced job stays');
  for(const id of [other,second]){
    assert.ok(await there(path.join(cache,id,'work','plan.json')));
    await eventually(async()=>!await there(path.join(cache,id,'work','inputs.jsonl'))&&!await there(path.join(cache,id,'work','blobs')),'the working files stay');
  }
});

test('an excluded map exported on request is excluded under its new bytes as well, unless another map becomes the same file',{timeout:60000},async t=>{
  const copies:[string,string][]=[],barred=mapWith('ground.png'),twin=mapWith('soil.png'),plain=mapWith('SOIL.png');
  const key=(bytes:Buffer)=>auditKey({crc32:soldatCrc32(bytes),fileSize:bytes.length});
  let refuse=true;
  const {source,exportsDir,post,run}=await service(t,list=>{if(refuse)throw Error('Ratings are missing');copies.push(...list);},
    async()=>leftOutRequest([],new Set([key(barred),key(twin)]),[]));
  await put(path.join(source,'maps','barred.pms'),barred);
  await put(path.join(source,'maps','twin.pms'),twin);
  await put(path.join(source,'maps','plain.pms'),plain);
  await put(path.join(source,'textures','ground.png'),await picture(1));
  await put(path.join(source,'textures','soil.png'),await picture(2));
  const {endpoint}=await run({includeRemoved:true});
  const refused=await post(endpoint+'/export');
  assert.deepEqual([refused.status,await refused.json()],[400,{error:'Ratings are missing'}]);
  assert.equal(await there(exportsDir),false);
  refuse=false;
  const {state}=await run({includeRemoved:true},true);
  assert.equal(state.summary?.leftOutMaps,0);
  const written=await fs.readFile(path.join(state.outputPath!,'maps','barred.pms'));
  assert.notDeepEqual(written,barred);
  assert.deepEqual(copies,[[key(barred),key(written)]]);
});

test('an export notes the names of the maps it gives a random ending, by the content of the files it writes',{timeout:60000},async t=>{
  const noted:Record<string,string>[]=[],{source,run}=await service(t,undefined,undefined,names=>{noted.push(names);});
  for(const [folder,texture] of [['a','ground.png'],['b','soil.png'],['c','ground.png']]) await put(path.join(source,folder,'maps',folder==='c'?'dm_Short.pms':'ctf_Kostarica_Night.pms'),
    folder==='c'?Buffer.from(serializePms({...fixtureMap('arena',{texture}),randomId:9})):mapWith(texture));
  await put(path.join(source,'a','textures','ground.png'),await picture(1));
  await put(path.join(source,'b','textures','soil.png'),await picture(2));
  await run({shortMapNames:true});
  assert.deepEqual(noted,[],'an analysis writes no maps');
  const {state}=await run({shortMapNames:true},true),maps=path.join(state.outputPath!,'maps');
  const written=(await fs.readdir(maps)).filter(name=>hasRandomEnding(name.slice(0,-4)));
  assert.ok(written.length&&written.every(name=>name.length<=20),written.join());
  const expected=await Promise.all(written.map(async name=>{const bytes=await fs.readFile(path.join(maps,name));return [auditKey({crc32:soldatCrc32(bytes),fileSize:bytes.length}),'ctf_Kostarica_Night'];}));
  assert.deepEqual(noted,[Object.fromEntries(expected)]);
});
