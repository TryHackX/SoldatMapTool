import fs from 'node:fs';
import path from 'node:path';
import { Router, json } from 'express';
import { terrainKey } from '../shared/terrainKey';
import { parsePmsFull, type PmsMapData } from '../shared/pmsParser';
import { writeFileAtomic } from './safeFileWriter';

/** Pairs of (generated, corrected) maps. The editor registers every generated map that it opens.
 * When a later save still has that terrain but other scenery, the saved file is kept next to the
 * generated one. Pairs are stored for the Map AI objects network. Nothing here touches the
 * saved map itself. */
const MAX_DRAFTS = 300;
/** The whole store, pairs included, stays below this. A generated map is about half a megabyte. */
const MAX_STORE_BYTES = 500*1024*1024;
const folder = (dir:string) => path.join(dir,'corrections');
const safeKey = (map:Pick<PmsMapData,'polygons'>) => terrainKey(map).replace(/[^a-z0-9]+/gi,'-');
const sceneryKey = (map:PmsMapData) => JSON.stringify(map.props.filter(p=>p.active).map(p=>
  [map.scenery[p.style-1]?.filename,Math.round(p.x*4),Math.round(p.y*4),Math.round(p.rotation*500),
    Math.round(p.scaleX*200),Math.round(p.scaleY*200),p.level]));

export function registerGeneratedMap(dir:string, bytes:Buffer, limit=MAX_STORE_BYTES) {
  const map = parsePmsFull(bytes);
  if (map.parseWarnings.length || map.polygons.length<8 || !map.props.length) return false;
  const home = folder(dir), file = path.join(home,safeKey(map)+'.generated.pms');
  fs.mkdirSync(home,{recursive:true});
  if (fs.existsSync(file)) return true;
  // Drafts that were never saved with changes are only kept while there is room, oldest out first.
  // Pairs are lessons and are never removed here: when they alone fill the store, new drafts are refused.
  const names = fs.readdirSync(home);
  const corrected = new Set(names.filter(n=>n.endsWith('.corrected.pms')).map(n=>n.slice(0,-'.corrected.pms'.length)));
  const sized = names.map(n=>{ const s = fs.statSync(path.join(home,n)); return {n,size:s.size,time:s.mtimeMs}; });
  const idle = sized.filter(({n})=>n.endsWith('.generated.pms') && !corrected.has(n.slice(0,-'.generated.pms'.length))).sort((a,b)=>a.time-b.time);
  let total = sized.reduce((sum,f)=>sum+f.size,0)+bytes.length, count = idle.length+1;
  for (const f of idle) {
    if (count<=MAX_DRAFTS && total<=limit) break;
    fs.rmSync(path.join(home,f.n),{force:true});
    total -= f.size; count--;
  }
  if (total>limit) return false;
  writeFileAtomic(file,bytes);
  return true;
}

/** Call after a successful editor save. Says whether the save became (or updated) a correction, or was one the store has no room for. */
export function recordCorrection(dir:string, map:PmsMapData, bytes:Buffer, name='', limit=MAX_STORE_BYTES): 'kept'|'full'|undefined {
  const home = folder(dir), key = safeKey(map), generated = path.join(home,key+'.generated.pms');
  if (!fs.existsSync(generated)) return;
  const original = parsePmsFull(fs.readFileSync(generated));
  if (sceneryKey(original)===sceneryKey(map)) return;
  // Make room among the idle drafts first. A store full of pairs keeps what it has.
  const target = path.join(home,key+'.corrected.pms');
  const sized = fs.readdirSync(home).map(n=>{ const s = fs.statSync(path.join(home,n)); return {n,size:s.size,time:s.mtimeMs}; });
  const paired = new Set(sized.filter(f=>f.n.endsWith('.corrected.pms')).map(f=>f.n.slice(0,-'.corrected.pms'.length)).concat(key));
  let total = sized.filter(f=>f.n!==key+'.corrected.pms').reduce((sum,f)=>sum+f.size,0)+bytes.length;
  for (const f of sized.filter(f=>f.n.endsWith('.generated.pms') && !paired.has(f.n.slice(0,-'.generated.pms'.length))).sort((a,b)=>a.time-b.time)) {
    if (total<=limit) break;
    fs.rmSync(path.join(home,f.n),{force:true});
    total -= f.size;
  }
  if (total>limit && !fs.existsSync(target)) {
    console.warn(`[scenery] The store of corrected Map AI drawings is full (${Math.round(limit/1024**2)} MB). "${name}" was not kept.`);
    return 'full';
  }
  writeFileAtomic(target,bytes);
  // The file name tells the mode (tw_, ctf_, …). The terrain key alone does not. Checksum and size find the map among the excluded and deleted ones.
  writeFileAtomic(path.join(home,key+'.json'),Buffer.from(JSON.stringify({name:name.slice(0,80),savedAt:Date.now(),crc32:map.crc32,fileSize:bytes.length})));
  return 'kept';
}

export function correctionPairs(dir:string) {
  const home = folder(dir);
  if (!fs.existsSync(home)) return [];
  return fs.readdirSync(home).filter(n=>n.endsWith('.corrected.pms')).sort().flatMap(n=>{
    const generated = path.join(home,n.replace(/\.corrected\.pms$/,'.generated.pms'));
    let name = '';
    try { name = String(JSON.parse(fs.readFileSync(path.join(home,n.replace(/\.corrected\.pms$/,'.json')),'utf8')).name??''); } catch { /* Older pair. */ }
    return fs.existsSync(generated) ? [{generated,corrected:path.join(home,n),name}] : [];
  });
}

export function sceneryCorrectionsRouter(dir:string) {
  const router = Router();
  router.post('/draft',json({limit:'12mb'}),(req,res)=>{
    try {
      const bytes = Buffer.from(String(req.body?.pmsBase64??''),'base64');
      res.sendStatus(bytes.length>=100 && bytes.length<=8*1024*1024 && registerGeneratedMap(dir,bytes) ? 204 : 400);
    } catch { res.sendStatus(400); }
  });
  return router;
}
