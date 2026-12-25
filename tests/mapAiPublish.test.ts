import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { installDecoder } from '../scripts/ai/mapgen/install-decoder';
import { changeLesson, completeSet, installFrom, keepWaiting, learnedKeys, manifestOf, noteTried, publishModel, recoverInstall, waitingDir } from '../scripts/ai/mapgen/publish';
import { repairInstall } from '../src/server/mapAiRun';
import { acquireTrainingLock } from '../src/server/trainingCheckpoint';

const SET=['autoencoder.pt','flow.pt','objects.pt','lineage.json'];
const temp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'sms-mapai-publish-'));
/** A complete set written the way the model of 2026-12-21 was: a description without a list of files. */
function writeSet(dir:string,tag:string) {
  fs.mkdirSync(dir,{recursive:true});
  for(const name of SET)fs.writeFileSync(path.join(dir,name),tag+':'+name);
  fs.writeFileSync(path.join(dir,'model.json'),JSON.stringify({version:1,created:tag,modes:{}}));
}
/** New trained files in a run folder. */
function trained(root:string,tag:string) {
  const dir=path.join(root,'run-'+tag);
  fs.mkdirSync(dir,{recursive:true});
  for(const name of SET.slice(0,3))fs.writeFileSync(path.join(dir,name),tag+':'+name);
  return dir;
}
const sources=(dir:string)=>Object.fromEntries(SET.slice(0,3).map(name=>[name,path.join(dir,name)]));
const info=(tag:string)=>({version:1,created:tag,modes:{}});
const lineage=(tag:string)=>Buffer.from(tag+':lineage.json');
/** Which model a complete folder holds; fails when its files come from different ones. */
function tagOf(dir:string) {
  assert.ok(completeSet(dir,true),dir+' is complete');
  const tag=JSON.parse(fs.readFileSync(path.join(dir,'model.json'),'utf8')).created;
  for(const name of SET)assert.equal(fs.readFileSync(path.join(dir,name),'utf8'),tag+':'+name,name+' in '+dir);
  return tag as string;
}
const backups=(install:string)=>fs.readdirSync(install).filter(name=>/^backup-/.test(name)).sort().map(name=>path.join(install,name));
const quiet=()=>undefined;

test('a publish backs up the complete set, lists its files and keeps one backup',()=>{
  const root=temp(),install=path.join(root,'mapgen');
  try {
    writeSet(install,'old');
    writeSet(path.join(install,'backup-2026-12-20T00-00-00-000Z'),'older');
    const {backup}=publishModel({install,sources:sources(trained(root,'new')),lineage:lineage('new'),info:info('new'),
      stamp:'2026-12-21T12-00-00-000Z',log:quiet});
    assert.equal(tagOf(install),'new');
    assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(install,'model.json'),'utf8')).files).sort(),[...SET].sort());
    assert.deepEqual(backups(install),[backup]);
    assert.equal(tagOf(backup!),'old');
  } finally { fs.rmSync(root,{recursive:true,force:true}); }
});

const STEPS=['backup autoencoder.pt','backup flow.pt','backup objects.pt','backup lineage.json','backup model.json','backup',
  'staged autoencoder.pt','staged flow.pt','staged objects.pt','unlisted','renamed autoencoder.pt','renamed flow.pt',
  'renamed objects.pt','lineage','manifest','pruned'];

/** Run a publish in a process of its own that ends at once, without any clean-up, after `step`. */
function killedPublish(install:string,run:string,step:string) {
  const script=path.join(path.dirname(install),'killed.mjs');
  fs.writeFileSync(script,`import { publishModel } from ${JSON.stringify(pathToFileURL(path.resolve('scripts/ai/mapgen/publish.ts')).href)};
const [install,run,step]=process.argv.slice(2);
const names=['autoencoder.pt','flow.pt','objects.pt'];
publishModel({install,sources:Object.fromEntries(names.map(n=>[n,run+'/'+n])),lineage:Buffer.from('new:lineage.json'),
  info:{version:1,created:'new',modes:{}},stamp:'2026-12-21T12-00-00-000Z',log:()=>undefined,
  step:name=>{ if(name===step)process.exit(9); }});
process.exit(0);
`);
  const result=spawnSync(process.execPath,['--import','tsx',script,install,run,step],{encoding:'utf8',cwd:process.cwd()});
  assert.equal(result.status,9,'killed at '+step+': '+result.stderr);
}

