/** Train the map mode recogniser in resumable stages.
 *
 *   npx tsx scripts/ai/train-generator.ts [auto|cpu|cuda] [--workspace DIR] [--fresh] [--keep] [--stop-after STAGE]
 *
 * Stages: measure → recognition → publish. The first two stages record digests of their
 * inputs in <workspace>/training-run/run.json. A stage whose inputs are unchanged is reused, so a
 * failure or a cancel in a late stage does not discard the earlier ones. `--fresh` ignores the journal.
 *
 * `--workspace DIR` is the experiment mode: labels and settings are read from
 * data/generator, and every file is written below DIR. Nothing in data/generator changes. */
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { SoldatMapScanner } from '../../src/server/soldatScanner';
import { UserDataStore } from '../../src/server/userDataStore';
import { groupFamilies, auditKey, loadable } from '../../src/server/climbCollections';
import { recognitionFeatures, recognitionReview } from './recognitionFeatures';
import { sourceSuggestion } from '../../src/server/trainingModes';
import { generatorMode, RSCS_CATEGORY } from '../../src/shared/trainingLabels';
import { normalizeConfig } from '../../src/server/appConfig';
import { parsePmsFull } from '../../src/shared/pmsParser';
import { publishModel } from '../../src/server/generatorService';
import { loadQualityFeatures, qualityFeatures, saveQualityFeatures } from '../../src/server/qualityFeatures';
import { spatialSample, trainingWeight } from '../../src/shared/spatialSamples';
import { trainingLibrary } from '../../src/server/trainingStore';
import { OwnWork } from '../../src/server/ownWork';
import { clearTrainingFailure, readTrainingCheckpoint, saveTrainingCheckpoint, saveTrainingFailure } from '../../src/server/trainingCheckpoint';
import { checkEvaluation } from '../../src/server/trainingResults';
import { writeFileAtomic } from '../../src/server/safeFileWriter';
import { cancellation, cannotStart, installTrainingLog, lockForTraining, readOptions, runPython, scriptDigest, sha256, StagedRun, TrainingCancelled } from './pipeline';

/** Bump when a measurement in the "measure" stage changes meaning. */
const DATASET_VERSION=5;
const STAGES=['measure','recognition','publish'] as const;
type Stage=typeof STAGES[number];

const args=process.argv.slice(2);
const flag=(name:string)=>{
  const at=args.indexOf(name);
  if(at<0)return;
  const value=args[at+1];
  if(!value||value.startsWith('--'))cannotStart('Missing value for '+name);
  return value;
};
const device=readOptions(args,['--fresh','--keep'],['--workspace','--stop-after'])[0]??'auto';
if(!['auto','cpu','cuda'].includes(device))cannotStart('Expected auto, cpu or cuda');
const stopAfter=flag('--stop-after') as Stage|undefined;
if(stopAfter&&!STAGES.includes(stopAfter))cannotStart('Unknown stage. Expected one of '+STAGES.join(', '));
const wanted=(stage:Stage)=>!stopAfter||STAGES.indexOf(stage)<=STAGES.indexOf(stopAfter);

const home=path.resolve('data/generator');
const workspace=flag('--workspace');
const out=workspace?path.resolve(workspace):home;
const experiment=out!==home;
const keep=experiment||args.includes('--keep');
fs.mkdirSync(out,{recursive:true});
// Every stage explains what it skipped or dropped. Keep that next to the server log.
installTrainingLog(experiment?path.join(out,'logs'):path.resolve('data/logs'),'maps');
const cache=path.join(out,'cache');
fs.mkdirSync(cache,{recursive:true});
if(experiment){
  // Start an experiment from the existing library index. Copying only reads the original.
  const index='soldat-index-v2.sqlite',source=path.join(home,'cache',index);
  if(!fs.existsSync(path.join(cache,index))&&fs.existsSync(source))fs.copyFileSync(source,path.join(cache,index));
}
// One mutex for every GPU trainer of this installation. A transaction
// releases its lock even if a command-line or administration process crashes.
fs.mkdirSync(home,{recursive:true});
const lock=lockForTraining(home);
await new OwnWork(path.resolve('data')).beforeTraining();
const signal=cancellation();
const run=new StagedRun(path.join(out,'training-run'),!args.includes('--fresh'),signal);

const progress=(stage:string,done=0,total=0)=>{
  console.log(stage,done,total);
  if(process.connected)process.send?.({stage,done,total});
};
const config=normalizeConfig(fs.existsSync('data/config.json') ?
  JSON.parse(fs.readFileSync('data/config.json','utf8').replace(/^\uFEFF/,'')) : {});
const users=new UserDataStore(path.resolve('data/user-data.json'));
const scanner=new SoldatMapScanner(config.soldatPath,config.extraSources,config.customRules,
  cache,path.join(cache,'thumbnails'),config.builtinPrefixOverrides);

