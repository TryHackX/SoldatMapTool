import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { parsePmsFull, serializePms } from '../shared/pmsParser';
import { checkWallSettings, insertWallProtection, planWallProtection, wallSourceProblem, type WallSettings } from '../shared/wallProtection';
import { placeNew } from './safeFileWriter';
import { inEnglish } from '../shared/i18n';

interface Request {
  run: string; crc: number; maxLength: number; settings: WallSettings;
}

function guardedMapNames(baseName:string, limit:number, digest:string) {
  const stem=baseName.toLowerCase().replace(/[^a-z0-9_-]/g,'_');
  const short=(stem.slice(0,limit-11)||'map')+'_'+digest.slice(0,8)+'_g';
  return [...new Set([stem.length+2<=limit ? stem+'_g' : short,short])];
}

export async function exportGuardedMap(root: string, source: string, request: Request) {
  if (!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(request.run) ||
      ![16,20,24,32].includes(request.maxLength)) throw Error('Invalid export settings');
  checkWallSettings(request.settings);
  const bytes = await fs.readFile(source);
  const map = parsePmsFull(bytes);
  if (map.crc32!==request.crc) throw Error(inEnglish('map_changed_reload_the_library_before'));
  const issue=wallSourceProblem(map);
  if(issue) throw Error(issue);
  const plan = planWallProtection(map,request.settings);
  if (!plan.polygons.length) return {added:0};
  const output = serializePms(insertWallProtection(map,plan));
  const folder = path.join(root,request.run.toLowerCase());
  await fs.mkdir(folder,{recursive:true});
  const stem = path.basename(source,path.extname(source));
  const digest = createHash('sha256').update(output).digest('hex');
  // Publish a complete private sibling using a no-replace link. A second job
  // may race the first or produce a different map with the same readable stem.
  const temporary = path.join(folder,randomUUID()+'.part');
  try {
    await fs.writeFile(temporary,output,{flag:'wx'});
    for (const name of guardedMapNames(stem,request.maxLength,digest)) {
      const filename=name+'.pms';
      const target = path.join(folder,filename);
      if (!placeNew(temporary,target) && !(await fs.readFile(target)).equals(output)) continue;
      return {added:plan.polygons.length,filename,folder};
    }
    throw Error(inEnglish('two_maps_would_get_the_same_name'));
  } finally {
    await fs.rm(temporary,{force:true});
  }
}
