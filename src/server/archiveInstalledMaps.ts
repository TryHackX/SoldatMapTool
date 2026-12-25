import fs from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as pause} from 'node:timers/promises';
import type {ArchiveInputEntry,ArchiveInputIssue} from './archiveInputs';
import {diskPathKey} from './diskPath';
import { inEnglish } from '../shared/i18n';

type Accept=(entry:ArchiveInputEntry)=>Promise<void>;
type OnIssue=(issue:ArchiveInputIssue)=>void;
class GameFileError extends Error {}

/** Hands one file of the game folder to `accept`. A file that is held or written by another program gets a second
 *  try, then it is reported and left out. Errors of `accept` itself end the job. */
export async function acceptGameFile(full:string, info:Pick<ArchiveInputEntry,'path'|'scope'|'kind'|'name'>, accept:Accept, onIssue:OnIssue, signal?:AbortSignal) {
  const reading=<T>(work:Promise<T>)=>work.catch(e=>{throw new GameFileError(e instanceof Error?e.message:String(e));});
  for (let last=false;;last=true) {
    signal?.throwIfAborted();
    try {
      const stat=await reading(fs.stat(full));
      if (stat.size>128*1024**2) {onIssue({path:info.path,reason:inEnglish('the_file_is_too_large_to_be_checked')});return;}
      return await accept({...info,size:stat.size,mtimeMs:stat.mtimeMs,read:async()=>{
        const real=await reading(fs.realpath(full)),bytes=await reading(fs.readFile(full)),now=await reading(fs.stat(full));
        if (diskPathKey(real)!==diskPathKey(full) || stat.size!==bytes.length || stat.mtimeMs!==now.mtimeMs) throw new GameFileError(inEnglish('the_file_changed_while_it_was_read'));
        return bytes;
      }});
    } catch(e) {
      if (!(e instanceof GameFileError)) throw e;
      if (last) {onIssue({path:info.path,reason:e.message});return;}
    }
    await pause(250,undefined,{signal});
  }
}

/** Only the map and artwork directories used by a Soldat installation. */
export async function scanInstalledMaps(root:string, accept:Accept, onIssue:OnIssue, signal?:AbortSignal) {
  const real=await fs.realpath(root);
  for (const base of ['','downloads']) {
    const scope=base?'@installed/downloads':'@installed';
    for (const [folder,kind] of [['maps','map'],['scenery-gfx','scenery'],['textures','texture'],['textures/edges','edge']] as const) {
      const dir=path.join(real,base,folder);
      let entries;
      try {
        if (diskPathKey(await fs.realpath(dir))!==diskPathKey(dir)) throw Error(inEnglish('this_folder_of_the_game_leads_to_another', { path: dir }));
        entries=await fs.readdir(dir,{withFileTypes:true});
      } catch(e) {
        if ((e as NodeJS.ErrnoException).code==='ENOENT' && (base || kind!=='map')) continue;
        throw e;
      }
      for (const e of entries.sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0)) {
        if (!e.isFile() || !(kind==='map'?/\.pms$/i:/\.(?:bmp|png|jpe?g|tga|gif)$/i).test(e.name)) continue;
        await acceptGameFile(path.join(dir,e.name),{path:scope+'/'+folder+'/'+e.name,scope,kind,name:e.name},accept,onIssue,signal);
      }
    }
  }
}

/** Maps of the installation that the scan had to leave out: they would be missing after the clean copy replaced them. */
export const skippedInstalledMaps=(issues:ArchiveInputIssue[])=>issues.filter(i=>i.path.startsWith('@installed/') && /\.pms$/i.test(i.path));
