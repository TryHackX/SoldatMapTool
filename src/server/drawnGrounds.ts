/** The ground of every map the Map AI made, in `<dir>/drawn-grounds.txt`, one PmsSummaryData.ground a line. A map of the
 * library with such a ground is a drawing that was saved, and no training learns from its own drawings. A drawing whose
 * ground was changed only a little is noted too (correctedDrawings.ts). Changed much it counts as made by a person. */
import fs from 'node:fs';
import path from 'node:path';
import { parsePmsSummary } from '../shared/pmsParser';

const fileOf=(dir:string)=>path.join(dir,'drawn-grounds.txt');

export function drawnGrounds(dir:string):Set<string> {
  let text='';
  try { text=fs.readFileSync(fileOf(dir),'utf8'); }
  catch(error) { if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error; }
  return new Set(text.split('\n').filter(Boolean));
}

export class DrawnGrounds {
  private known?:Set<string>;
  constructor(private readonly dir:string) {}
  knows(ground:string) { return (this.known??=drawnGrounds(this.dir)).has(ground); }
  /** Whether the Map AI made the ground of this map. */
  has(pms:Uint8Array) {
    const {ground}=parsePmsSummary(pms);
    return !!ground&&this.knows(ground);
  }
  /** Call with every map that is made of a drawing, before anybody gets it. */
  note(pms:Uint8Array) {
    const {ground}=parsePmsSummary(pms);
    if(!ground||this.knows(ground))return;
    // On a line of its own, also after one that was cut off
    fs.appendFileSync(fileOf(this.dir),'\n'+ground+'\n');
    this.known!.add(ground);
  }
}
