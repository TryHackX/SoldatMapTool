/** A whole Map AI training in a few minutes: the real driver and the real trainers on made-up maps, in a folder
 * of its own. The library, the ratings and the installed model are neither read nor changed.
 *
 *   npx tsx scripts/ai/mapgen/rehearsal.ts [auto|cpu|cuda] [--keep]
 *
 * It cancels the training during the map network, excludes a map, goes on, kills the driver during the objects
 * network, goes on again, installs the model, trains it further, lets both models draw the same maps, takes the new
 * one, puts the old one back, gives it extra lessons in one mode and a lesson from corrected drawings, and draws a map with them. What the networks learn
 * in that time is worth nothing: only the way through is tried, so run it after a change of the training code and
 * before a long training. It takes the graphics card like a training does. The folder is removed at the end; it
 * stays after a failure and with --keep. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fork, spawnSync } from 'node:child_process';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { TSX_ARGS } from '../../../src/server/platform';
import { readOther, readUnfinished, readWaiting } from '../../../src/server/mapAiRun';
import { mapAiPairFile, MAP_AI_MODES, type MapAiModelInfo } from '../../../src/shared/mapgen/api';
import { CorrectedDrawings } from '../../../src/server/correctedDrawings';
import { KeptDrawings } from '../../../src/server/keptDrawings';
import { openStore } from '../../../src/server/trainingStore';
import { createEmptyMap, makeQuadPolys } from '../../../src/shared/emptyMap';
import { computeMapBounds, prepareMapForSave } from '../../../src/shared/pmsCompiler';
import { parsePmsFull, serializePms, soldatCrc32, type PmsProp } from '../../../src/shared/pmsParser';
import { lockForTraining, readOptions } from '../pipeline';
import { completeSet, lessonFile, questionDir, waitingDir } from './publish';

const args=process.argv.slice(2),device=readOptions(args,['--keep'])[0]??'auto';
// The card is needed for itself: the driver below only takes the lock of its own folder.
const lock=fs.existsSync('data/generator')?lockForTraining(path.resolve('data/generator')):undefined;
const root=fs.mkdtempSync(path.join(os.tmpdir(),'sms-rehearsal-'));
const generator=path.join(root,'data','generator'),models=path.join(generator,'mapgen'),run=path.join(models,'run');
const maps=path.join(root,'soldat','maps');
/** The Map AI is tested on about one map in twenty, and the objects network asks for at least sixteen of those. */
const MAPS=330;
const MODES=['ctf','dm','climb'] as const;

function check(right:unknown,what:string) {
  if(!right)throw Error('The rehearsal failed: '+what);
  console.log('[rehearsal] '+what);
}

