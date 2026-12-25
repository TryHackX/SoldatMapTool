/** Installing a trained Map AI, and getting the last complete one back after an install that was cut
 * short.
 *
 * A model is a set: the three networks, `lineage.json` and the description `model.json`, which is
 * removed first, written last, and lists the size and digest of every other file of the set. A folder
 * whose description is missing or unreadable holds an interrupted install: the server does not use it
 * (`mapAiInstalled`), it is never backed up, and it never makes a complete backup go. A backup is
 * copied into a folder of its own, checked, and only then given its final name; older backups are
 * removed only after the new install and its description were written and checked. So whichever line of
 * a publish a killed process, a cancel, a power cut or a full disk stops at, one complete set is left:
 * the install or the newest complete backup, and `restoreInterrupted` puts the latter back when the
 * server starts or before the next training. A description that is there but does not match its files is
 * no interrupted install: somebody replaced a file, or it is damaged. Nothing is put back then, because
 * that would overwrite the only copy of the newest networks (`recoverInstall`). */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import type { MapAiModelInfo } from '../../../src/shared/mapgen/api';
import { writeFileAtomic } from '../../../src/server/safeFileWriter';

export const LINEAGE_FILE='lineage.json';
export const MODEL_FILES=['autoencoder.pt','flow.pt','objects.pt'] as const;
/** The server needs these two to draw at all (`mapAiInstalled`). */
export const REQUIRED=['autoencoder.pt','flow.pt'];
const SET=[...MODEL_FILES,LINEAGE_FILE];
export const MANIFEST='model.json';
const BACKUP=/^backup-[^.]+$/;

export interface FileRecord { bytes:number; sha256:string }
export type Step=(name:string)=>void;

/** Read in pieces: a network file is a few hundred MB. */
export function digestOf(file:string) {
  const hash=createHash('sha256'),chunk=Buffer.alloc(8<<20),fd=fs.openSync(file,'r');
  try { for(let read;(read=fs.readSync(fd,chunk,0,chunk.length,null))>0;)hash.update(chunk.subarray(0,read)); }
  finally { fs.closeSync(fd); }
  return hash.digest('hex');
}
const recordOf=(file:string):FileRecord=>({bytes:fs.statSync(file).size,sha256:digestOf(file)});

/** The description of the model in `dir`, when there is a whole one. */
export function manifestOf(dir:string,read=()=>fs.readFileSync(path.join(dir,MANIFEST),'utf8')):MapAiModelInfo&{files?:Record<string,FileRecord>}|undefined {
  try {
    const info=JSON.parse(read());
    if(info?.version===1&&typeof info.created==='string'&&info.modes&&typeof info.modes==='object')return info;
  } catch { /* Missing or damaged. */ }
}

/** The first file of the set in `dir` that its description does not describe, or that is missing. */
function wrongFile(dir:string,info:{files?:Record<string,FileRecord>},thorough:boolean):string|undefined {
  return REQUIRED.find(name=>!fs.existsSync(path.join(dir,name)))??Object.entries(info.files??{}).find(([name,want])=>{
    const file=path.join(dir,name);
    try { return fs.statSync(file).size!==want.bytes||thorough&&digestOf(file)!==want.sha256; }
    catch { return true; }
  })?.[0];
}
/** Whether `dir` holds a complete set. `thorough` reads every file for its digest; otherwise sizes
 * are compared. A description from before the files were listed only proves that the files the
 * server needs are there. */
export function completeSet(dir:string,thorough=false):boolean {
  const info=manifestOf(dir);
  return !!info&&!wrongFile(dir,info,thorough);
}

/** Backups, newest first (the names carry the time). */
function backups(install:string):string[] {
  let names:string[]=[];
  try { names=fs.readdirSync(install).filter(name=>BACKUP.test(name)); } catch { /* No folder. */ }
  return names.sort().reverse().map(name=>path.join(install,name));
}

