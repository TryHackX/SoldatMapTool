/** Train the Map AI in resumable stages.
 *
 *   npx tsx scripts/ai/train-mapgen.ts [auto|cpu|cuda] [--fresh] [--clean] [--keep] [--continue] [--stop-after STAGE]
 *       [--autoencoder-minutes 60] [--flow-minutes 360] [--objects-minutes 180] [--beside] [--force]
 *   npx tsx scripts/ai/train-mapgen.ts --focus MODE|corrections [auto|cpu|cuda] [--focus-minutes 20] [--fresh] [--keep]
 *   npx tsx scripts/ai/train-mapgen.ts --resume [auto|cpu|cuda] [--stop-after STAGE] [--keep] [--force]
 *   npx tsx scripts/ai/train-mapgen.ts --accept | --install | --decline | --swap
 *
 * Stages: export → autoencoder → encode → flow → objects → drawings → publish. Every start is a new training on
 * today's library, or goes on with one that was stopped, failed or was cut short: `--resume` keeps the
 * library, the options, the finished stages and the checkpoints of that one (run/library.json,
 * run/run.json), whatever changed in the library or in this program since. Only maps excluded since are
 * left out of what it still learns from (mapgen/forget.ts, leaveOut); new ratings and maps count from the
 * next training. While such a training waits, no other one starts, except with `--fresh`, which throws it away.
 *
 * The installed autoencoder is kept while its code is the same and most of the library is still
 * what it learned from: rating maps, adding some or removing some retrains only the two networks
 * that read it. While it is kept, the split into training maps and held-out maps and the scale of
 * the latents stay those of the installed model (see mapgen/lineage.ts).
 *
 * `--continue` trains on from the installed map network and objects network instead of starting
 * them again (by default for 150 and 60 minutes), so every such run adds to the earlier
 * ones. It needs the installed autoencoder to be kept. When that has to be trained again, the
 * latent space is another one: the run says so and is a full training with the full times.
 *
 * `--clean` is the one way to rebuild the model from today's library alone, for example after
 * excluding maps it learned from: it trains the autoencoder again whatever the installed one is,
 * measures the scale of the latents anew, takes the split of today's library and starts the lineage
 * anew; the two other networks start from scratch. It cannot be combined with `--continue`. Without
 * it a full training still keeps an installed autoencoder that fits (with its latent scale, its split
 * and the keys it learned from); the first lines of the log say whether the run keeps anything that
 * maps excluded since taught the model.
 *
 * Every new network is scored beside the installed one on the same held-out maps
 * (mapgen/compare.ts). A training whose autoencoder comes out clearly worse stops right after it. Nothing
 * is lost then: the run waits in its folder until `--accept` goes on with it, or `--fresh` or the
 * administration panel throws it away.
 *
 * A finished model is not installed at once. Both models draw the same maps (mapgen/side-by-side.ts), and the
 * new one waits in a folder of its own until the owner takes it (`--install`) or keeps the installed one
 * (`--decline`), in the administration panel or here. Either way the other one stays, and `--swap` puts it
 * back. While it waits another training starts only with `--beside`, and its model then takes that place.
 * Without a question it is installed when it is the first one, with `--force`, and when the owner has chosen
 * so in the panel (installMapAi in settings.json) and it did not come out clearly worse.
 *
 * `--focus` gives the installed map network extra lessons in one mode (`flow-MODE.pt`, train_flow.py). They
 * are kept only when the held-out maps of that mode come out at least 2 % better than with the shared network, and
 * end with the next shared one. `--focus corrections` gives it one from the drawings the owner corrected a little
 * (`flow-corrections.pt`, preference.py), from 40 of them on.
 *
 * Publishing copies what is installed to a backup folder first and puts it back when it cannot
 * finish. The work files (several GB) are removed after a successful publish unless `--keep` is
 * given. */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { OwnWork } from '../../src/server/ownWork';
import { changedTrainingKeys, clearTrainingFailure, saveTrainingFailure, type TrainingKeys } from '../../src/server/trainingCheckpoint';
import { writeFileAtomic } from '../../src/server/safeFileWriter';
import { trainingLibrary } from '../../src/server/trainingStore';
import { DECISION, discardRun, installsByItself, lastingOptions, libraryFile, readOther, readRefused, readUnfinished, readWaiting, refusedFile, runBytes } from '../../src/server/mapAiRun';
import { cancellation, cannotStart, installTrainingLog, lockForTraining, persistent, readOptions, runPython, scriptDigest, sha256, StagedRun, TrainingCancelled } from './pipeline';
import { DATASET_VERSION, exportDataset, libraryJobs, measurePictures, type DatasetMeta } from './mapgen/export-dataset';
import { clearlyMost, comparisonLines, ENOUGH_MAPS, judgeAutoencoder, judgeNetworks, keepsLesson, testedModes, type EncoderReport, type Judgement, type LessonReport, type NetworkReport } from './mapgen/compare';
import { autoencoderRecipe, exportedKeys, readLineage, sameAutoencoder, testOnFewer, type Lineage } from './mapgen/lineage';
import { changeLesson, declineWaiting, finishInstall, installFrom, keepWaiting, lessonFile, LINEAGE_FILE, manifestOf, MODEL_FILES, noteTried, otherModel, publishModel, recoverInstall,
  restoreInterrupted, waitingDir } from './mapgen/publish';