interface Measured {
  stats:{scanned:number;used:number;excluded:number;unreadable:number;rated:number;classified:number;
    noPrefix:Record<string,number>};
}
const readJson=<T>(name:string):T=>JSON.parse(fs.readFileSync(run.file(name),'utf8'));

try {
  progress('scan');
  // Missing ratings are said at once, before Python is started
  trainingLibrary(home,[]);
  if(wanted('recognition'))await runPython('mapgen/check.py',[device],{signal});
  await scanner.scanAsync(true);
  const entries=scanner.getAllEntries().map(e=>({...e,...users.get(e.id)}));
  // The checkpoint includes stale records. The manual labels only include matching files.
  const {labels:manual,keys:trainingKeys,excluded:barred}=trainingLibrary(home,entries);
  const families=groupFamilies(entries);

  // Everything the measurements depend on. File contents are identified by
  // the scanner's checksum and size, labels by the snapshot taken above. The mode of a map nobody
  // reviewed comes from its prefix and mode group (a prefix can be reassigned without touching the
  // file), the mode rules, the family split and the reviewed recognition examples: a resumed run must
  // not reuse rows made under other ones.
  const revision=sha256(String(DATASET_VERSION),scriptDigest(['recognitionFeatures.ts','recognition-review.json',
    '../../src/shared/pmsParser.ts','../../src/shared/spatialSamples.ts','../../src/server/generatorSamples.ts',
    '../../src/server/trainingModes.ts','../../src/server/climbCollections.ts','../../src/shared/mapFamily.ts']));
  const measureDigest=sha256(revision,JSON.stringify([DATASET_VERSION,
    entries.map(e=>[e.id,e.crc32,e.fileSize,e.tags??null,e.prefix,e.modeGroupId]),
    Object.keys(trainingKeys).sort().map(id=>[id,trainingKeys[id]])]));

  await run.stage('measure',measureDigest,['samples.jsonl','measure.json'],async()=>{
    const qualityCache=loadQualityFeatures(home);
    const cached=qualityCache.size;
    let used=0,excluded=0,unreadable=0,rated=0,classified=0;
    const noPrefix:Record<string,number>={};
    const spent={parse:0,spatial:0,quality:0,recognition:0};
    const clock=<T>(key:keyof typeof spent,work:()=>T):T=>{
      const start=performance.now();
      try { return work(); }
      finally { spent[key]+=performance.now()-start; }
    };
    const fd=fs.openSync(run.file('samples.jsonl'),'w');
    try {
      for (const [i,family] of families.entries()) {
        if (!(i % 200)) {
          progress('measure',used+excluded+unreadable,entries.length);
          if(signal.aborted)throw new TrainingCancelled();
          // Let the fork channel deliver a cancel request during the long loop.
          await new Promise(resolve=>setImmediate(resolve));
        }
        const rows=[];
        for (const entry of family.entries) {
          const label=manual.get(entry.id);
          const key=auditKey(entry);
          const review=recognitionReview(key,family.holdout,!!label?.mode);
          const priorMode=label?.mode ?? sourceSuggestion(entry) ?? 'other';
          const recognitionMode=review?.reviewedMode ?? priorMode;
          const mode=generatorMode(recognitionMode);
          if(mode==='exclude'||barred(entry)){excluded++;continue;}
          try {
            const bytes = fs.readFileSync(entry.fullPath);
            const map=clock('parse',()=>parsePmsFull(bytes));
            const current=map.crc32===entry.crc32&&!map.parseWarnings.length&&
              bytes.length===entry.fileSize&&!entry.limitViolationCount;
            const sample=current ? clock('spatial',()=>spatialSample(map)) : undefined;
            if(current&&loadable(entry)&&!qualityCache.has(key)){
              try { qualityCache.set(key,clock('quality',()=>qualityFeatures(map,sample?.raster))); }
              catch { console.warn('Skipped quality measurement',entry.baseName); }
            }
            if(!sample){
              console.log('Skipped',entry.baseName,entry.limitViolationCount?'PMS limit':map.parseWarnings.length?'PMS warnings':'missing or stale terrain');
              unreadable++;continue;
            }
            const recognition=clock('recognition',()=>recognitionFeatures(map,sample.raster));
            const counts=entry.polyTypeCounts;
            const gameplay=[Math.log1p(entry.startJetGame),Math.log1p(entry.polygonCount),
              Math.log1p(entry.activeWaypointCount), Math.log1p(entry.polyWidth),Math.log1p(entry.polyHeight),
              Math.log1p(entry.activePropCount),Math.log1p(entry.sceneryAssets.length),
              ...entry.propLevelCounts.map(n=>Math.log1p(n)),
              Math.log1p(entry.activeColliderCount),Math.log1p(entry.medikits),Math.log1p(entry.grenadePacks),
              ...Array.from({length:9},(_,i)=>Math.log1p(entry.spawnTeamCounts[i]??0)),
              ...[0,2,3,4,5,6,7,18,19,20,21,22].map(t=>Math.sqrt((counts[t]??0)/entry.polygonCount))];
            const unknown=!label?.mode && priorMode==='other' &&
              (entry.modeGroupId==='other'||entry.prefix==='__none__'||entry.modeGroupId==='dm'||entry.modeGroupId==='rscs');
            rows.push({mode,family:i,holdout:family.holdout,...sample,
              key,gameplay,unknown,manual:!!label?.mode,recognitionMode,
              ...review,...recognition,
              category:label?.category ?? (recognitionMode==='rscs'?RSCS_CATEGORY:undefined),weight:trainingWeight(label?.rating)});
            if(label?.rating)rated++;
            if(label?.category)classified++;
            if(entry.prefix==='__none__')noPrefix[mode]=(noPrefix[mode]??0)+1;
            used++;
          } catch { console.log('Skipped',entry.baseName,'unreadable PMS');unreadable++; }
        }
        // Include all readable variants. Repeated copies divide the weight of one family.
        for(const row of rows) fs.writeSync(fd,JSON.stringify({...row,weight:row.weight/rows.length})+'\n');
      }
    } finally { fs.closeSync(fd); }
    if(qualityCache.size>cached){
      try {
        // Preserve entries added by a separate index update during measurement.
        for(const [key,row] of loadQualityFeatures(out))qualityCache.set(key,row);
        saveQualityFeatures(out,qualityCache);
      } catch(error) { console.warn('Could not update the quality index.',error); }
    }
    const stats={scanned:entries.length,used,excluded,unreadable,rated,classified,noPrefix};
    console.log('Library',stats);
    console.log('Measure seconds',Object.fromEntries(Object.entries(spent).map(([key,ms])=>[key,Math.round(ms/100)/10])));
    fs.writeFileSync(run.file('measure.json'),JSON.stringify({stats}));
  });
  if(wanted('recognition')){
    const measured=readJson<Measured>('measure.json');
    const {stats}=measured;
    progress('train',stats.used,stats.scanned);
    const report=(name:string)=>(done:number,total:number,note:string)=>{
      console.log(name,done+'/'+total,note);
      // Keep the meaning of done and total (examples) and add the position inside this stage.
      if(process.connected)process.send?.({stage:'train',done:stats.used,total:stats.scanned,step:{name,done,total}});
    };

    const recognitionDigest=sha256(measureDigest,device,
      scriptDigest(['train_generator.py','spatial_model.py','recognize.py','training_memory.py','gpu_budget.py']));
    await run.stage('recognition',recognitionDigest,['model.part.json'],()=>
      runPython('train_generator.py',[run.file('samples.jsonl'),run.file('model.part.json'),device],
        {signal,progress:report('recognition')}),true);

    if(wanted('publish')){
      const model=readJson<Record<string,any>>('model.part.json');
      const recognition=model.recognition;
      delete model.recognition;
      const evaluation=checkEvaluation('maps',model.evaluation);
      delete model.evaluation;
      const prior=readTrainingCheckpoint(out,'maps').keys;
      const topics=[...manual].flatMap(([id,label])=>label.mode&&trainingKeys[id]!==prior[id]?[label.mode]:[]);
      Object.assign(model.spatial,stats);
      publishModel(out,model);
      if(recognition)writeFileAtomic(path.join(out,'recognition.json'),Buffer.from(JSON.stringify(recognition)));
      saveTrainingCheckpoint(out,'maps',trainingKeys,Date.now(),{evaluation,used:stats.used,topics});
      if(!experiment)clearTrainingFailure(home,'maps');
      // Timings and GPU use of this run, for before/after comparisons.
      writeFileAtomic(path.join(out,'training-report.json'),Buffer.from(JSON.stringify({version:1,
        finishedAt:new Date().toISOString(),device,reused:run.reused,stages:run.summary(),library:stats},null,1)));
      if(!keep)run.clear(['samples.jsonl','measure.json','model.part.json']);
      progress('ready',stats.used,stats.scanned);
    }
  }
} catch(error) {
  if(!(error instanceof TrainingCancelled)){
    // One plain line for the administration panel. The log above has the details.
    console.error('Map training failed. Nothing was published and the installed model is unchanged.',error);
    if(!experiment)saveTrainingFailure(home,'maps',error);
    process.exitCode=1;
  }else{
    // Finished stages stay in the workspace. The next run continues from them.
    console.log('Training cancelled. Completed stages are kept for the next run.');
    process.exitCode=2;
  }
} finally {
  lock.close();
}
// The fork channel and the cancel listeners would otherwise keep the process alive.
process.exit(process.exitCode??0);
