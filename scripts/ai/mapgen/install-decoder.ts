/** Install an autoencoder whose decoder was polished (polish_decoder.py) in place of the one it was made from.
 *
 *   npx tsx scripts/ai/mapgen/install-decoder.ts OUT.pt
 *
 * OUT.json has to lie beside it. The map network, the objects network and the lineage stay: the encoder is the
 * same, so they read what they always did. The model of before is copied to a backup folder first, unless its
 * autoencoder.pt was already replaced by hand: then only that file and the description change. */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readRefused, readUnfinished, readWaiting } from '../../../src/server/mapAiRun';
import { lockForTraining } from '../pipeline';
import { digestOf, LINEAGE_FILE, publishModel, replaceAutoencoder, restoreInterrupted, type FileRecord } from './publish';

interface Polished { heldOutScores:{kind:number;edge:number;iou:number;colour:number}; polish?:{source?:string} }

/** Run under the training lock. */
export function installDecoder(install:string,polished:string,log:(line:string)=>void=console.log) {
  if(readRefused(install)||readUnfinished(install)||readWaiting(install))
    throw Error('A training of the Map AI waits. Finish it, decide about it or throw it away first: it was made with the installed autoencoder.');
  restoreInterrupted(install,log);
  const info=JSON.parse(fs.readFileSync(path.join(install,'model.json'),'utf8')) as {files?:Record<string,FileRecord>;scores?:object;reports?:object};
  const report=JSON.parse(fs.readFileSync(polished.replace(/\.pt$/,'.json'),'utf8')) as Polished,{kind,edge,iou,colour}=report.heldOutScores;
  const {files={},...rest}=info,now=(name:string)=>digestOf(path.join(install,name));
  // The autoencoder itself may have been replaced by hand already. The other files have to be those of this model.
  const lessons=Object.keys(files).filter(name=>!['autoencoder.pt','flow.pt','objects.pt',LINEAGE_FILE].includes(name));
  const other=['flow.pt','objects.pt',LINEAGE_FILE,...lessons].find(name=>files[name]&&files[name].sha256!==now(name));
  if(other)throw Error(other+' in '+install+' is not the file that model.json describes. Nothing was installed.');
  if(report.polish?.source!==(files['autoencoder.pt']?.sha256??now('autoencoder.pt')))
    throw Error('This decoder was not polished from the installed autoencoder. The two other networks could not read it. Nothing was installed.');
  const described={...rest,scores:{...info.scores,kind,edge,overlap:iou,colour},reports:{...info.reports,autoencoder:report}};
  if(files['autoencoder.pt']&&files['autoencoder.pt'].sha256!==now('autoencoder.pt')){replaceAutoencoder(install,polished,described,files);return;}
  publishModel({install,sources:{'autoencoder.pt':polished,...Object.fromEntries(['flow.pt','objects.pt',...lessons].map(name=>[name,path.join(install,name)]))},
    lineage:fs.readFileSync(path.join(install,LINEAGE_FILE)),log,info:described});
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const polished=process.argv[2];
  if(!polished?.endsWith('.pt'))throw Error('Expected the polished autoencoder: install-decoder.ts OUT.pt');
  const home=path.resolve('data/generator'),lock=lockForTraining(home);
  try { installDecoder(path.join(home,'mapgen'),path.resolve(polished)); }
  finally { lock.close(); }
  console.log('The polished autoencoder is installed.');
}