test('a publish killed at any step leaves a complete set, and the next training starts from it',()=>{
  for(const step of STEPS){
    const root=temp(),install=path.join(root,'mapgen');
    try {
      writeSet(install,'old');
      writeSet(path.join(install,'backup-2026-12-20T00-00-00-000Z'),'older');
      killedPublish(install,trained(root,'new'),step);
      // Something complete is always left: the install or a backup.
      assert.ok(completeSet(install,true)||backups(install).some(dir=>completeSet(dir,true)),step);
      recoverInstall(install,quiet);
      const start=tagOf(install);
      // Until the new description is written the install is the old one; afterwards the new one.
      assert.equal(start,STEPS.indexOf(step)>=STEPS.indexOf('manifest')?'new':'old',step);
      assert.ok(!fs.readdirSync(install).some(name=>/\.(new|restore|partial)$/.test(name)),step+': leftovers are removed');
      // The second publish goes through, and the backup it keeps is what was installed before it.
      const {backup}=publishModel({install,sources:sources(trained(root,'next')),lineage:lineage('next'),info:info('next'),
        stamp:'2026-12-22T12-00-00-000Z',log:quiet});
      assert.equal(tagOf(install),'next',step);
      assert.deepEqual(backups(install),[backup],step);
      assert.equal(tagOf(backup!),start,step);
    } finally { fs.rmSync(root,{recursive:true,force:true}); }
  }
});

test('a publish after a kill between the renames never deletes the complete backup, even without recovery',()=>{
  const root=temp(),install=path.join(root,'mapgen');
  try {
    writeSet(install,'old');
    killedPublish(install,trained(root,'new'),'renamed autoencoder.pt');
    // The install is a mix without its description, the backup is the old model.
    assert.equal(completeSet(install),false);
    assert.equal(fs.readFileSync(path.join(install,'autoencoder.pt'),'utf8'),'new:autoencoder.pt');
    assert.equal(fs.readFileSync(path.join(install,'flow.pt'),'utf8'),'old:flow.pt');
    const lines:string[]=[];
    publishModel({install,sources:sources(trained(root,'next')),lineage:lineage('next'),info:info('next'),
      stamp:'2026-12-22T12-00-00-000Z',log:line=>lines.push(line)});
    assert.equal(tagOf(install),'next');
    // The mixed set was not backed up, and the old complete backup is still there.
    assert.ok(lines.some(line=>/incomplete\. It is not backed up/.test(line)));
    const kept=backups(install);
    assert.equal(kept.length,1);
    assert.equal(tagOf(kept[0]),'old');
  } finally { fs.rmSync(root,{recursive:true,force:true}); }
});

test('a failed copy leaves the installed model and every complete backup',()=>{
  const root=temp(),install=path.join(root,'mapgen');
  try {
    writeSet(install,'old');
    writeSet(path.join(install,'backup-2026-12-20T00-00-00-000Z'),'older');
    // A full disk while the backup is copied.
    assert.throws(()=>publishModel({install,sources:sources(trained(root,'new')),lineage:lineage('new'),info:info('new'),log:quiet,
      step:name=>{ if(name==='backup flow.pt')throw Object.assign(Error('ENOSPC: no space left on device'),{code:'ENOSPC'}); }}),/ENOSPC/);
    assert.equal(tagOf(install),'old');
    assert.equal(tagOf(path.join(install,'backup-2026-12-20T00-00-00-000Z')),'older');
    recoverInstall(install,quiet);
    assert.ok(!fs.readdirSync(install).some(name=>name.endsWith('.partial')));
    assert.equal(tagOf(install),'old');

    // A new file that cannot be copied: the backup is put back and kept.
    const run=trained(root,'new');
    fs.rmSync(path.join(run,'objects.pt'));
    assert.throws(()=>publishModel({install,sources:sources(run),lineage:lineage('new'),info:info('new'),
      stamp:'2026-12-21T12-00-00-000Z',log:quiet}),/could not be installed.*The previous one was put back/s);
    assert.equal(tagOf(install),'old');
    assert.ok(!fs.readdirSync(install).some(name=>name.endsWith('.new')));
    // Both complete backups are still there: none goes before a new install is checked.
    assert.deepEqual(backups(install).map(tagOf),['older','old']);
  } finally { fs.rmSync(root,{recursive:true,force:true}); }
});

