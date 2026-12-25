// The same drawings from several folders side by side, one row per map.
//   node --import tsx scripts/ai/mapgen/compare-sheet.ts OUT_PREFIX --folders A,B,C --labels x,y,z [--width 700] [--prefix ctf-] [--colliders]
import fs from 'node:fs';
import path from 'node:path';
import { parsePmsFull } from '../../../src/shared/pmsParser';
import { ArtLibrary, renderMapImage, writeSheet } from './render-map';

const args = process.argv.slice(2), prefix = args[0];
const flag = (name: string, fallback?: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : fallback; };
const folders = flag('--folders')!.split(','), labels = flag('--labels', folders.join(','))!.split(','), width = Number(flag('--width', '700'));
const only = flag('--prefix', '')!, colliders = args.includes('--colliders');
const art = new ArtLibrary();
const names = fs.readdirSync(folders[0]).filter(n => n.endsWith('.pms') && n.startsWith(only) && folders.every(f => fs.existsSync(path.join(f, n)))).sort();
const groups = new Map<string, string[]>();
for (const name of names) { const mode = name.split('-')[0]; (groups.get(mode) ?? groups.set(mode, []).get(mode)!).push(name); }
for (const [mode, list] of groups) {
  const tiles = [];
  for (const name of list) for (let k = 0; k < folders.length; k++) {
    const map = parsePmsFull(fs.readFileSync(path.join(folders[k], name)));
    tiles.push({ ...await renderMapImage(map, art, { width, colliders }), label: labels[k] + ' · ' + path.parse(name).name + ' · ' + map.polygons.length + ' polygons · ' +
      map.props.filter(p => p.active).length + ' props' });
  }
  const sheet = await writeSheet(prefix + '-' + mode + '.png', tiles, folders.length);
  console.log('Wrote', prefix + '-' + mode + '.png', sheet.width + 'x' + sheet.height);
}
process.exit(0);