import { exportPairs, type PairsMeta } from './mapgen/export-pairs';
import { drawSideBySide } from './mapgen/side-by-side';
import { excludedKeys, exclusionNote, installedEncoderPlan, learnedFromExcluded, leaveOut, nextLineage } from './mapgen/forget';
import { diskShort, exportInputs, tooFewMaps } from './mapgen/preflight';
import { pictureOpacity } from '../../src/server/mapAiExample';
import { barredArtwork } from '../../src/server/sceneryLabels';
import { fill, inEnglish } from '../../src/shared/i18n';
import { LEARNING_ADVICE, learningTrend } from '../../src/shared/mapgen/learning';
import { TRAINING_REASONS } from '../../src/shared/trainingReasons';
import { MAP_AI_LESSON_MAPS, MAP_AI_LESSONS, MAP_AI_MODES, MAP_AI_PAIRS, type LearningCurve, type MapAiCompared, type MapAiModelInfo, type MapAiPair, type MapAiRefused } from '../../src/shared/mapgen/api';

const STAGES=['export','autoencoder','encode','flow','objects','publish'] as const;
type Stage=typeof STAGES[number];

const valued=['--stop-after','--autoencoder-minutes','--flow-minutes','--objects-minutes','--focus','--focus-minutes'];
const answers=['--install','--decline','--swap'];
const given=process.argv.slice(2),accept=given.includes('--accept'),resume=given.includes('--resume');
/** What becomes of a finished model. Nothing is trained then. */
const answer=given.find(arg=>answers.includes(arg));
readOptions(given,['--fresh','--clean','--keep','--continue','--force','--resume','--accept','--beside',...answers],valued);
if(accept||resume||answer){
  // How it trains was settled when it began.
  const alone=accept?'--accept':answer??'--resume',allowed=alone==='--resume'?['--keep','--force','--stop-after']:[];
  const other=given.find(arg=>arg.startsWith('--')&&arg!==alone&&!allowed.includes(arg));
  if(other)cannotStart(other+' cannot be combined with '+alone+(answer?'.':': that training keeps the options it was begun with.'));
}
const home=path.resolve('data/generator');
const install=path.join(home,'mapgen');
fs.mkdirSync(install,{recursive:true});
// Before anything is read: what another training is working on is no unfinished one.
const lock=lockForTraining(home);
const waiting=readRefused(install),unfinished=readUnfinished(install),finished=readWaiting(install);
const args=accept&&waiting?waiting.args:resume&&unfinished?[...given,...unfinished.args]:given;
const flag=(name:string)=>{
  const at=args.indexOf(name);
  if(at<0)return;
  const value=args[at+1];
  if(!value||value.startsWith('--'))cannotStart('Missing value for '+name);
  return value;
};
const continued=args.includes('--continue');
const clean=args.includes('--clean');
if(clean&&continued)cannotStart('--clean starts every network from scratch and cannot be combined with --continue');
const focus=MAP_AI_LESSONS.find(of=>of===flag('--focus'));
if(!focus&&args.includes('--focus'))cannotStart('--focus takes one of the modes '+MAP_AI_MODES.join(', ')+', or corrections');
if(focus){
  const other=['--clean','--continue','--beside',...valued.slice(0,4)].find(arg=>args.includes(arg));
  if(other)cannotStart(other+' cannot be combined with --focus.');
}
const force=args.includes('--force');
const positional=args.filter((arg,i)=>!arg.startsWith('--')&&!valued.includes(args[i-1]));
const device=positional[0]??'auto';
if(!['auto','cpu','cuda'].includes(device))cannotStart('Expected auto, cpu or cuda');
const stopAfter=flag('--stop-after') as Stage|undefined;
if(stopAfter&&!STAGES.includes(stopAfter))cannotStart('Unknown stage. Expected one of '+STAGES.join(', '));
const wanted=(stage:Stage)=>!stopAfter||STAGES.indexOf(stage)<=STAGES.indexOf(stopAfter);
const minutes=(name:string,fallback:number)=>{
  const value=Number(flag(name)??fallback);
  if(!Number.isFinite(value)||value<=0||value>24*60)cannotStart('Invalid '+name);
  return value;
};
// How long the two other networks get is settled once it is known whether they train on. A
// mistyped time must not show up hours into the run, so it is read here already.
const budget={autoencoder:minutes('--autoencoder-minutes',60)};
minutes('--flow-minutes',360);
minutes('--objects-minutes',180);
const focusMinutes=minutes('--focus-minutes',20);
if(accept&&!waiting)cannotStart('No training of the Map AI waits for a decision.');
if(resume&&!unfinished)cannotStart('No unfinished training of the Map AI waits.');
if(!accept&&!resume&&!given.includes('--fresh')){
  if(waiting)cannotStart('A training whose first network came out worse than the installed one waits for your decision. '+
    '--accept goes on with it, --fresh throws it away and starts a new one.');
  if(unfinished)cannotStart('An unfinished training of the Map AI from '+unfinished.at.slice(0,10)+' waits. '+
    '--resume goes on with it, --fresh throws it away and starts a new one.');
}
if(answer==='--swap'?finished:!answer&&!accept&&!resume&&finished&&!given.includes('--beside'))
  cannotStart('A finished Map AI waits for your decision. --install takes it, --decline keeps the installed one.'+
    (answer||focus?'':' With --beside it waits until the new training is finished, and that one then takes its place.'));
if(answer&&(answer==='--swap'?!readOther(install):!finished))cannotStart(answer==='--swap'?'There is no other Map AI to put back.':'No finished Map AI waits.');

