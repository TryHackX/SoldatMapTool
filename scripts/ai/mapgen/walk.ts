/** Lets a soldier run over every floor of a map and land on it, with the contact of the game (src/shared/stuckPlaces.ts), and
 * says how often the ground holds him.
 *
 *   node --import tsx scripts/ai/mapgen/walk.ts A.pms [B.pms ...]
 *   node --import tsx scripts/ai/mapgen/walk.ts --folder DIR [--prefix ctf-]
 *
 * `stops`: stops and sudden losses of speed per 1,000 units of floor. `landings`: share of the jumps that end in a stop.
 * `places`: what the editor would show under Checks if every one of them could be repaired. */
import fs from 'node:fs';
import path from 'node:path';
import { parsePmsFull } from '../../../src/shared/pmsParser';
import { walkOver } from '../../../src/shared/stuckPlaces';

const args=process.argv.slice(2),flag=(name:string)=>{const i=args.indexOf(name);return i>=0?args[i+1]:undefined;};
const folder=flag('--folder'),prefix=flag('--prefix')??'';
const files=folder?fs.readdirSync(folder).filter(file=>/\.pms$/i.test(file)&&file.startsWith(prefix)).map(file=>path.join(folder,file)):args;
const rows=files.flatMap(file=>{
  const {polygons}=parsePmsFull(fs.readFileSync(file)),{floor,stops,jumps,stopped,places}=walkOver(polygons);
  if(!floor)return [];
  const row={stops:1000*stops/floor,landings:jumps?stopped/jumps:0,places:places.length};
  console.log(`${path.basename(file).padEnd(36)} ${Math.round(floor)} units of floor, ${row.stops.toFixed(2)} stops, ${(100*row.landings).toFixed(0)} % of the landings, ${row.places} places`);
  return [row];
});
if(!rows.length)throw Error('No map with a floor');
const median=(key:keyof typeof rows[number])=>rows.map(row=>row[key]).sort((a,b)=>a-b)[rows.length>>1];
console.log(`Median of ${rows.length}: ${median('stops').toFixed(2)} stops, ${(100*median('landings')).toFixed(0)} % of the landings, ${median('places')} places`);