/** Maps of three modes with ground of different shape, starts, flags and two pictures. */
async function library() {
  for(const dir of ['data/generator','soldat/maps','soldat/textures','soldat/scenery-gfx'])fs.mkdirSync(path.join(root,dir),{recursive:true});
  fs.writeFileSync(path.join(root,'data','config.json'),JSON.stringify({soldatPath:path.join(root,'soldat')}));
  const picture=(width:number,height:number,background:string)=>sharp({create:{width,height,channels:4,background}}).png();
  await picture(64,64,'#6b5a48').toFile(path.join(root,'soldat','textures','rock.png'));
  const pictures=[{filename:'tree.png',width:64,height:96},{filename:'crate.png',width:48,height:48}];
  for(const {filename,width,height} of pictures)await picture(width,height,'#4a7a3aff').toFile(path.join(root,'soldat','scenery-gfx',filename));
  let seed=1;
  const random=(least:number,most:number)=>{seed=seed*48271%2147483647;return Math.round(least+(most-least)*seed/2147483647);};
  for(let i=0;i<MAPS;i++){
    const map=createEmptyMap(),columns=random(5,14),wide=random(60,150),start=-columns*wide/2;
    // Ledges of their own height and depth: maps that look alike would all be on one side of the split.
    const ground=Array.from({length:columns},()=>random(-300,300));
    map.randomId=i;
    map.polygons=ground.flatMap((top,k)=>makeQuadPolys(start+k*wide,top,start+(k+1)*wide,top+random(30,300),{topColor:{r:random(60,220),g:random(60,220),b:90,a:255}}));
    const mode=MODES[i%3],at=(k:number)=>({x:start+(k+.5)*wide,y:ground[k]-30});
    const teams=mode==='ctf'?[1,2,5,6]:mode==='climb'?[1,5]:[0,0];
    map.spawnpoints=teams.map((team,index)=>({index,active:true,team,...at(team%2?0:columns-1-index%2)}));
    map.texture='rock.png';
    map.scenery=pictures.map(({filename},index)=>({index:index+1,filename,date:0,usedCount:1}));
    map.props=Array.from({length:random(1,6)},(_,index):PmsProp=>{
      const style=random(0,1),{width,height}=pictures[style],{x,y}=at(random(0,columns-1));
      return {index,active:true,style:style+1,width,height,x,y:y+30-height,rotation:0,scaleX:1,scaleY:1,alpha:255,color:{r:255,g:255,b:255,a:255},level:random(0,2)};
    });
    map.polyBounds=computeMapBounds(map).polyBounds;
    fs.writeFileSync(path.join(maps,mode+'_rehearsal'+i+'.pms'),serializePms(map));
  }
}
/** Drawings somebody corrected: each time he took the first ledge away. */
async function correct(count:number) {
  const kept=new KeptDrawings(path.join(root,'drawings')),store=new CorrectedDrawings(generator);
  for(let i=0;i<count;i++){
    const mode=MODES[i%3],id='rehearsal-'+i+'-0',drawn=fs.readFileSync(path.join(maps,mode+'_rehearsal'+i+'.pms')),map=parsePmsFull(drawn);
    await kept.keep({id,at:new Date().toISOString(),seed:i,seconds:1,device:'processor',detail:'normal',request:{requestId:'rehearsal-'+i,mode:mode==='dm'?'symmetric':mode,seed:i}},
      {left:0,top:0,width:8,height:8,spawns:[],props:[],colliders:[],globals:null},new Uint8Array(64));
    store.opened(id,drawn,kept);
    map.polygons=map.polygons.slice(2);
    const finished=Buffer.from(serializePms(prepareMapForSave({...map,...computeMapBounds(map)},{geometryDirty:true})));
    fs.writeFileSync(path.join(maps,mode+'_corrected'+i+'.pms'),finished);
    store.saving({drawing:id})(mode+'_corrected'+i,finished,kept);
  }
}
/** Excludes a map, as the owner does. */
function exclude(name:string) {
  const bytes=fs.readFileSync(path.join(maps,name+'.pms')),db=openStore(generator);
  try { db.prepare('INSERT INTO training_source(id,crc32,fileSize,rating,categoryId) VALUES(?,?,?,NULL,6)').run('maps/'+name,soldatCrc32(bytes),bytes.length); }
  finally { db.close(); }
}

const env={...process.env,TSX_TSCONFIG_PATH:path.resolve('tsconfig.json'),
  // The trainers look at the held-out maps, and save, every so many steps (mapgen/steps.py).
  SMS_REHEARSAL:'15',
  // Small maps need little of the card, and what a program takes of it also counts as memory of the computer.
  SMS_GPU_BUDGET_MIB:process.env.SMS_GPU_BUDGET_MIB??'2500'};
const MINUTES=['--autoencoder-minutes','0.3','--flow-minutes','0.6','--objects-minutes','0.6'];
/** Runs the driver to its end, or until `stage` has saved a checkpoint: then it is cancelled, as in the
 * administration panel, or killed. */
async function train(options:string[],stage?:'flow'|'objects',kill=false) {
  console.log('[rehearsal] train-mapgen.ts '+options.join(' '));
  const child=fork(fileURLToPath(new URL('../train-mapgen.ts',import.meta.url)),options,{cwd:root,env,execArgv:TSX_ARGS,stdio:['ignore','pipe','pipe','ipc']});
  let text='',code:number|null|undefined;
  for(const stream of [child.stdout!,child.stderr!])stream.on('data',chunk=>{text+=chunk;process.stdout.write(chunk);});
  child.once('close',status=>{code=status;});
  for(let asked=false;code===undefined;await pause(100))if(!asked&&stage&&fs.existsSync(path.join(run,stage+'.ckpt'))){
    asked=true;
    if(kill)child.kill('SIGKILL');else child.send({cancel:true});
  }
  return {code,text};
}
const resumedAt=(text:string,name:string)=>Number(new RegExp(name+' resumed at step (\\d+)').exec(text)?.[1]);
type Model=MapAiModelInfo&{continued?:number;excludedLearned:number;reports:Record<string,{steps:number;heldOutLoss:number;continued:boolean}>};
const model=(dir=models)=>JSON.parse(fs.readFileSync(path.join(dir,'model.json'),'utf8')) as Model;
const size=(name:string)=>fs.statSync(path.join(models,name)).size;