installTrainingLog(path.resolve('data/logs'),'map-ai');
if(answer){
  try {
    // The installed model is copied to a backup first, and one with a replaced or damaged file could not be.
    (answer==='--decline'?restoreInterrupted:recoverInstall)(install,line=>console.log(line));
    if(answer==='--decline')declineWaiting(install);
    else installFrom(install,answer==='--swap'?otherModel(install)!:waitingDir(install),line=>console.log(line));
    clearTrainingFailure(home,'mapai');
    console.log(answer==='--decline'?'The installed Map AI stays. The new one is kept beside it.':'The Map AI of '+manifestOf(install)?.created+' is installed. The one before it is kept beside it.');
  } catch(error) {
    console.error(error);
    saveTrainingFailure(home,'mapai',error);
    process.exitCode=1;
  } finally { lock.close(); }
  process.exit(process.exitCode??0);
}
await new OwnWork(path.resolve('data')).beforeTraining();
const signal=cancellation();
if(!accept&&!resume)discardRun(install);
const run=new StagedRun(path.join(install,'run'),true,signal);
const dataset=run.file('dataset'),latents=run.file('latents'),pairs=run.file('pairs');
/** Checkpoints of the two networks that read the latents. They are only valid for the latents
 * they were started on, so they go whenever the autoencoder or the latents are made anew. */
const dropLatentCheckpoints=()=>{
  for(const name of ['flow.ckpt','objects.ckpt'])if(fs.existsSync(run.file(name))){
    console.warn('The latents are made anew. What '+name+' has learned belongs to the earlier ones and is lost.');
    fs.rmSync(run.file(name));
  }
};

const progress=(stage:string,done=0,total=0)=>{
  console.log(stage,done,total);
  if(process.connected)process.send?.({stage,done,total});
};
const report=(name:string)=>(done:number,total:number,note:string)=>{
  console.log(name,done+'/'+total,note);
  if(name!=='encode')run.progress(done,total);
  if(process.connected)process.send?.({stage:'train',done,total,step:{name,done,total}});
};
const mapgen=(names:string[])=>scriptDigest(names.map(name=>'mapgen/'+name));
const readJson=<T>(file:string):T=>JSON.parse(fs.readFileSync(file,'utf8'));
const fileDigest=(file:string)=>createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const sameFile=(a:string,b:string)=>fs.existsSync(a)&&fs.existsSync(b)&&fileDigest(a)===fileDigest(b);
interface Installed extends MapAiModelInfo {
  version:1; digests?:Record<string,string>; reports?:Record<string,unknown>;
  /** Maps excluded by the owner at publish time that the model learned from (mapgen/forget.ts). */
  excludedLearned?:number;
  /** How long the objects network has learned, over all runs that trained it on. */
  objectsSeconds?:number;
  /** How many times the two long networks were trained on from an installed model. */
  continued?:number;
}
const installed=():Installed|undefined=>{
  try { const info=readJson<Installed>(path.join(install,'model.json')); return info.version===1?info:undefined; }
  catch { return undefined; }
};
const installedEncoder=path.join(install,'autoencoder.pt');

/** A finished model: what is written beside its networks when it is installed. `at`: when it was
 * trained, for the label snapshot. */
interface Ready { at:number; info:Installed; lineage:Lineage; labelKeys:Record<string,string> }
function installReady({at,info,lineage,labelKeys}:Ready) {
  // The three networks only work together. The installed set is backed up and checked, the new
  // files are copied next to the installed ones, the description goes while they change and comes
  // back last; older backups go only once the new set is checked (mapgen/publish.ts).
  publishModel({install,sources:Object.fromEntries(MODEL_FILES.map(name=>[name,run.file(name)])),
    lineage:Buffer.from(JSON.stringify(lineage)),info:{...info,created:new Date().toISOString()},log:line=>console.log(line)});
  console.log('Map AI published',JSON.stringify(info.scores));
  finishInstalled(at,labelKeys);
}
/** The label snapshot a model saw, to count what the owner changed since. */
const snapshotOf=(at:number,labelKeys:TrainingKeys)=>Buffer.from(JSON.stringify({trainedAt:at,keys:labelKeys}));
/** The model is where it belongs. What follows is tidying up: when it fails, the training has still
 * succeeded and must not be reported as failed. */
function tidyUp(last?:()=>void) {
  try {
    last?.();
    clearTrainingFailure(home,'mapai');
    fs.rmSync(refusedFile(install),{force:true});
    fs.rmSync(libraryFile(install),{force:true});
    if(!args.includes('--keep'))discardRun(install);
  } catch(error) {
    console.warn('The training has succeeded. Tidying up after it failed:',(error as Error).message);
  }
}
const finishInstalled=(at:number,labelKeys:TrainingKeys)=>tidyUp(()=>finishInstall(install,snapshotOf(at,labelKeys)));
/** Whether the networks of the run are the installed ones already: the program ended after it had installed them. */
const alreadyInstalled=()=>!!installed()&&MODEL_FILES.every(name=>sameFile(run.file(name),path.join(install,name)));
/** A new autoencoder that is worse than the installed one: the stage it came from, and the maps it
 * learned from. It waits in waiting.json. Once the owner took it, that file is accepted.json, and the
 * autoencoder is used whatever he has changed in the library since. */
interface Offered { digest:string; recipe:string; clean:boolean; encoder:string[] }
/** run/library.json: the library a training was begun with and the options it goes on with. */
interface Begun extends Pick<Awaited<ReturnType<typeof libraryJobs>>,'jobs'|'skipped'|'labelKeys'|'scanned'> {
  version:1; at:string; args:string[]; recipe:string; barred:string[];
}
/** Ends a run whose first network is worse than the installed one. */
class Refused extends Error {}
function refuse({worse,compared}:Judgement):never {
  const refused:MapAiRefused&{version:1;args:string[]}={version:1,at:new Date().toISOString(),worse,compared,args};
  writeFileAtomic(refusedFile(install),Buffer.from(JSON.stringify(refused)));
  throw new Refused('The first network of the new Map AI is worse than the installed one ('+worse.join(', ')+'). The training waits in '+
    'data/generator/mapgen/run: the administration panel or --accept goes on with it, the panel or --fresh throws it away.');
}