test('a file that was replaced by hand is never overwritten with the earlier model, only an interrupted install is',()=>{
  const root=temp(),install=path.join(root,'mapgen');
  try {
    writeSet(install,'old');
    publishModel({install,sources:sources(trained(root,'new')),lineage:lineage('new'),info:info('new'),log:quiet});
    // As long as before: only its digest tells, as after a power cut that left zeros.
    for(const text of ['POL:autoencoder.pt','a decoder that was polished']){
      fs.writeFileSync(path.join(install,'autoencoder.pt'),text);
      assert.throws(()=>recoverInstall(install,quiet),/^Error: autoencoder\.pt in .* is not the file that model\.json describes.*Nothing was changed.*install-decoder\.ts.*delete model\.json: the next start puts backup-/);
      assert.equal(fs.readFileSync(path.join(install,'autoencoder.pt'),'utf8'),text);
      assert.equal(fs.readFileSync(path.join(install,'flow.pt'),'utf8'),'new:flow.pt');
      assert.equal(tagOf(backups(install)[0]),'old');
    }
    // What the message says: without the description the earlier model comes back, already when the server starts.
    fs.rmSync(path.join(install,'model.json'));
    const training=acquireTrainingLock(root);
    try { repairInstall(root); } finally { training.close(); }
    assert.equal(fs.existsSync(path.join(install,'model.json')),false,'not while a training may be installing one');
    repairInstall(root);
    assert.equal(tagOf(install),'old');
    fs.writeFileSync(path.join(install,'model.json'),'{"version":1,"cre');
    repairInstall(root);
    assert.equal(tagOf(install),'old');
  } finally { fs.rmSync(root,{recursive:true,force:true}); }
});

test('a polished decoder is installed with the networks and the lineage of the model it was made from',()=>{
  const root=temp(),install=path.join(root,'mapgen'),out=path.join(root,'out.pt');
  try {
    publishModel({install,sources:sources(trained(root,'new')),lineage:lineage('new'),log:quiet,
      info:{...info('2026-12-21T11:17:39.958Z'),maps:7,scores:{colour:.035,flow:.41},reports:{flow:{steps:9},autoencoder:{seconds:60}}}});
    const read=()=>JSON.parse(fs.readFileSync(path.join(install,'model.json'),'utf8')),source=read().files['autoencoder.pt'].sha256;
    const polish=(from:string)=>{
      fs.writeFileSync(out,'polished');
      fs.writeFileSync(path.join(root,'out.json'),JSON.stringify({seconds:60,heldOutScores:{kind:.99,edge:.98,iou:.97,colour:.02,tint:.01},polish:{source:from}}));
    };
    polish('of another training');
    assert.throws(()=>installDecoder(install,out,quiet),/not polished from the installed autoencoder/);
    assert.equal(fs.readFileSync(path.join(install,'autoencoder.pt'),'utf8'),'new:autoencoder.pt');
    // Also when somebody has copied it over the installed one before.
    for(const replaced of [false,true]){
      polish(replaced?read().files['autoencoder.pt'].sha256:source);
      if(replaced)fs.writeFileSync(path.join(install,'autoencoder.pt'),'polished again');
      installDecoder(install,out,quiet);
      const model=read();
      assert.ok(completeSet(install,true));
      assert.equal(fs.readFileSync(path.join(install,'autoencoder.pt'),'utf8'),'polished');
      assert.equal(fs.readFileSync(path.join(install,'flow.pt'),'utf8'),'new:flow.pt');
      assert.deepEqual([model.created,model.maps,model.scores,model.reports.flow,model.reports.autoencoder.heldOutScores.tint],
        ['2026-12-21T11:17:39.958Z',7,{colour:.02,flow:.41,kind:.99,edge:.98,overlap:.97},{steps:9},.01]);
      assert.equal(backups(install).length,1);
      assert.ok(completeSet(backups(install)[0],true));
    }
  } finally { fs.rmSync(root,{recursive:true,force:true}); }
});

