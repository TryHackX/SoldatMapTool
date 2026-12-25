/** Checks the Map AI driver makes around the export, before hours of training. */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fill } from '../../../src/shared/i18n';
import { TRAINING_REASONS } from '../../../src/shared/trainingReasons';
import { scriptDigest, sha256 } from '../pipeline';

/** Digest of a file that may be large or absent, read in pieces. */
export function contentDigest(file:string):string {
  let fd:number;
  try { fd=fs.openSync(file,'r'); } catch { return 'absent'; }
  const hash=createHash('sha256'),chunk=Buffer.alloc(8<<20);
  try { for(let read;(read=fs.readSync(fd,chunk,0,chunk.length,null))>0;)hash.update(chunk.subarray(0,read)); }
  finally { fs.closeSync(fd); }
  return hash.digest('hex');
}

/** What the exporter reads besides the maps and the labels: the picture measurements of the visual
 * scan in `<home>/visual-cache` (how opaque each picture is, and its opaque box from the thumbnails),
 * present or not, and the code that measures props against the ground. A new scan or a change there
 * makes another export, and so new latents. It stays out of what the autoencoder stage depends on:
 * the installed or trained autoencoder is kept. */
export function exportInputs(home:string):string {
  const visual=path.join(home,'visual-cache');
  return sha256(...['assets.json','images.bin'].map(name=>name+':'+contentDigest(path.join(visual,name))),
    scriptDigest(['../../src/shared/mapgen/propPose.ts','../../src/shared/mapgen/surface.ts']));
}

/** Why the disk of `dir` cannot hold a training over `maps` maps, or undefined when it can. The export, the
 * latents and the tokens grow with the library; the checkpoints, the new networks and the copy of the installed
 * ones do not. `there`: what a training that goes on has written already. */
export function diskShort(dir:string,maps:number,there=0):string|undefined {
  const {bavail,bsize}=fs.statfsSync(dir),free=bavail*bsize+there,need=3e9+maps*.65e6;
  if(free>=need)return;
  const gigabytes=(bytes:number)=>(bytes/1e9).toFixed(1);
  return fill(TRAINING_REASONS.noRoom,{free:gigabytes(free),need:gigabytes(need)});
}

/** What the objects network asks for (train_objects.py: `len(train) < 256 or len(held) < 16`). The
 * two networks before it ask for less, so it decides whether a whole run can succeed. */
export const OBJECTS_MIN={train:256,held:16} as const;

/** Why the export cannot feed the objects network, or undefined when it can. The trainer counts
 * only maps whose latents fit a canvas, so passing here is necessary, not sufficient. */
export function tooFewMaps(meta:{train:{maps:number};heldOut:number}):string|undefined {
  if(meta.train.maps>=OBJECTS_MIN.train&&meta.heldOut>=OBJECTS_MIN.held)return;
  return fill(TRAINING_REASONS.fewMapsForMapAi,{maps:meta.train.maps,held:meta.heldOut,needed:OBJECTS_MIN.train,neededHeld:OBJECTS_MIN.held});
}
