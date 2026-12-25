import fs from 'node:fs';
import { join } from 'node:path';
import { readBuildings } from '../shared/buildingPrefabs';

/** A separate optional library. Reading it never touches personal prefabs. */
export function buildingLibrary(dir:string){
  try{
    const file=join(dir,'prefabs.json');
    if(fs.statSync(file).size>4*1024*1024)return [];
    return readBuildings(JSON.parse(fs.readFileSync(file,'utf8')));
  }catch{return [];}
}