test('a decoder that was copied over by hand is installed without touching the networks, also when that fails half way',t=>{
  const root=temp(),install=path.join(root,'mapgen'),out=path.join(root,'out.pt');
  try {
    writeSet(path.join(install,'backup-2026-12-20T00-00-00-000Z'),'older');
    publishModel({install,sources:sources(trained(root,'new')),lineage:lineage('new'),info:info('new'),log:quiet});
    const source=JSON.parse(fs.readFileSync(path.join(install,'model.json'),'utf8')).files['autoencoder.pt'].sha256;
    fs.writeFileSync(out,'polished');
    fs.writeFileSync(path.join(root,'out.json'),JSON.stringify({heldOutScores:{kind:.99,edge:.98,iou:.97,colour:.02},polish:{source}}));
    fs.copyFileSync(out,path.join(install,'autoencoder.pt'));
    const full=t.mock.method(fs,'copyFileSync',()=>{throw Error('disk full');});
    assert.throws(()=>installDecoder(install,out,quiet),/disk full/);
    full.mock.restore();
    for(const name of ['flow.pt','objects.pt','lineage.json'])assert.equal(fs.readFileSync(path.join(install,name),'utf8'),'new:'+name);
    assert.ok(fs.existsSync(path.join(install,'model.json')),'the next start puts no older model over them');
    installDecoder(install,out,quiet);
    assert.ok(completeSet(install,true));
    assert.equal(fs.readFileSync(path.join(install,'autoencoder.pt'),'utf8'),'polished');
  } finally { fs.rmSync(root,{recursive:true,force:true}); }
});

test('a description that cannot be read just now is no interrupted install',t=>{
  const root=temp(),install=path.join(root,'mapgen');
  try {
    writeSet(install,'new');
    writeSet(path.join(install,'backup-2026-12-20T00-00-00-000Z'),'older');
    const read=fs.readFileSync,busy=t.mock.method(fs,'readFileSync',((file:string,...rest:[])=>{
      if(file===path.join(install,'model.json'))throw Object.assign(Error('EBUSY'),{code:'EBUSY'});
      return read(file,...rest);
    }) as typeof fs.readFileSync);
    assert.throws(()=>repairInstall(root),/EBUSY/);
    busy.mock.restore();
    assert.equal(tagOf(install),'new');
  } finally { fs.rmSync(root,{recursive:true,force:true}); }
});

test('recovery leaves a complete install alone and says so when there is nothing to put back',()=>{
  const root=temp(),install=path.join(root,'mapgen');
  try {
    writeSet(install,'old');
    assert.equal(recoverInstall(install,quiet),undefined);
    assert.equal(tagOf(install),'old');
    // An interrupted install without a backup.
    const alone=path.join(root,'alone'),lines:string[]=[];
    writeSet(alone,'new');
    fs.rmSync(path.join(alone,'model.json'));
    assert.equal(recoverInstall(alone,line=>lines.push(line)),undefined);
    assert.match(lines.join('\n'),/no complete backup/);
    // An empty folder is no interrupted install.
    const empty=path.join(root,'empty');
    fs.mkdirSync(empty);
    writeSet(path.join(empty,'backup-2026-12-20T00-00-00-000Z'),'older');
    assert.equal(recoverInstall(empty,quiet),undefined);
    assert.equal(fs.existsSync(path.join(empty,'model.json')),false);
  } finally { fs.rmSync(root,{recursive:true,force:true}); }
});

