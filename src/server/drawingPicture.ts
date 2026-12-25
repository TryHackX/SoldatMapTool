/** The small picture of a drawing, made by a program of its own: putting the map together and drawing it takes seconds,
 * in which the server could answer nobody. */
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import type { DrawnMap } from '../shared/mapgen/assemble';
import type { MapAiDetail } from '../shared/mapgen/api';
import type { Colour } from '../shared/mapgen/light';
import { endChild, TSX_ARGS } from './platform';

/** Everything the program has to know. It looks nothing up by itself. */
export interface PictureJob {
  /** `planes` is a file. */
  drawn:Omit<DrawnMap,'planes'>&{planes:string};
  detail:MapAiDetail;
  /** Artwork stems that stay out of generated maps. */
  barred:string[];
  light?:{least:number;textures:Record<string,Colour|undefined>};
  /** The files of the pictures and of the texture, by "scenery-gfx/name" and "textures/name" in lower case. */
  files:Record<string,{fullPath:string;diskName:string}>;
}
/** `polygons`: of a drawing without any there is no picture. */
export interface PictureAnswer { polygons:number; jpeg?:string }

const LONGEST_MS=120_000;

export async function drawPicture(job:PictureJob):Promise<PictureAnswer> {
  const child=fork(fileURLToPath(new URL('./drawingPictureWorker.ts',import.meta.url)),[],{execArgv:TSX_ARGS,stdio:['ignore','ignore','inherit','ipc']});
  const gone=new Promise<never>((_,reject)=>{
    child.once('error',reject);
    child.once('exit',code=>reject(Error(`The program that draws the pictures ended (${code})`)));
  });
  gone.catch(()=>undefined);
  try {
    child.send(job);
    const [answer]=await Promise.race([once(child,'message',{signal:AbortSignal.timeout(LONGEST_MS)}),gone]) as [PictureAnswer];
    return answer;
  } finally { endChild(child); }
}
