import fs from 'node:fs';
import path from 'node:path';
import { cancellation, cannotStart, installTrainingLog, lockForTraining, readOptions, runPython, scriptDigest, sha256, StagedRun, TrainingCancelled } from './pipeline';
import { prepareVisualDataset } from './visual-dataset';
import { measureMates } from './visual-mates';
import type { VisualModel } from '../../src/shared/visualModel';
import { publishVisual, readVisual } from '../../src/server/visualService';
import { readSceneryLabels } from '../../src/server/sceneryLabels';
import { OwnWork } from '../../src/server/ownWork';
import { excludedFiles, readTrainingCheckpoint, saveTrainingCheckpoint } from '../../src/server/trainingCheckpoint';
import { mapTrainingKeys } from '../../src/server/trainingStore';
import { checkEvaluation } from '../../src/server/trainingResults';

const device=readOptions(process.argv.slice(2),['--fresh'])[0]??'auto';
if(!['cuda','auto','cpu','expand'].includes(device))cannotStart('Expected auto, cuda, cpu or expand');
const dir=path.resolve('data/generator');
const cache=path.join(dir,'visual-cache');
fs.mkdirSync(cache,{recursive:true});
installTrainingLog(path.resolve('data/logs'),'scenery');
const lock=lockForTraining(dir);
await new OwnWork(path.resolve('data')).beforeTraining();
const signal=cancellation();
const stages=new StagedRun(path.join(cache,'training-run'),!process.argv.includes('--fresh'),signal);
const output=stages.file('model.json'),additional=stages.file('extra.json'),feedback=stages.file('feedback.json');
const base=stages.file(device==='expand'?'active.json':'base.json');
const files=['base.json','active.json','model.json','extra.json','feedback.json'];
const fingerprint=(file:string)=>fs.existsSync(file)?sha256(fs.readFileSync(file)):'missing';
function run(script:string,args:string[]){
  return runPython(script,[cache,...args],{signal,progress:(done,total)=>{
    if(process.connected)process.send?.({stage:'train',done,total});
  }});
}
try{
  await runPython('mapgen/check.py',[device==='expand'?'auto':device],{signal});
  const examples=[...readSceneryLabels(dir).rows.values()].filter(row=>!row.review.guessed);
  const excluded=excludedFiles(mapTrainingKeys(dir));
  const trainingKeys=device==='expand'?undefined:Object.fromEntries(examples.map(row=>[row.name,row.fingerprint]));
  if(device==='expand'){
    const active=readVisual(dir);
    if(!active)throw Error('Train the visual model first');
    fs.writeFileSync(base,JSON.stringify({...active,items:active.items.filter(a=>a.origin!=='semantic'),extra:undefined}));
  }else{
    const stats=await prepareVisualDataset(cache,(done,total)=>{
      if(signal.aborted)throw new TrainingCancelled();
      if(process.connected)process.send?.({stage:'measure',done,total});
    });
    if(process.connected)process.send?.({stage:'train',done:stats.props,total:stats.props});
    const digest=sha256(device,scriptDigest(['visual_model.py','visual_catalog.py','semantic_vision.py','fetch_siglip.py']),
      ...['maps.jsonl','assets.json','dataset.json'].map(name=>fingerprint(path.join(cache,name))),
      fingerprint(path.join(dir,'siglip/config.json')),process.env.SMS_REENCODE_IMAGES??'');
    await stages.stage('visual',digest,['base.json'],()=>run('visual_model.py',[stages.file('base.json'),device]),true);
  }
  // Catalogue expansion modifies both files. Never alter the cached base fit.
  const catalogDigest=sha256(fingerprint(base),fingerprint(path.join(cache,'assets.json')),
    fingerprint(path.join(dir,'scenery-descriptions/descriptions.jsonl')),
    scriptDigest(['visual_expansion.py','visual_expansion.tsv','semantic_catalog.py','scenery_descriptions.py','reviewed_scenery.tsv']));
  await stages.stage('catalog',catalogDigest,['model.json','extra.json'],async()=>{
    fs.copyFileSync(base,output);
    await run('visual_expansion.py',[output,additional]);
    if(JSON.parse(fs.readFileSync(output,'utf8')).report.semantic)await run('semantic_catalog.py',[output,additional]);
  });
  const model:VisualModel=JSON.parse(fs.readFileSync(output,'utf8'));
  const extra:VisualModel['items']=JSON.parse(fs.readFileSync(additional,'utf8'));
  if(!extra.length&&device==='expand')throw Error('No matching additional scenery. Existing model kept.');
  const serialized=JSON.stringify(examples);
  await stages.stage('feedback',sha256(catalogDigest,serialized,scriptDigest(['scenery_learning.py','scenery_recognition.py'])),
    ['feedback.json'],async()=>{
      fs.writeFileSync(feedback,serialized);
      await run('scenery_learning.py',[output,additional,feedback]);
    });
  const learned=JSON.parse(fs.readFileSync(feedback,'utf8'));
  const evaluation=checkEvaluation('scenery',learned.evaluation);
  const prior=readTrainingCheckpoint(dir,'scenery').keys;
  const topics=examples.flatMap(row=>row.fingerprint!==prior[row.name]?[row.review.label]:[]);
  model.lessons=learned.lessons;
  model.report.reviewedScenery=learned.report.reviewed;
  model.report.learnedScenery=learned.lessons.length;
  const mates=await measureMates(cache,{...model,extra});
  const scenery=model.items.concat(extra).filter(item=>item.roles);
  for(const item of scenery){
    item.suggestion=Object.hasOwn(learned.suggestions??{},item.name)?learned.suggestions[item.name]:undefined;
    item.mates=mates[item.name];
  }
  model.report.expanded=extra.length;
  model.report.linked=scenery.filter(a=>a.mates).length;
  if(signal.aborted)throw new TrainingCancelled();
  publishVisual(dir,{...model,extra});
  if(trainingKeys)saveTrainingCheckpoint(dir,'scenery',trainingKeys,Date.now(),{
    evaluation,used:scenery.length,topics,transfers:learned.lessons.length,
  },excluded);
  console.log('Visual model saved');
  stages.clear(files);
}catch(error){
  if(!(error instanceof TrainingCancelled))throw error;
  console.log('Visual training cancelled. Completed stages kept.');
  process.exitCode=2;
}finally{
  lock.close();
  if(process.connected)process.disconnect?.();
}