test('extra lessons come and go without touching the shared networks, and one cut short leaves a complete model',t=>{
  const root=temp(),install=path.join(root,'mapgen');
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  writeSet(install,'old');
  const lineageFile=path.join(install,'lineage.json'),weights=path.join(root,'lesson.pt'),about={at:'2026-12-27T06:00:00.000Z',maps:131,shared:.4,now:.38};
  fs.writeFileSync(lineageFile,JSON.stringify({version:1,encoder:['a'],networks:['a','b'],held:['c'],mean:[0],std:[1],empty:[0]}));
  fs.writeFileSync(weights,'lessons in ctf');
  const model=()=>manifestOf(install)!,file=path.join(install,'flow-ctf.pt'),learned=()=>[...learnedKeys(JSON.parse(fs.readFileSync(lineageFile,'utf8')))].sort();
  changeLesson(install,'ctf',{weights,about,learned:['new']});
  assert.ok(completeSet(install,true));
  assert.deepEqual([model().lessons,learned(),fs.readFileSync(file,'utf8')],[{ctf:about},['a','b','new'],'lessons in ctf']);
  noteTried(install,'climb',{...about,now:.399});
  assert.deepEqual([model().lessons,Object.keys(model().tried!)],[{ctf:about},['climb']]);
  // A backup has them, a new shared model does not, and an interrupted installation brings them back.
  const next=trained(root,'new');
  assert.throws(()=>publishModel({install,sources:sources(next),lineage:lineage('new'),info:info('new'),log:quiet,step:name=>{if(name==='lineage')throw Error('no room');}}),/The previous one was put back/);
  assert.equal(fs.readFileSync(file,'utf8'),'lessons in ctf');
  assert.ok(completeSet(install,true));
  publishModel({install,sources:sources(next),lineage:lineage('new'),info:info('new'),log:quiet});
  assert.equal(fs.existsSync(file),false);
  assert.equal(fs.readFileSync(path.join(backups(install)[0],'flow-ctf.pt'),'utf8'),'lessons in ctf');
  installFrom(install,backups(install)[0],quiet);
  assert.ok(completeSet(install,true));
  assert.deepEqual(model().lessons,{ctf:about});

  // The program ends at any point of the change: the model is whole, and what nothing describes goes.
  const rename=fs.renameSync;
  for(let stop=1;stop<=4;stop++){
    let done=0;
    const broken=t.mock.method(fs,'renameSync',(from:string,to:string)=>{if(++done===stop)throw Error('gone');return rename(from,to);});
    assert.throws(()=>changeLesson(install,'climb',{weights,about,learned:['x']}),/gone/,'step '+stop);
    broken.mock.restore();
    recoverInstall(install,quiet);
    assert.ok(completeSet(install,true),'step '+stop);
    assert.equal(fs.existsSync(path.join(install,'flow-climb.pt')),false,'step '+stop);
    assert.deepEqual(model().lessons,{ctf:about});
  }
  for(const mode of ['climb','ctf'] as const)changeLesson(install,mode);
  assert.ok(completeSet(install,true));
  assert.deepEqual([fs.existsSync(file),learned()],[false,['a','b']]);
});

test('a waiting model that is damaged is not installed',t=>{
  const root=temp(),install=path.join(root,'mapgen'),question=path.join(root,'question');
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  writeSet(install,'old');
  fs.mkdirSync(question);
  keepWaiting(install,{sources:sources(trained(root,'new')),lineage:lineage('new'),info:info('new'),snapshot:Buffer.from('{}'),question});
  fs.writeFileSync(path.join(waitingDir(install),'flow.pt'),'xxx:flow.pt');
  assert.throws(()=>installFrom(install,waitingDir(install),quiet),/flow\.pt of the model in .* is damaged\. Nothing was installed/);
  assert.equal(tagOf(install),'old');
  assert.deepEqual(backups(install),[]);
});