try {
  // An install that a killed process left without its description is no model. The last complete
  // one is put back before anything reads the install, so this run starts from it. A file that is
  // not the described one ends the run: a damaged network must not be trained on.
  recoverInstall(install,line=>console.log(line));
  /** The rest of this script is for another kind of training, or there is nothing left to do. */
  const end=():never=>{
    progress('ready');
    lock.close();
    process.exit(0);
  };
  if(resume&&alreadyInstalled()){
    console.log('The networks of this training are installed already. Only the tidying up is left.');
    finishInstalled(Date.parse(installed()!.created),unfinished!.labelKeys);
    end();
  }
  if(waiting){
    // Going on after the autoencoder is a decision that also holds when this run is cancelled and started again.
    if(accept&&fs.existsSync(run.file('waiting.json')))fs.renameSync(run.file('waiting.json'),run.file('accepted.json'));
    fs.rmSync(refusedFile(install),{force:true});
  }
  progress('scan');
  // Missing ratings are said at once, before Python is started
  trainingLibrary(home,[]);
  // Without Python, PyTorch or the chosen device every trainer fails, however often it is started again.
  if(wanted('autoencoder'))await runPython('mapgen/check.py',[device],{signal});
  let begun:Begun,today:TrainingKeys;
  if(resume){
    begun=readJson<Begun>(libraryFile(install));
    today=trainingLibrary(home,[]).keys;
    if(begun.recipe!==autoencoderRecipe())throw Error('This program reads maps in another way than the one that began this training, so it cannot go on. Discard it and start a new one.');
    console.log('Goes on with the training of '+begun.at+' and its library of that time. Maps whose rating, category or exclusion changed since: '+
      changedTrainingKeys(today,begun.labelKeys,'maps')+'. New ratings and maps count from the next training.');
  }else{
    const found=await libraryJobs(home);
    for(const note of found.notes)console.log(note);
    await measurePictures(home,found,(done,total)=>{
      if(signal.aborted)throw new TrainingCancelled();
      if(process.connected&&total)process.send?.({stage:'measure',done,total,step:{name:'pictures',done,total}});
    });
    if(focus==='corrections'){
      const {pairs:n,held}=await exportPairs({out:pairs,pairs:found.corrected,opacity:pictureOpacity(home),signal}),needed=process.env.SMS_REHEARSAL?4:MAP_AI_PAIRS;
      if(n<needed)throw Error(fill(TRAINING_REASONS.lessonFewPairs,{n,needed}));
      console.log('A lesson from '+n+' corrected drawings, of which '+held+' only test it.');
    }
    const {jobs,skipped,labelKeys,scanned}=found;
    today=labelKeys;
    begun={version:1,at:new Date().toISOString(),args:lastingOptions(args),recipe:autoencoderRecipe(),jobs,skipped,labelKeys,scanned,
      // Scenery pictures that stay out of generated maps: their props are not exported.
      barred:[...barredArtwork(home)].sort()};
  }
  const scanned=begun,barred=begun.barred;
  const room=wanted('autoencoder')&&diskShort(install,begun.jobs.length,runBytes(install));
  if(room)throw Error(room);
  /** The digest of a stage. A training that goes on keeps the one the stage was begun with: a new version of
   * this program or a new picture must not cost the hours that are in it. */
  const stageDigest=(stage:Stage|'pairs'|'lesson',digest:string,goOn=resume)=>goOn?run.begun(stage)??digest:digest;
  // What the pictures depend on.
  const rasterCode=scriptDigest(['../../src/shared/mapgen/raster.ts','../../src/shared/mapgen/sceneryPlanes.ts',
    '../../src/shared/mapgen/texturePlanes.ts','../../src/shared/mapgen/datasetPlanes.ts','../../src/shared/pmsParser.ts','mapgen/export-map.ts','mapgen/export-dataset.ts','scenery-observe.ts']);
  const common=mapgen(['data.py','steps.py'])+scriptDigest(['gpu_budget.py']);

  // The autoencoder learns what Soldat terrain looks like, not which maps there are. An installed
  // one of the same version (mapgen/lineage.ts), whatever device trained it, is kept while most of
  // the library is still what it learned from, so that adding, removing or rating maps does not
  // cost an hour and the other two networks can be trained on. The split of the installed model stays with it: a map that a
  // network learned from never becomes a map it is tested on.
  // A clean training keeps none of it: nothing the installed model learned decides anything here.
  const current=installed(),lineage=readLineage(install);
  const usable=!!current&&sameAutoencoder(current.digests?.autoencoder)&&!!current.reports?.autoencoder&&fs.existsSync(installedEncoder);
  const {sticky,keepEncoder}=installedEncoderPlan(scanned.jobs,lineage,{clean,usable});
  // Maps excluded since the installed model learned from them: say first whether this run keeps
  // what they taught it.
  const excluded=excludedKeys(today);
  // Extra lessons end with the shared network they were given to.
  const fromExcluded=learnedFromExcluded(lineage&&{...lineage,lessons:focus&&lineage.lessons},excluded);
  const note=exclusionNote(fromExcluded,{clean,keepEncoder,continued});
  if(note)console.log(note);
  if(focus&&!keepEncoder)throw Error(TRAINING_REASONS.lessonNeedsModel);
  if(clean)console.log('Clean training: every network starts from scratch on today\'s library, with a new split, new latent scale and a new lineage.');
  // The objects network is only read after the hours of the map network.
  const starts=['flow.pt','objects.pt'].map(name=>path.join(install,name)).filter(file=>fs.existsSync(file));
  if((continued&&keepEncoder&&starts.length===2||focus)&&wanted('flow'))await runPython('mapgen/check.py',[device,...starts.slice(0,focus?1:2)],{signal});
  // The networks are tested on one map in twenty and learn from the rest (lineage.ts).
  const split=testOnFewer(keepEncoder?sticky!.jobs:scanned.jobs);
  const library={...scanned,jobs:split.jobs};
  if(split.released)console.log(split.released+' maps of held-out families are learned from now: the Map AI is tested on one map in twenty.');
  if(focus&&focus!=='corrections'){
    // The few maps of a rehearsal leave a handful of each mode for the test.
    const n=split.jobs.filter(job=>job.holdout&&job.mode===focus).length,needed=process.env.SMS_REHEARSAL?3:MAP_AI_LESSON_MAPS;
    if(n<needed)throw Error(fill(TRAINING_REASONS.lessonFewMaps,{n,needed}));
  }
  if(keepEncoder){
    if(sticky!.moved)console.log(sticky!.moved+' maps keep the side of the split they had for the installed Map AI.');
  }else if(current)console.log('The installed autoencoder is trained again: '+
    (clean?'this is a clean training.':!usable?'it is of another version, or its file is missing.':
      !lineage?'what it learned from is not on record.':'the library changed too much since it was trained.'));

  // What only the labels change, and which families are held out. The autoencoder must not have
  // seen those either.
  const mapsDigest=sha256(String(DATASET_VERSION),rasterCode,JSON.stringify(library.jobs.map(j=>[j.key,j.name]).sort()));
  if(barred.length)console.log(barred.length+' scenery pictures are kept out of the Map AI by your reviews and the descriptions of the pictures.');
  const labelsDigest=sha256(JSON.stringify(library.jobs.map(j=>[j.key,j.mode,j.stars,j.weight,j.holdout]).sort()),JSON.stringify(barred));
  const splitDigest=sha256(JSON.stringify(library.jobs.map(j=>[j.key,j.holdout]).sort()));
  // The exporter also reads the picture measurements of the visual scan (how opaque each picture is
  // and its opaque box) and measures props with propPose.ts and surface.ts. A new scan or a change
  // there makes another export. They stay out of mapsDigest on purpose: the autoencoder stage
  // depends on that, and a new scan must lead to new latents, not to a new autoencoder.
  const exportDigest=stageDigest('export',sha256(mapsDigest,labelsDigest,exportInputs(home)));

  // An export whose plane files are gone is not finished, whatever the journal says.
  try {
    const kept=readJson<DatasetMeta>(path.join(dataset,'meta.json'));
    if(!Array.from({length:kept.shards},(_,i)=>path.join(dataset,'rasters-'+i+'.bin')).every(file=>fs.existsSync(file))){
      fs.rmSync(path.join(dataset,'meta.json'),{force:true});
    }
  } catch { /* No export yet. */ }
  await run.stage('export',exportDigest,['dataset/meta.json','dataset/maps.jsonl'],async()=>{
    let meta:DatasetMeta;
    writeFileAtomic(libraryFile(install),Buffer.from(JSON.stringify(begun)));
    try { meta=await exportDataset({out:dataset,library,barred,signal,progress:(done,total)=>progress('measure',done,total)}); }
    catch(error) {
      // The exporter reports a cancel as an ordinary error. It is no failed training.
      if(signal.aborted)throw new TrainingCancelled();
      throw error;
    }
    console.log('Dataset',JSON.stringify({maps:meta.maps,skipped:meta.skipped,byMode:meta.byMode,rated:meta.rated,heldOut:meta.heldOut}));
  });
  const meta=readJson<DatasetMeta>(path.join(dataset,'meta.json'));
  // The objects network, the last of the three, refuses fewer maps than this (train_objects.py).
  // The export already tells whether it can be met: better now than after hours of the others.
  if(wanted('objects')&&!focus){
    const short=tooFewMaps(meta);
    if(short){
      discardRun(install);
      throw Error(short);
    }
  }
  if(resume){
    const taken=await leaveOut(dataset,excluded);
    if(taken)console.log(taken+' maps you excluded since this training began are left out of what it still learns from.');
    const less=focus==='corrections'?await leaveOut(pairs,excluded)/2:0;
    if(less)console.log(less+' corrected drawings whose maps you excluded since are left out as well.');
  }
  progress('train',meta.maps,library.scanned);

  // In the workspace a finished stage counts only for the very same maps, split and trainer.
  // A clean training must not take an autoencoder that an ordinary run put into the workspace (a
  // copy of the installed one has the same digest otherwise), nor anything made from it.
  const offer=!keepEncoder&&fs.existsSync(run.file('accepted.json'))?readJson<Offered>(run.file('accepted.json')):undefined;
  const taken=offer&&offer.digest===run.record('autoencoder')?.digest&&offer.recipe===autoencoderRecipe()&&offer.clean===clean?offer:undefined;
  const autoencoderDigest=taken?.digest??stageDigest('autoencoder',sha256(autoencoderRecipe(),String(budget.autoencoder),mapsDigest,splitDigest,common,
    mapgen(['autoencoder.py','train_autoencoder.py']),...(clean?['clean']:[])));
  // While the installed autoencoder is kept it is the one to use. A copy in the workspace that is
  // not that very file (an earlier run's, or from before its decoder was polished) must not win
  // over it: without the copy the stage runs again and takes the installed one.
  if(keepEncoder&&wanted('autoencoder')&&fs.existsSync(run.file('autoencoder.pt'))&&!sameFile(run.file('autoencoder.pt'),installedEncoder)){
    fs.rmSync(run.file('autoencoder.pt'));
  }
  // Another autoencoder than the one this training had makes other latents: what follows starts anew.
  const goOn=wanted('autoencoder')&&await run.stage('autoencoder',autoencoderDigest,['autoencoder.pt','autoencoder.json'],async()=>{
    if(keepEncoder){
      fs.copyFileSync(installedEncoder,run.file('autoencoder.pt'));
      fs.writeFileSync(run.file('autoencoder.json'),JSON.stringify(current!.reports!.autoencoder));
      return 'kept the installed autoencoder';
    }
    dropLatentCheckpoints();
    await persistent('autoencoder trainer',()=>runPython('mapgen/train_autoencoder.py',[dataset,run.file('autoencoder.pt'),device,
      '--minutes',String(budget.autoencoder),'--checkpoint',run.file('autoencoder.ckpt'),'--fingerprint',autoencoderDigest,
      '--sheet',run.file('autoencoder.png'),...(usable&&lineage?['--compare',installedEncoder,'--lineage',path.join(install,LINEAGE_FILE)]:[])],
      {signal,progress:report('autoencoder'),timeoutMs:(budget.autoencoder+30)*60_000}),{signal,checkpoint:run.file('autoencoder.ckpt')});
    fs.rmSync(run.file('autoencoder.ckpt'),{force:true});
  },true);
  // Better known now than after seven more hours of the networks that read it.
  let compared:MapAiCompared={};
  if(wanted('autoencoder')&&!keepEncoder){
    const trained=readJson<EncoderReport>(run.file('autoencoder.json')),judged=judgeAutoencoder(trained);
    compared=judged.compared;
    comparisonLines(compared).forEach(line=>console.log(line));
    if(trained.compared&&trained.compared.maps<ENOUGH_MAPS)console.warn('Only '+trained.compared.maps+' held-out maps are new to the installed autoencoder: too few to say which one is better.');
    if(judged.worse.length&&!force&&!taken){
      const offered:Offered={digest:autoencoderDigest,recipe:autoencoderRecipe(),clean,encoder:(await exportedKeys(dataset)).training};
      writeFileAtomic(run.file('waiting.json'),Buffer.from(JSON.stringify(offered)));
      refuse(judged);
    }
  }

  // The rows of the export are part of what the latents are: a second export with other rows must
  // never be read against latents of the first. So are the weights of the autoencoder, and not
  // only the recipe that made them: trained again from the same recipe it draws other crops and
  // comes out different, and everything after it has to follow.
  const encoderWeights=fs.existsSync(run.file('autoencoder.pt'))?fileDigest(run.file('autoencoder.pt')):'';
  // While the autoencoder is kept, the latents keep the scale the installed networks read them in.
  // Measured again over a changed library it would shift, and a network that trains on would start
  // from numbers that mean something slightly different.
  const scale=keepEncoder?JSON.stringify([lineage!.mean,lineage!.std,lineage!.empty]):'';
  const encodeDigest=stageDigest('encode',sha256(exportDigest,meta.identity,autoencoderDigest,encoderWeights,scale,mapgen(['latents.py'])),resume&&goOn);
  // The terrain signatures are read at the very end of the map network's training: without them
  // the encoding is not complete.
  if(wanted('encode'))await run.stage('encode',encodeDigest,['latents/latents.bin','latents/latents.json','latents/signatures.npy'],async()=>{
    // Tokens and checkpoints of an earlier encoding describe other latents.
    for(const name of ['objects.bin','objects.json'])fs.rmSync(path.join(latents,name),{force:true});
    dropLatentCheckpoints();
    await persistent('encoder',()=>runPython('mapgen/latents.py',[dataset,run.file('autoencoder.pt'),latents,device,
      ...(keepEncoder?['--stats',path.join(install,LINEAGE_FILE)]:[])],{signal,progress:report('encode')}),{signal});
  },true);

  // Training on: the installed networks are where the new ones start. They read the latents of
  // the installed autoencoder and of no other.
  const fits=keepEncoder&&sameFile(run.file('autoencoder.pt'),installedEncoder);
  if(continued&&!fits)console.log(current?
    'The installed networks cannot be trained on, because their autoencoder is not kept. This run is a full training: both start from scratch and get the full time.':
    'No Map AI is installed yet. This run is a full training.');
  const startFrom=(name:string)=>{
    const file=path.join(install,name);
    return continued&&fits&&fs.existsSync(file)?file:undefined;
  };
  /** What a stage that trains on depends on besides its usual inputs: the very weights it starts from. */
  const startDigest=(file:string|undefined)=>file?['continue',sha256(fs.readFileSync(file))]:[];
  if(focus==='corrections'&&wanted('flow')){
    const {identity}=readJson<PairsMeta>(path.join(pairs,'meta.json'));
    await run.stage('pairs',stageDigest('pairs',sha256(encodeDigest,identity),resume&&goOn),['pairs/latents/latents.bin','pairs/latents/latents.json'],async()=>{
      await persistent('encoder',()=>runPython('mapgen/latents.py',[pairs,run.file('autoencoder.pt'),path.join(pairs,'latents'),device,'--stats',path.join(install,LINEAGE_FILE)],{signal}),{signal});
    },true);
  }
  if(focus&&wanted('flow')){
    const start=path.join(install,'flow.pt'),before=current!.lessons?.[focus]&&path.join(install,lessonFile(focus));
    const lessonDigest=stageDigest('lesson',sha256(encodeDigest,focus,String(focusMinutes),common,mapgen(['flow.py','train_flow.py',...(focus==='corrections'?['preference.py']:[])]),run.record('pairs')?.digest??'',...startDigest(start),...startDigest(before)),resume&&goOn);
    await run.stage('lesson',lessonDigest,['lesson.pt','lesson.json'],async()=>{
      await persistent('extra lessons',()=>runPython('mapgen/train_flow.py',[dataset,latents,run.file('lesson.pt'),device,...(focus==='corrections'?['--pairs',pairs,path.join(pairs,'latents')]:['--focus',focus]),
        '--minutes',String(focusMinutes),'--checkpoint',run.file('lesson.ckpt'),'--fingerprint',lessonDigest,'--init',start,...(before?['--lesson',before]:[])],
        {signal,progress:report('lesson'),timeoutMs:(focusMinutes+45)*60_000}),{signal,checkpoint:run.file('lesson.ckpt')});
      fs.rmSync(run.file('lesson.ckpt'),{force:true});
    },true);
    const judged=readJson<{lesson:LessonReport}>(run.file('lesson.json')).lesson,{maps,shared,now}=judged,about={at:new Date().toISOString(),maps,shared,now};
    if(signal.aborted)throw new TrainingCancelled();
    if(keepsLesson(judged)){
      const known=new Set(lineage!.networks),finished=focus==='corrections'?readJson<PairsMeta>(path.join(pairs,'meta.json')).finished:[];
      changeLesson(install,focus,{weights:run.file('lesson.pt'),about,learned:[...(await exportedKeys(dataset)).training,...finished].filter(key=>!known.has(key))});
    }else noteTried(install,focus,about);
    console.log('Extra lessons in '+focus+': '+shared.toFixed(4)+' → '+now.toFixed(4)+' on '+maps+' held-out maps'+
      (judged.others?', '+judged.better+' of them better, '+clearlyMost(maps)+' needed; on ordinary maps '+judged.others.shared.toFixed(4)+' → '+judged.others.now.toFixed(4):'')+'. '+
      (keepsLesson(judged)?'The Map AI draws '+(focus==='corrections'?'every mode without lessons of its own':'this mode')+' with them from now on.':'They brought too little and are not used.'));
    tidyUp();
  }
  if(focus)end();
  const flowStart=startFrom('flow.pt'),objectsStart=startFrom('objects.pt');
  /** The installed network a new one starts from or is compared with, scored on today's held-out maps. */
  const earlier=(name:string)=>{
    const file=path.join(install,name);
    return !fits||!fs.existsSync(file)?[]:[continued?'--init':'--compare',file];
  };
  // A map network that trains on needs less time than one that starts from nothing. The objects
  // network gains most from more: its held-out loss fell from 1.373 to 1.333 in the third hour of its
  // training, the map network's by 0.002 in its last one. From nothing it gets three hours, and no
  // less than the installed one has had, up to the six of the map network: with less it could only lose.
  const learned=(current?.objectsSeconds??(current?.reports?.objects as {seconds?:number}|undefined)?.seconds??0)/60;
  const flowMinutes=minutes('--flow-minutes',flowStart?150:360),
    objectsMinutes=minutes('--objects-minutes',objectsStart?60:Math.min(360,Math.max(180,Math.round(learned))));
  const flowDigest=stageDigest('flow',sha256(encodeDigest,String(flowMinutes),common,mapgen(['flow.py','train_flow.py','palette.py']),...startDigest(flowStart)),resume&&goOn);
  if(wanted('flow'))await run.stage('flow',flowDigest,['flow.pt','flow.json'],async()=>{
    await persistent('map network trainer',()=>runPython('mapgen/train_flow.py',[dataset,latents,run.file('flow.pt'),device,
      '--minutes',String(flowMinutes),'--checkpoint',run.file('flow.ckpt'),'--fingerprint',flowDigest,...earlier('flow.pt')],
      {signal,progress:report('flow'),timeoutMs:(flowMinutes+45)*60_000}),{signal,checkpoint:run.file('flow.ckpt')});
    fs.rmSync(run.file('flow.ckpt'),{force:true});
  },true);

  const objectsDigest=stageDigest('objects',sha256(encodeDigest,String(objectsMinutes),common,mapgen(['flow.py','objects.py','train_objects.py']),
    ...startDigest(objectsStart)),resume&&goOn);
  if(wanted('objects'))await run.stage('objects',objectsDigest,['objects.pt','objects.json'],async()=>{
    await persistent('objects network trainer',()=>runPython('mapgen/train_objects.py',[dataset,latents,run.file('objects.pt'),device,
      '--minutes',String(objectsMinutes),'--checkpoint',run.file('objects.ckpt'),'--fingerprint',objectsDigest,
      ...earlier('objects.pt')],{signal,progress:report('objects'),timeoutMs:(objectsMinutes+45)*60_000}),{signal,checkpoint:run.file('objects.ckpt')});
    fs.rmSync(run.file('objects.ckpt'),{force:true});
  },true);

  if(wanted('publish')){
    type Scores={kind:number;edge:number;iou:number;colour:number};
    const autoencoder=readJson<{heldOutScores:Scores;seconds:number;hardware:string}>(run.file('autoencoder.json'));
    type Trained=NetworkReport&{heldOutLoss:number;seconds:number;perMode?:Record<string,{loss:number;maps:number}>;curve?:LearningCurve};
    const flow=readJson<Trained&{steps:number;params:number}>(run.file('flow.json'));
    const objects=readJson<Trained&{pictures:number;textures:number}>(run.file('objects.json'));
    const previous=installed();
    const sameEncoder=!!previous&&sameFile(run.file('autoencoder.pt'),installedEncoder);
    // The three networks only make sense together. A new autoencoder changes what the other two
    // read, so the trainers can only compare them while the autoencoder is the same.
    const judged=judgeNetworks(flow,objects);
    comparisonLines(judged.compared).forEach(line=>console.log(line));
    compared={...compared,...judged.compared};
    const curves={terrain:flow.curve,scenery:objects.curve};
    for(const [part,curve] of Object.entries(curves)){
      const trend=learningTrend(curve),percent=(share:number)=>(100*share).toFixed(1)+' %';
      if(trend)console.log('The '+part+' network: '+inEnglish(LEARNING_ADVICE[trend.verdict],{unknown:percent(trend.unknown),known:percent(trend.known)}));
    }

    // What the networks learned from: the held-out families are not among it.
    const modes:MapAiModelInfo['modes']={};
    for(const [mode,maps] of Object.entries(meta.train.byMode))(modes as Record<string,{maps:number;liked:number}>)[mode]=
      {maps,liked:meta.train.likedByMode[mode]??0};
    // A run that trained on adds its hours to those of the model it started from.
    const earlier=flow.continued?previous:undefined;
    const seconds=earlier?(earlier.hours??0)*3600+flow.seconds+objects.seconds:autoencoder.seconds+flow.seconds+objects.seconds;
    const info:Installed={version:1,created:new Date().toISOString(),modes,maps:meta.train.maps,rated:meta.train.rated,
      hardware:autoencoder.hardware,hours:Math.round(seconds/360)/10,...(earlier?{continued:(earlier.continued??0)+1}:{}),
      pictures:objects.pictures,textures:objects.textures,
      scores:{kind:autoencoder.heldOutScores.kind,edge:autoencoder.heldOutScores.edge,overlap:autoencoder.heldOutScores.iou,
        colour:autoencoder.heldOutScores.colour,flow:flow.heldOutLoss,objects:objects.heldOutLoss},
      tested:testedModes(flow,objects),curves,...(Object.keys(compared).length?{compared}:{}),objectsSeconds:objects.seconds+(objects.continued?learned*60:0),
      digests:{maps:mapsDigest,labels:labelsDigest,autoencoder:autoencoderRecipe(),flow:flowDigest,objects:objectsDigest},
      reports:{autoencoder,flow,objects,stages:run.summary()}};
    // What this model learned from and is tested on, for the next training (mapgen/lineage.ts).
    const rows=await exportedKeys(dataset);
    const scaleNow=readJson<{mean:number[];std:number[];empty:number[]}>(path.join(latents,'latents.json'));
    // The last moment to stop: from here on files of the installed model are replaced.
    if(signal.aborted)throw new TrainingCancelled();
    // A clean training starts the record anew: no key of the installed model carries over.
    const next=nextLineage(lineage,rows,scaleNow,{clean,sameEncoder,continued:!!(flow.continued||objects.continued)});
    if(taken)next.encoder=taken.encoder;
    // How many maps excluded today the new model still holds something of (0 after a clean training).
    info.excludedLearned=learnedFromExcluded(next,excluded).maps;
    if(info.excludedLearned)console.log(info.excludedLearned+' maps the new Map AI learned from are excluded now; only a clean training (--clean) forgets them.');
    const ready:Ready={at:Date.now(),info,lineage:next,labelKeys:library.labelKeys};
    if(!previous||force||!judged.worse.length&&installsByItself(home))installReady(ready);
    else{
      const question=run.file('question'),drawings=sha256(fileDigest(run.file('flow.pt')),fileDigest(run.file('objects.pt')),previous.created);
      // What was drawn before the training was stopped here counts, as long as it is of these two models.
      if(run.begun('drawings')!==drawings)fs.rmSync(question,{recursive:true,force:true});
      await run.stage('drawings',drawings,['question/'+DECISION],async()=>{
        let pairs:MapAiPair[]=[];
        try {
          pairs=await drawSideBySide({home,device,old:install,fresh:run.dir,out:question,jobs:library.jobs,excluded,barred:new Set(barred),maps:meta.train.byMode,signal,
            progress:(done,total)=>report('drawings')(done,total,'')});
        } catch(error) {
          if(signal.aborted)throw new TrainingCancelled();
          console.warn('There are no drawings to compare the two models by:',(error as Error).message);
        }
        fs.mkdirSync(question,{recursive:true});
        writeFileAtomic(path.join(question,DECISION),Buffer.from(JSON.stringify({worse:judged.worse,pairs})));
      },true);
      if(signal.aborted)throw new TrainingCancelled();
      keepWaiting(install,{sources:Object.fromEntries(MODEL_FILES.map(name=>[name,run.file(name)])),lineage:Buffer.from(JSON.stringify(next)),info,
        snapshot:snapshotOf(ready.at,library.labelKeys),question});
      console.log('The new Map AI is finished and waits beside the installed one'+(judged.worse.length?', which tested better ('+judged.worse.join(', ')+')':'')+
        '. The administration panel shows drawings of both; there or with --install or --decline you decide.');
      tidyUp();
    }
  }
  progress('ready',meta.maps,library.scanned);
} catch(error) {
  // Before its export is finished a training holds nothing to go on with.
  const kept=!!run.record('export')||!!readUnfinished(install)||!!readRefused(install);
  if(!kept)try { discardRun(install); } catch { /* The next start removes it. */ }
  if(error instanceof TrainingCancelled){
    console.log('Training cancelled.'+(kept?' The administration panel or --resume goes on with it.':''));
    process.exitCode=2;
  }else if(error instanceof Refused){
    console.log(error.message);
    clearTrainingFailure(home,'mapai');
    process.exitCode=4;
  }else{
    console.error('Map AI training failed. The installed model is the one from before this run.',error);
    saveTrainingFailure(home,'mapai',error);
    process.exitCode=1;
  }
} finally {
  lock.close();
}
process.exit(process.exitCode??0);
