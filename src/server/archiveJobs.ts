import express from 'express';
import { fork, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MAP_VERSIONS_REPORT, type ArchiveCleanerJob } from '../shared/archiveCleanerTypes';
import {writeArchiveGameZip} from './archiveGameZip';
import {FIRST_NAMES} from './firstNames';
import {EXCLUDED_COPIES,type LeftOutRequest} from './leftOutMaps';
import { diskPathKey, isInside } from './diskPath';
import { TSX_ARGS } from './platform';

const idPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const OUTPUT_GONE='The exported folder was moved or deleted.';
/** Jobs that write the same clean copy: the last finished one gives the next one its names */
const choices = (job:ArchiveCleanerJob) => JSON.stringify([diskPathKey(job.source),job.includeLoose,job.includeArchives,
  !!job.includeMissing,!!job.includeInstalledMaps,!!job.portableAssetNames,!!job.shortMapNames]);
const processing = (job:ArchiveCleanerJob) => job.status==='scanning'||job.status==='exporting';
export function createArchiveJobs(cache:string,exportsDir:string,soldatRoot:()=>string,
  addLibrarySource?:(mapsPath:string,job:ArchiveCleanerJob)=>Promise<string>,
  leftOutMaps?:()=>Promise<LeftOutRequest>,
  /** File keys of excluded maps and of the new files they become */
  excludeCopies?:(copies:[string,string][])=>void,
  /** The names maps had before the clean archive cut them, by file key */
  rememberNames?:(names:Record<string,string>)=>void) {
  const router=express.Router();
  let current:ArchiveCleanerJob|null=null, child:ChildProcess|null=null, loaded=false;
  function dir(id:string) { return path.join(cache,id); }
  /** What the window gets: the exported folder is looked for each time, because the user may move it. */
  function shown(job:ArchiveCleanerJob):ArchiveCleanerJob {
    if(job.status!=='complete')return job;
    const {outputPath:_written,...rest}=job,folder=path.join(exportsDir,job.id);
    return fs.existsSync(path.join(folder,'maps'))
      ? {...rest,outputPath:folder,versionsReport:fs.existsSync(path.join(folder,'report',MAP_VERSIONS_REPORT))}
      : {...rest,outputMissing:true};
  }
  /** A report from the exported folder, or the same file in the working folder of the job */
  function reportFile(job:ArchiveCleanerJob,name:string) {
    return [path.join(exportsDir,job.id,'report',name),path.join(dir(job.id),'work',name)].find(file=>fs.existsSync(file));
  }
  function persist(job:ArchiveCleanerJob) {
    const file=path.join(dir(job.id),'job.json');
    fs.writeFileSync(file+'.tmp',JSON.stringify(job)); fs.renameSync(file+'.tmp',file);
  }
  /** For worker events and startup: a full disk or a scanner holding job.json must not take the server down */
  function persistQuietly(job:ArchiveCleanerJob) {
    try{persist(job);}
    catch(err){console.error('[Soldat Map Studio] Could not save the archive job state:',err);}
  }
  function read(id:string) {
    if(!idPattern.test(id))return null;
    if(current?.id===id)return current;
    try {return JSON.parse(fs.readFileSync(path.join(dir(id),'job.json'),'utf8')) as ArchiveCleanerJob;} catch{return null;}
  }
  function initialise(){
    if(loaded)return;
    loaded=true;
    try{current=read(fs.readFileSync(path.join(cache,'current'),'utf8').trim());}catch{/* first use */}
    if(current&&processing(current)){
      // A completed export is atomically published before its worker reports completion.
      const target=path.join(exportsDir,current.id);
      if(current.status==='exporting' && fs.existsSync(path.join(target,'report','plan.json'))){
        current.status='complete';current.outputPath=target;
      }else{
        current.error='Previous operation was interrupted. You can retry.';
        current.status=current.status==='exporting'?'ready':'failed';
      }
      persistQuietly(current);
    }
    void releaseStaleStorage();
  }
  /**
   * A worker stopped together with the app leaves its working files behind: remove those of every job that
   * cannot be exported again (an interrupted export stays 'ready' and keeps them) and drop half-written export folders.
   */
  async function releaseStaleStorage() {
    try{
      for(const id of await fs.promises.readdir(cache)){
        const job=idPattern.test(id)?read(id):null;
        if(job && ['complete','cancelled','failed'].includes(job.status)) await release(job);
      }
    }catch{/* No jobs yet */}
    try{
      for(const name of await fs.promises.readdir(exportsDir)){
        if(name.startsWith('.soldat-clean-')) await fs.promises.rm(path.join(exportsDir,name),{recursive:true,force:true,maxRetries:3});
      }
    }catch{/* No exports yet */}
  }
  /** Removes a part of the working folder of a job, or without a part all of it */
  async function clear(id:string,...part:string[]) {
    // Only our UUID-owned staging store, never a path from source metadata.
    if(!idPattern.test(id))return;
    try{
      const expected=path.join(await fs.promises.realpath(cache),id,...part);
      if(await fs.promises.realpath(expected)===expected) await fs.promises.rm(expected,{recursive:true,force:true,maxRetries:3});
    }catch{/* Absent or still open. Its source files are independent. */}
  }
  /** A finished export needs only its plan and its reports, a job that failed or was cancelled nothing. */
  async function release(job:ArchiveCleanerJob) {
    if(job.status!=='complete')return clear(job.id,'work');
    await clear(job.id,'work','blobs');
    await clear(job.id,'work','inputs.jsonl');
  }
  /** Keeps the current job and the last finished one of every choice of options, which gives the next one its names. */
  async function removeOlderJobs() {
    const older:{job:ArchiveCleanerJob;time:number}[]=[];
    for(const id of await fs.promises.readdir(cache)){
      const job=idPattern.test(id)?read(id):null;
      if(typeof job?.source==='string')older.push({job,time:fs.statSync(path.join(dir(id),'job.json')).mtimeMs});
    }
    const kept=new Set<string>();
    for(const {job} of older.sort((a,b)=>b.time-a.time)){
      const key=choices(job);
      if(job.status==='complete'&&!kept.has(key)&&fs.existsSync(path.join(dir(job.id),'work','plan.json')))kept.add(key);
      else if(job.id!==current?.id)await clear(job.id);
    }
  }
  function discard(job:ArchiveCleanerJob) {
    fs.rmSync(path.join(cache,'current'),{force:true});
    current=null;
    return clear(job.id);
  }
  function start(job:ArchiveCleanerJob,leftOut?:LeftOutRequest) {
    const exporting=job.status==='exporting';
    const proc=fork(fileURLToPath(new URL('./archiveJobWorker.ts',import.meta.url)),[],{
      execArgv:TSX_ARGS,stdio:['ignore','ignore','inherit','ipc']
    });
    child=proc;
    let ended=false;
    function finish(message:Partial<ArchiveCleanerJob>){
      if(ended)return;
      ended=true;
      if(child===proc)child=null;
      if(exporting && message.status!=='complete'){
        message.status='ready'; // intact verified stage remains usable after a failed/cancelled export
      }
      Object.assign(job,message,{progress:undefined,cancelling:undefined});persistQuietly(job);
      void (job.status==='ready'?Promise.resolve():release(job)).then(removeOlderJobs)
        .catch(err=>console.error('[Soldat Map Studio] Could not remove older archive jobs:',err));
    }
    proc.on('message',(message:Partial<ArchiveCleanerJob>)=>{
      if(message.status)finish(message);
      else if(!ended)job.progress=message.progress;
    });
    proc.once('error',e=>finish({status:'failed',error:e.message}));
    proc.once('exit',code=>finish({status:'failed',error:`The work on the archive stopped suddenly (code ${code}). Start it again.`}));
    proc.send({job,work:path.join(dir(job.id),'work'),target:path.join(exportsDir,job.id),soldatRoot:soldatRoot(),leftOut});
  }
  router.use((_req,_res,next)=>{initialise();next();});
  router.get('/jobs/current',(_req,res)=>{res.json(current&&shown(current));});
  router.post('/jobs',async(req,res,next)=>{
    try{
      if(typeof req.body?.source!=='string'||!path.isAbsolute(req.body.source)) {res.status(400).json({error:'Enter the full path of the archive folder.'});return;}
      const source=await fs.promises.realpath(req.body.source).catch((e:NodeJS.ErrnoException)=>{if(e.code==='ENOENT')return null;throw e;});
      if(!source){res.status(400).json({error:`Folder does not exist: ${req.body.source}`});return;}
      if(!(await fs.promises.stat(source)).isDirectory()){res.status(400).json({error:'Expected a folder.'});return;}
      const includeLoose=req.body.includeLoose!==false,includeArchives=req.body.includeArchives!==false;
      if(!includeLoose&&!includeArchives){res.status(400).json({error:'Select loose files or archives.'});return;}
      if(isInside(source,cache)||isInside(cache,source)||isInside(source,exportsDir)){res.status(400).json({error:'Choose a source folder that is not the working folder or the output folder of the program.'});return;}
      const leftOut=await leftOutMaps?.();
      if(child){res.status(409).json({error:'An archive job is running.'});return;}
      if(current?.status==='ready') void discard(current);
      const job:ArchiveCleanerJob={id:randomUUID(),source,includeLoose,includeArchives,
        includeMissing:req.body.includeMissing===true,includeInstalledMaps:req.body.includeInstalledMaps===true,includeRemoved:req.body.includeRemoved===true,
        portableAssetNames:req.body.portableAssetNames!==false,shortMapNames:req.body.shortMapNames===true,status:'scanning'};
      fs.mkdirSync(dir(job.id),{recursive:true}); persist(job);
      fs.writeFileSync(path.join(cache,'current.tmp'),job.id);fs.renameSync(path.join(cache,'current.tmp'),path.join(cache,'current'));
      current=job; start(job,leftOut);res.status(202).json(job);
    }catch(e){next(e);}
  });
  router.get('/jobs/:id',(req,res)=>{const j=read(req.params.id);if(j)res.json(shown(j));else res.sendStatus(404);});
  router.get('/jobs/:id/game.zip',async(req,res,next)=>{
    const job=read(req.params.id);
    if (job?.status!=='complete') {res.sendStatus(409);return;}
    if (shown(job).outputMissing) {res.status(404).json({error:OUTPUT_GONE});return;}
    try {
      res.attachment('Soldat-Map-Pack-'+job.id.slice(0,8)+'.zip');
      await writeArchiveGameZip(path.join(exportsDir,job.id),res);
    } catch(e) {if (!res.headersSent && !res.destroyed) next(e); else res.destroy();}
  });
  router.get('/jobs/:id/versions.csv',(req,res)=>{
    const job=read(req.params.id);
    if(job?.status!=='complete' || !shown(job).versionsReport){res.sendStatus(404);return;}
    res.download(path.join(exportsDir,job.id,'report',MAP_VERSIONS_REPORT),MAP_VERSIONS_REPORT);
  });
  router.post('/jobs/:id/library',async(req,res,next)=>{
    const job=read(req.params.id);
    if(!job||job.status!=='complete'||!addLibrarySource){res.sendStatus(409);return;}
    const mapsPath=path.join(exportsDir,job.id,'maps');
    if(!fs.existsSync(mapsPath)){res.status(404).json({error:OUTPUT_GONE});return;}
    try{
      const sourceId=await addLibrarySource(mapsPath,job);
      res.json({sourceId,path:mapsPath});
    }catch(e){next(e);}
  });
  router.get('/jobs/:id/report',(req,res)=>{
    const job=read(req.params.id),file=job?.summary&&reportFile(job,'plan.json');
    if(!file){res.sendStatus(404);return;}
    res.download(file,'archive-report.json');
  });
  router.get('/jobs/:id/review.csv',(req,res)=>{
    const job=read(req.params.id);
    if(!job?.summary){res.sendStatus(404);return;}
    const file=reportFile(job,'review.csv');
    if(!file){res.status(404).json({error:'This analysis has no list of maps to look at. Analyse the archive again.'});return;}
    res.type('text/csv; charset=utf-8').download(file,'archive-review.csv');
  });
  router.get('/jobs/:id/left-out.csv',(req,res)=>{
    const job=read(req.params.id),file=job?.summary?.leftOutMaps&&reportFile(job,'left-out.csv');
    if(!file){res.sendStatus(404);return;}
    res.download(file,'left-out.csv');
  });
  router.post('/jobs/:id/export',(req,res)=>{
    if(!current||current.id!==req.params.id||current.status!=='ready'||child){res.sendStatus(409);return;}
    const job=current,error=job.error;
    // Before the first file is written: a copy of an excluded map must never be there without its exclusion.
    const copies=path.join(dir(job.id),'work',EXCLUDED_COPIES);
    if(fs.existsSync(copies))excludeCopies?.(JSON.parse(fs.readFileSync(copies,'utf8')));
    const names=path.join(dir(job.id),'work',FIRST_NAMES);
    if(fs.existsSync(names))rememberNames?.(JSON.parse(fs.readFileSync(names,'utf8')));
    job.status='exporting';delete job.error;
    try{persist(job);start(job);}
    catch(e){
      // Neither the state file nor a worker took the export: the analysis stays ready to try again.
      job.status='ready';if(error!==undefined)job.error=error;
      persistQuietly(job);
      throw e;
    }
    res.status(202).json(job);
  });
  router.post('/jobs/:id/cancel',(req,res)=>{
    if(!current||current.id!==req.params.id){res.sendStatus(404);return;}
    if(child?.connected){child.send('cancel');current.cancelling=true;}
    res.json(shown(current));
  });
  /** Discards an analysis that is ready, with everything it stored */
  router.delete('/jobs/:id',async(req,res)=>{
    if(!current||current.id!==req.params.id||current.status!=='ready'||child){res.sendStatus(409);return;}
    await discard(current);
    res.json(null);
  });
  router.use((e:Error,_req:express.Request,res:express.Response,_next:express.NextFunction)=>{res.status(400).json({error:e.message});});
  return Object.assign(router,{
    /** What ends with the server, for the question before a restart. */
    atWork:()=>!child?undefined:current?.status==='exporting'?'the writing of a clean archive, which has to be started again':'the reading of an archive, which has to be started again',
  });
}