/** Copy `from` to `to` through a temporary file, so that `to` is either the old file or the whole new one. */
function copyInto(from:string,to:string) {
  const temp=to+'.restore';
  copyToDisk(from,temp);
  fs.renameSync(temp,to);
}
/** The copy is on the disk before anything relies on it: after a power cut a file may have its length and hold zeros. */
function copyToDisk(from:string,to:string) {
  fs.copyFileSync(from,to);
  const fd=fs.openSync(to,'r+');
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

/** Put the set in `backup` into `install`, the description last. */
function restore(backup:string,install:string) {
  fs.rmSync(path.join(install,MANIFEST),{force:true});
  for(const name of SET){
    const kept=path.join(backup,name);
    if(fs.existsSync(kept))copyInto(kept,path.join(install,name));
    else fs.rmSync(path.join(install,name),{force:true});
  }
  copyInto(path.join(backup,MANIFEST),path.join(install,MANIFEST));
  if(!completeSet(install))throw Error('the restored files do not match their description');
}

/** Whether a publish was cut short: files of a model without a description that can be read. Without any of them
 * there is no model, and whoever removed it meant to. */
export function interrupted(install:string):boolean {
  let text='';
  // A description that another program holds just now says nothing about the model: that error goes to the caller.
  try { text=fs.readFileSync(path.join(install,MANIFEST),'utf8'); }
  catch(error) { if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error; }
  return !manifestOf(install,()=>text)&&[...SET,MANIFEST].some(name=>fs.existsSync(path.join(install,name)));
}

/** Run under the training lock, when the server starts and before a training. Removes what an interrupted
 * publish left beside the install and, when the install itself was cut short, puts the newest
 * complete backup back. Returns that backup, if one was restored. Throws when it cannot restore:
 * the backup is then still there. */
export function restoreInterrupted(install:string,log:(line:string)=>void=console.log):string|undefined {
  if(!fs.existsSync(install))return;
  for(const name of fs.readdirSync(install)){
    // Staged copies and backups that were never finished. A backup folder only gets its final name
    // once it is complete, so these are never the last complete set.
    if(/\.(new|restore)$/.test(name))fs.rmSync(path.join(install,name),{force:true});
    else if(/^backup-.*\.partial$/.test(name))fs.rmSync(path.join(install,name),{recursive:true,force:true});
  }
  if(!interrupted(install))return;
  const backup=backups(install).find(dir=>completeSet(dir,true));
  if(!backup){
    log('The installed Map AI was cut short while it was installed and there is no complete backup to put back.');
    return;
  }
  try { restore(backup,install); }
  catch(error) {
    throw Error('The installed Map AI was cut short while it was installed, and the backup '+path.basename(backup)+
      ' could not be put back ('+(error as Error).message+'). The backup is kept.');
  }
  log('The installed Map AI was cut short while it was installed. The complete model in '+path.basename(backup)+' was put back.');
  return backup;
}

/** Run before a training reads the install, under the training lock: `restoreInterrupted`, and an error when a
 * file is not the one the description lists. Every file is read for that. */
export function recoverInstall(install:string,log?:(line:string)=>void):string|undefined {
  const backup=restoreInterrupted(install,log),info=manifestOf(install);
  const wrong=info&&wrongFile(install,info,true);
  if(wrong){
    const newest=backups(install).find(dir=>completeSet(dir));
    throw Error(wrong+' in data/generator/mapgen is not the file that model.json describes: it was replaced or it is damaged. Nothing was changed. '+
      (wrong==='autoencoder.pt'?'When it is a polished one, scripts/ai/mapgen/install-decoder.ts makes it the installed one. ':'')+
      (newest?'To go back to the earlier model, delete model.json: the next start puts '+path.basename(newest)+' back.':'There is no earlier model to go back to.'));
  }
  return backup;
}

/** Put `autoencoder` into a set whose own one somebody has replaced. Such a set cannot be backed up as a whole, so
 * the other files are not touched. The description stays throughout: without it an older model would be put back over them. */
export function replaceAutoencoder(install:string,autoencoder:string,info:Record<string,unknown>,files:Record<string,FileRecord>) {
  const file=path.join(install,'autoencoder.pt');
  copyInto(autoencoder,file);
  writeFileAtomic(path.join(install,MANIFEST),Buffer.from(JSON.stringify({...info,files:{...files,'autoencoder.pt':recordOf(file)}},null,1)));
  if(!completeSet(install,true))throw Error('the installed files do not match their description');
}

export interface PublishOptions {
  install:string;
  /** The new networks, by name in MODEL_FILES. */
  sources:Record<string,string>;
  lineage:Uint8Array;
  /** The description. The list of files is added to it here. */
  info:Record<string,unknown>;
  /** The time in the name of the backup folder. */
  stamp?:string;
  log?:(line:string)=>void;
  /** Called after every step that changes a file, for the tests. */
  step?:Step;
}

/** Install a new set. On an error the previous complete set is put back from its backup; a process
 * that is killed instead leaves it to `recoverInstall`. Returns the backup folder, if one was made. */
export function publishModel(options:PublishOptions):{backup?:string} {
  const {install,sources,lineage,info,log=console.log,step=()=>undefined}=options;
  const stamp=options.stamp??new Date().toISOString().replace(/[:.]/g,'-');
  fs.mkdirSync(install,{recursive:true});
  let backup:string|undefined;
  if(completeSet(install,true)){
    // The copy is checked against what it was copied from before it counts as a backup.
    const partial=path.join(install,'backup-'+stamp+'.partial');
    fs.rmSync(partial,{recursive:true,force:true});
    fs.mkdirSync(partial);
    for(const name of [...SET,MANIFEST]){
      const from=path.join(install,name),to=path.join(partial,name);
      if(!fs.existsSync(from))continue;
      copyToDisk(from,to);
      step('backup '+name);
      if(digestOf(from)!==digestOf(to))throw Error('the backup copy of '+name+' differs from the installed file');
    }
    backup=path.join(install,'backup-'+stamp);
    fs.renameSync(partial,backup);
    step('backup');
    log('Previous Map AI copied to '+backup);
  }else if([...SET,MANIFEST].some(name=>fs.existsSync(path.join(install,name)))){
    log('The installed Map AI is incomplete. It is not backed up; complete backups stay.');
  }

  const staged=MODEL_FILES.map(name=>path.join(install,name+'.new'));
  try {
    const files:Record<string,FileRecord>={};
    MODEL_FILES.forEach((name,i)=>{
      copyToDisk(sources[name],staged[i]);
      files[name]=recordOf(staged[i]);
      if(files[name].sha256!==digestOf(sources[name]))throw Error('the copy of '+name+' differs from the trained file');
      step('staged '+name);
    });
    // Nothing counts as installed while the files change.
    fs.rmSync(path.join(install,MANIFEST),{force:true});
    step('unlisted');
    MODEL_FILES.forEach((name,i)=>{fs.renameSync(staged[i],path.join(install,name));step('renamed '+name);});
    writeFileAtomic(path.join(install,LINEAGE_FILE),lineage);
    files[LINEAGE_FILE]=recordOf(path.join(install,LINEAGE_FILE));
    step('lineage');
    writeFileAtomic(path.join(install,MANIFEST),Buffer.from(JSON.stringify({...info,files},null,1)));
    step('manifest');
    if(!completeSet(install,true))throw Error('the installed files do not match their description');
  } catch(error) {
    for(const file of staged)fs.rmSync(file,{force:true});
    let back='Nothing is installed.';
    if(backup){
      try { restore(backup,install); back='The previous one was put back.'; }
      catch(again) {
        back='The previous one could not be put back ('+(again as Error).message+'); it is kept in '+backup+
          ' and is put back when the next training starts.';
      }
    }else for(const name of [...SET,MANIFEST])fs.rmSync(path.join(install,name),{force:true});
    throw Error('The new Map AI could not be installed ('+(error as Error).message+'). '+back+
      ' The new files stay in data/generator/mapgen/run.');
  }

  // The new set is installed and checked: now one backup is enough to go back.
  const keep=backup??backups(install).find(dir=>completeSet(dir));
  for(const dir of backups(install))if(dir!==keep){
    try { fs.rmSync(dir,{recursive:true,force:true}); }
    catch(error) { log('An older backup could not be removed: '+(error as Error).message); }
  }
  step('pruned');
  return {backup};
}
