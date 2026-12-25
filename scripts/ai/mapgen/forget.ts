/** Maps the owner excludes after a model learned from them.
 *
 * An exclusion keeps a map out of every export from then on, but an installed model that learned
 * from it is not made anew by that alone: an ordinary training keeps the installed autoencoder (with
 * the scale of its latents and its split) while most of the library is what it learned from, and
 * "Train further" also keeps the two other networks. Only a clean training (`--clean`) starts
 * everything from today's library. These helpers count what an installed model learned from maps
 * that are excluded now and say what a run keeps of it. `leaveOut` is for a training that was interrupted. */
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { encoderFits, keepSplit, type Lineage } from './lineage';
import { learnedKeys } from './publish';

/** What a run keeps of the installed autoencoder. `usable`: it was made by today's recipe and its
 * file and report are there. Kept, it brings its split (`sticky`), the scale of its latents and the
 * keys it learned from. A clean training keeps none of it. */
export function installedEncoderPlan<T extends {key:string;kin:number;holdout:boolean}>(jobs:readonly T[],
  lineage:Lineage|undefined,run:{clean:boolean;usable:boolean}):{sticky?:{jobs:T[];moved:number};keepEncoder:boolean} {
  const sticky=!run.clean&&run.usable&&lineage?keepSplit(jobs,lineage):undefined;
  return {sticky,keepEncoder:!!sticky&&encoderFits(sticky.jobs,lineage!)};
}

/** The record a published model leaves for the next training. The autoencoder's keys carry over
 * while it is the very same file, the networks' keys while they trained on; a clean training starts
 * the record from this export alone. */
export function nextLineage(previous:Lineage|undefined,rows:{training:string[];held:string[]},
  scale:{mean:number[];std:number[];empty:number[]},run:{clean:boolean;sameEncoder:boolean;continued:boolean}):Lineage {
  const keep=!run.clean&&previous;
  return {version:1,encoder:keep&&run.sameEncoder?previous.encoder:rows.training,
    networks:keep&&run.continued?[...new Set([...previous.networks,...rows.training])]:rows.training,
    held:rows.held,mean:scale.mean,std:scale.std,empty:scale.empty};
}

/** Keys of the maps the owner excludes, from the label snapshot of `libraryJobs` (`labelKeys`: per
 * labelled file `[crc32, fileSize, rating, category, mode]`). Rows whose file is gone from the
 * library count too: a model may still hold what that file taught it. */
export function excludedKeys(labelKeys:Readonly<Record<string,string>>):Set<string> {
  const keys=new Set<string>();
  for(const row of Object.values(labelKeys)){
    try {
      const [crc32,fileSize,,,mode]=JSON.parse(row) as [number,number,unknown,unknown,string|null];
      if(mode==='exclude'&&Number.isFinite(crc32)&&Number.isFinite(fileSize))keys.add((crc32>>>0).toString(16)+'/'+fileSize);
    } catch { /* A row this code cannot read says nothing about exclusions. */ }
  }
  return keys;
}

/** How many maps that are excluded now the installed autoencoder and the installed networks
 * learned from, and how many distinct ones in all. */
export function learnedFromExcluded(lineage:Pick<Lineage,'encoder'|'networks'|'lessons'>|undefined,excluded:ReadonlySet<string>) {
  if(!lineage)return {encoder:0,networks:0,maps:0};
  const encoder=new Set(lineage.encoder.filter(key=>excluded.has(key)));
  const networks=new Set(lineage.networks.filter(key=>excluded.has(key)));
  return {encoder:encoder.size,networks:networks.size,maps:[...learnedKeys(lineage)].filter(key=>excluded.has(key)).length};
}

/** The line a run writes first when the installed model learned from maps that are excluded now:
 * whether this run keeps anything they taught. `keepEncoder`: the installed autoencoder is kept;
 * `continued`: the two other networks train on from the installed ones as well. */
export function exclusionNote(learned:ReturnType<typeof learnedFromExcluded>,run:{clean:boolean;keepEncoder:boolean;continued:boolean}):string|undefined {
  if(!learned.maps)return;
  if(run.clean||!run.keepEncoder)return learned.maps+' maps the installed Map AI learned from are excluded now. This training keeps '+
    'nothing they taught: the autoencoder, the scale of the latents, the split and both other networks start from today\'s library.';
  if(run.continued)return learned.maps+' maps these networks learned from are excluded now; only a clean training (--clean) forgets them.';
  if(!learned.encoder)return;
  return learned.encoder+' maps the installed autoencoder learned from are excluded now. This training keeps that autoencoder, '+
    'the scale of its latents and its split, so what they taught stays in the model; a clean training (--clean) forgets them.';
}

/** Take maps the owner excluded since out of the export of a training that goes on. Their rows stay, because the
 * latents and the checkpoints belong to exactly these rows, but with weight 0 no trainer learns from them any
 * more. Held-out maps are only tested on and stay. Returns how many rows it took out. Both rows of a corrected drawing
 * (export-pairs.ts) name the finished map in `map`. */
export async function leaveOut(dataset:string,excluded:ReadonlySet<string>):Promise<number> {
  const file=path.join(dataset,'maps.jsonl'),temp=file+'.tmp';
  const out=fs.openSync(temp,'w');
  let taken=0;
  try {
    for await(const line of readline.createInterface({input:fs.createReadStream(file),crlfDelay:Infinity})){
      if(!line)continue;
      const row=JSON.parse(line) as {key:string;map?:string;holdout:boolean;weight:number};
      const leave=!row.holdout&&row.weight>0&&excluded.has(row.map??row.key);
      if(leave)taken++;
      fs.writeSync(out,(leave?JSON.stringify({...row,weight:0}):line)+'\n');
    }
    fs.fsyncSync(out);
  } finally { fs.closeSync(out); }
  if(taken)fs.renameSync(temp,file);
  else fs.rmSync(temp);
  return taken;
}
