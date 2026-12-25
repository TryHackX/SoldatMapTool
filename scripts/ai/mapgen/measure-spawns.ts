// How the starts, flags and kits of maps lie against each other: library maps or a folder of drawings.
//   node --import tsx scripts/ai/mapgen/measure-spawns.ts --library 300 --mode ctf
//   node --import tsx scripts/ai/mapgen/measure-spawns.ts --folder DIR [--prefix ctf-]
import type { PmsMapData } from '../../../src/shared/pmsParser';
import { measureMaps, quantile as q } from './measure';

type P = { x: number; y: number };
const mean = (list: P[]) => ({ x: list.reduce((a, p) => a + p.x, 0) / list.length, y: list.reduce((a, p) => a + p.y, 0) / list.length });
const far = (a: P, b: P) => Math.hypot(a.x - b.x, a.y - b.y);
const rows: Record<string, number>[] = [];
function measure(map: PmsMapData) {
  const of = (team: number) => map.spawnpoints.filter(s => s.active && s.team === team).map(s => ({ x: s.x, y: s.y }));
  const alpha = of(1), bravo = of(2), b = map.polyBounds, W = Math.max(1, b.width), D = Math.hypot(b.width, b.height);
  const row: Record<string, number> = { alpha: alpha.length, bravo: bravo.length, flags: of(5).length + of(6).length, yellow: of(14).length,
    neutral: of(0).length, kits: [7, 8, 9, 10, 11, 12, 13, 15, 16].reduce((n, t) => n + of(t).length, 0) };
  if (alpha.length && bravo.length) {
    const ca = mean(alpha), cb = mean(bravo);
    row.sepX = Math.abs(ca.x - cb.x) / W;
    row.sep = far(ca, cb) / D;
    const wrong = alpha.filter(p => far(p, cb) < far(p, ca)).length + bravo.filter(p => far(p, ca) < far(p, cb)).length;
    row.mixed = wrong / (alpha.length + bravo.length);
    row.nearestEnemy = Math.min(...alpha.map(p => Math.min(...bravo.map(o => far(p, o)))));
    row.oneStart = Math.min(alpha.length, bravo.length) <= 1 ? 1 : 0;
    row.spreadOwn = (alpha.reduce((a, p) => a + far(p, ca), 0) / alpha.length + bravo.reduce((a, p) => a + far(p, cb), 0) / bravo.length) / 2 / D;
    const fa = of(5), fb = of(6);
    if (fa.length && fb.length) {
      row.flagHome = (Number(far(fa[0], ca) < far(fa[0], cb)) + Number(far(fb[0], cb) < far(fb[0], ca))) / 2;
      row.flagToOwn = (far(fa[0], ca) + far(fb[0], cb)) / 2 / D;
      row.flagSepX = Math.abs(fa[0].x - fb[0].x) / W;
      // Every start on the side of its own flag: nearer to it than to the other one.
      row.ownSide = alpha.every(p => far(p, fa[0]) <= far(p, fb[0])) && bravo.every(p => far(p, fb[0]) <= far(p, fa[0])) ? 1 : 0;
    }
  }
  let stacked = 0, kits = 0;
  for (const team of [7, 8, 9, 10, 11, 12, 13, 15, 16]) {
    const list = of(team);
    kits += list.length;
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) if (far(list[i], list[j]) < 24) stacked++;
  }
  row.stackedKits = stacked;
  const all = alpha.concat(bravo, of(0), of(3), of(4));
  let twins = 0;
  for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) if (far(all[i], all[j]) < 12) twins++;
  row.stackedStarts = twins;
  rows.push(row);
  return true;
}
const counted = await measureMaps(300, measure);
const col = (name: string) => rows.map(r => r[name]).filter(v => v !== undefined && Number.isFinite(v));
const line = (name: string, digits = 2) => { const v = col(name); return name + ' ' + [.1, .5, .9].map(f => q(v, f).toFixed(digits)).join('/'); };
const share = (name: string, test: (v: number) => boolean) => { const v = col(name); return v.length ? (100 * v.filter(test).length / v.length).toFixed(0) + '%' : '-'; };
console.log(counted,
  '| both teams', col('sepX').length, '| 10th/median/90th:', line('sepX'), '|', line('mixed'), '|', line('nearestEnemy', 0), '|', line('flagToOwn'), '|', line('flagSepX'));
console.log('   maps with any start nearer the other team', share('mixed', v => v > 0), '| mixed over 20%', share('mixed', v => v > .2), '| flag at its own team', share('flagHome', v => v === 1),
  '| enemy starts within 100 units', share('nearestEnemy', v => v < 100), '| maps with stacked kits', share('stackedKits', v => v > 0), '| stacked starts', share('stackedStarts', v => v > 0),
  '| yellow flag', share('yellow', v => v > 0), '| starts per team median', q(col('alpha'), .5) + '/' + q(col('bravo'), .5),
  '| a team with one start', share('oneStart', v => v === 1), '| every start on the side of its own flag', share('ownSide', v => v === 1), '| kits median', q(col('kits'), .5));
process.exit(0);
