/** Every drawing is looked over once it is there: can the flags be reached, and which paths could bots take. That takes
 * from a second to a minute, so it is done by a program of its own, one drawing after another, and no drawing waits for it. */
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import type { MapAiDetail } from '../shared/mapgen/api';
import type { CheckedDrawing } from '../shared/mapgen/drawingCheck';
import { endChild, TSX_ARGS } from './platform';

/** A drawing the server keeps. The program reads it itself. */
export interface CheckJob { folder:string; id:string; detail:MapAiDetail }

/** Where a drawing is kept: among the last ones (keptDrawings.ts) or in the gallery */
export interface DrawingShelf {
  folder:string;
  has(id:string):boolean;
  checked(id:string):CheckedDrawing|undefined;
  setChecked(id:string,found:CheckedDrawing):void;
}

/** A map that takes longer is left without an answer. */
const LONGEST_MS=300_000;

export async function lookOver(job:CheckJob):Promise<CheckedDrawing> {
  const child=fork(fileURLToPath(new URL('./drawingCheckWorker.ts',import.meta.url)),[],{execArgv:TSX_ARGS,stdio:['ignore','ignore','inherit','ipc']});
  const gone=new Promise<never>((_,reject)=>{
    child.once('error',reject);
    child.once('exit',code=>reject(Error(`The program that checks the drawings ended (${code})`)));
  });
  gone.catch(()=>undefined);
  try {
    child.send(job);
    return (await Promise.race([once(child,'message',{signal:AbortSignal.timeout(LONGEST_MS)}),gone]) as [CheckedDrawing])[0];
  } finally { endChild(child); }
}

interface Asked { answer:Promise<CheckedDrawing|undefined>; first:boolean; start:(skip:boolean)=>Promise<void> }

export class DrawingChecks {
  private readonly asked=new Map<string,Asked>();
  /** Those that could not be looked over. They are tried again after the next start of the program. */
  private readonly failed=new Map<string,CheckedDrawing>();
  private queue:string[]=[];
  private working=false;

  /** `holds`: the computer is needed for a training. Then only drawings somebody waits for are looked over. */
  constructor(private readonly holds:()=>boolean=()=>false,private readonly look=lookOver) {}

  /** What is known of the map of a drawing with this level of polygons. It is worked out once and kept with the drawing.
   * `first`: somebody waits for it. Undefined when the drawing is gone, or was left out for a training. */
  of(drawings:DrawingShelf,id:string,detail:MapAiDetail,first:boolean):Promise<CheckedDrawing|undefined> {
    const key=[drawings.folder,id,detail].join('|'),kept=drawings.checked(id),known=kept?.check.detail===detail?kept:this.failed.get(key);
    if(known)return Promise.resolve(known);
    let asked=this.asked.get(key);
    if(!asked){
      let answered!:(answer:CheckedDrawing|undefined)=>void;
      const answer=new Promise<CheckedDrawing|undefined>(resolve=>{answered=resolve;});
      asked={answer,first,start:async skip=>{
        let found:CheckedDrawing|undefined;
        try {
          if(skip||!drawings.has(id))return;
          found=await this.look({folder:drawings.folder,id,detail});
          if(drawings.has(id))drawings.setChecked(id,found);
        } catch(error) {
          console.warn('[map-ai] A drawing could not be checked:',(error as Error).message);
          this.failed.set(key,found??={check:{detail,points:0},waypoints:[]});
        } finally { this.asked.delete(key);answered(found); }
      }};
      this.asked.set(key,asked);
      this.queue.push(key);
    }
    if(first){
      asked.first=true;
      if(this.queue.includes(key))this.queue=[key,...this.queue.filter(other=>other!==key)];
    }
    void this.work();
    return asked.answer;
  }
  private async work() {
    if(this.working)return;
    this.working=true;
    for(let key=this.queue.shift();key;key=this.queue.shift()){
      const asked=this.asked.get(key);
      await asked?.start(!asked.first&&this.holds());
    }
    this.working=false;
  }
}