const started=Date.now();
let failed=true;
try {
  await library();
  const first=await train([device,...MINUTES],'flow');
  check(first.code===2&&readUnfinished(models)?.step?.name==='flow','cancelled during the map network, and it can go on');
  const rows=fs.readFileSync(path.join(run,'dataset','maps.jsonl'),'utf8').trim().split('\n').map(line=>JSON.parse(line) as {name:string;holdout:boolean});
  exclude(rows.find(row=>!row.holdout)!.name);

  const second=await train([device,'--resume'],'objects',true);
  check(resumedAt(second.text,'Map network')>0,'the map network went on from its checkpoint');
  check(second.text.includes('1 maps you excluded since this training began are left out'),'the map excluded meanwhile is left out');
  check(second.code!==0&&readUnfinished(models)?.step?.name==='objects','killed during the objects network, and it can go on');

  const third=await train([device,'--resume']);
  check(third.code===0&&resumedAt(third.text,'Objects network')>0,'the objects network went on from its checkpoint');
  check(completeSet(models,true)&&!fs.existsSync(run),'the model is installed and the work files are gone');
  const {reports,excludedLearned}=model();
  check(['flow','objects'].every(name=>reports[name].steps>0&&Number.isFinite(reports[name].heldOutLoss))&&excludedLearned===1,'its report has the scores and the excluded map it learned from');

  const old=model().created,further=await train([device,'--continue','--flow-minutes','0.3','--objects-minutes','0.3']),waiting=readWaiting(models);
  check(further.code===0&&waiting&&completeSet(waitingDir(models),true)&&model().created===old,'the installed model was trained further, and the new one waits beside it');
  const next=model(waitingDir(models));
  check(next.continued===1&&['flow','objects'].every(name=>next.reports[name].continued),'its report says that it trained on');
  check((['terrain','scenery'] as const).every(name=>next.curves![name]!.length>0&&next.curves![name]!.flat().every(Number.isFinite)),
    'both networks were scored on maps they know as well as on new ones');
  check(waiting!.pairs.length>=3&&waiting!.pairs.every(pair=>(['old','new'] as const).every(side=>fs.statSync(path.join(questionDir(models),mapAiPairFile(pair,side))).size>1000)),
    waiting!.pairs.length+' maps were drawn by both');
  const taken=await train(['--install']);
  check(taken.code===0&&model().created===waiting!.created&&completeSet(models,true)&&readOther(models)?.created===old,'the new one is installed, the old one is kept');
  const back=await train(['--swap']);
  check(back.code===0&&model().created===old&&readOther(models)?.created===waiting!.created,'the old one is back, the new one is kept');

  const mode=MAP_AI_MODES.reduce((most,mode)=>(model().tested![mode]?.maps??0)>(model().tested![most]?.maps??0)?mode:most);
  const lesson=await train([device,'--focus',mode,'--focus-minutes','0.4']),about=model().lessons?.[mode]??model().tried?.[mode];
  check(lesson.code===0&&about&&Number.isFinite(about.now)&&completeSet(models,true)&&!fs.existsSync(run),'extra lessons in '+mode+' were given and judged on '+about?.maps+' maps');
  check(!model().lessons?.[mode]||size(lessonFile(mode))<.55*size('flow.pt'),model().lessons?.[mode]?'they are kept, in half precision':'they brought too little and are not kept');

  await correct(16);
  const corrections=await train([device,'--focus','corrections','--focus-minutes','0.6']),taught=model().lessons?.corrections,judged=taught??model().tried?.corrections;
  check(corrections.code===0&&judged&&Number.isFinite(judged.now)&&completeSet(models,true)&&!fs.existsSync(run),'a lesson from corrected drawings was given and judged on '+judged?.maps+' of them');
  check(!taught||size(lessonFile('corrections'))<.55*size('flow.pt'),taught?'it is kept':'it brought too little and is not kept');

  const drawn=path.join(root,'drawn');
  const {status}=spawnSync(process.execPath,[...TSX_ARGS,fileURLToPath(new URL('./generate.ts',import.meta.url)),'--mode',mode,'--seed','3','--out',drawn],
    {cwd:root,env:{...env,SMS_MAP_AI_DEVICE:device},stdio:'inherit'});
  check(status===0&&fs.readdirSync(drawn).some(name=>name.endsWith('.pms')),'it draws a map');
  failed=false;
  console.log('[rehearsal] The training works from its first to its last step ('+Math.round((Date.now()-started)/1000)+' s).');
} catch(error) {
  console.error(error instanceof Error?error.message:error);
} finally {
  lock?.close();
  if(failed||args.includes('--keep'))console.log('[rehearsal] Its folder: '+root);
  else fs.rmSync(root,{recursive:true,force:true,maxRetries:20,retryDelay:250});
}
process.exit(failed?1:0);
