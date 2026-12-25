// Paths of rated maps of a mode, evenly spread over the list, as layout maps for trial drawings.
//   node --import tsx scripts/ai/mapgen/layout-maps.ts MODE COUNT [SKIP]
import fs from 'node:fs';
import { parsePmsFull } from '../../../src/shared/pmsParser';
import { rasterFrame } from '../../../src/shared/mapgen/raster';
import { libraryJobs } from './export-dataset';

const [mode, countText, skipText] = process.argv.slice(2), count = Number(countText), skip = Number(skipText ?? 0);
const { jobs } = await libraryJobs();
const liked = jobs.filter(j => j.mode === mode && j.stars >= 4).sort((a, b) => a.key < b.key ? -1 : 1);
const seen = new Set<number>(), out: string[] = [];
for (let i = skip; i < liked.length && out.length < count; i += Math.max(1, Math.floor((liked.length - skip) / (count + 1)))) {
  const job = liked[i];
  if (seen.has(job.family)) continue;
  const frame = rasterFrame(parsePmsFull(fs.readFileSync(job.path)).polyBounds);
  if (!frame || frame.width * frame.height > 1_000_000) continue;
  seen.add(job.family);
  out.push(job.path.replace(/\\/g, '/'));
}
console.log(out.join(','));
process.exit(0);
