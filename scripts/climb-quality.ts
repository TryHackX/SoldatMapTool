import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { generateClimbTunnel, createTunnelMap, hasTunnelClearance, NEW_TUNNEL_SETTINGS, type TunnelPoint, type TunnelSettings } from '../src/shared/climbTunnel';
import { loadTestedTunnel, spiralPath, type TestedTunnel } from '../tests/fixtures/tunnels';
import { sketchExample } from '../src/client/editor/tunnelBlueprint';
import { findPolyJunctions } from '../src/shared/polyJunctions';
import { createTunnelProject } from '../src/shared/tunnelProject';
import { prepareProjectTrial } from '../src/client/editor/projectTrialRoute';
import { runTunnelTrial } from '../src/client/editor/tunnelTrial';
import { hasInwardNormals, polygonSignedArea2 } from '../src/shared/pmsCompiler';
import { parsePmsFull, serializePms, SOLDAT_MAP_LIMITS, soldatCrc32 } from '../src/shared/pmsParser';

interface QualityCase {
  name: string;
  example: TestedTunnel;
  path?: (original: TunnelPoint[]) => TunnelPoint[];
  expected: 'flag' | 'valid' | 'tight';
}

const cases: QualityCase[] = [
  {name:'hills', example:'hills', expected:'flag'},
  {name:'caldera', example:'caldera', expected:'flag'},
  {name:'switchbacks', example:'winding', expected:'flag'},
  {name:'spiral-clockwise', example:'spiral', expected:'flag'},
  {name:'spiral-counterclockwise', example:'spiral', path:line=>line.map(p=>({x:-p.x,y:p.y})), expected:'valid'},
  {name:'shaft-up', example:'hills', path:()=>[{x:0,y:400},{x:0,y:-350}], expected:'valid'},
  {name:'natural-shaft-up', example:'caldera', path:()=>[{x:0,y:400},{x:0,y:-350}], expected:'flag'},
  {name:'nearby-passages', example:'winding', path:()=>[{x:0,y:0},{x:220,y:0},{x:250,y:6},{x:220,y:12},{x:0,y:12}], expected:'tight'},
];

function roundTrip(map: ReturnType<typeof createTunnelMap>) {
  const bytes = serializePms(map), decoded = parsePmsFull(bytes);
  const invalidFaces = decoded.polygons.filter(p=>polygonSignedArea2(...p.vertices)<=0 || !hasInwardNormals(p)).length;
  const sectors = decoded.sectorsPolys ?? [];
  const indexed = new Set(sectors.flatMap(s=>Array.from(s)));
  const pms = {crc32:soldatCrc32(bytes)>>>0, byteExact:Buffer.from(bytes).equals(Buffer.from(serializePms(decoded))),
    warnings:decoded.parseWarnings, invalidFaces, indexedPolygons:indexed.size,
    sectorMismatches:decoded.polygons.filter((p, i) => indexed.has(i + 1) !== (p.polyType !== 3)).length};
  const valid = !invalidFaces && !pms.warnings.length && pms.byteExact && decoded.polygons.length<=SOLDAT_MAP_LIMITS.maxPolys &&
    !pms.sectorMismatches && pms.indexedPolygons === decoded.polygons.filter(p => p.polyType !== 3).length;
  return {decoded,pms,valid};
}

function measure(item: QualityCase) {
  const recipe = loadTestedTunnel(item.example);
  const path = item.path ? item.path(recipe.path) : recipe.method==='draw' ? recipe.path : undefined;
  const start = performance.now();
  const draft = generateClimbTunnel(recipe.settings,path);
  const generationMs = +(performance.now()-start).toFixed(2);
  const base = {shape:item.name, seed:recipe.settings.seed, settings:recipe.settings, path:path ?? null, expected:item.expected,
    generationMs, validation:draft.validation, polygons:draft.polygons.length};
  if (!draft.validation.ok) return {...base, pms:null, pilot:null, passed:item.expected===draft.validation.reason && !draft.polygons.length};
  const project = createTunnelProject(draft,recipe.settings,path);
  const {decoded,pms,valid} = roundTrip(createTunnelMap(draft,recipe.settings,{title:item.name,texture:'default.bmp'}));
  const {request} = prepareProjectTrial(decoded,project,undefined,'map');
  const trialStart = performance.now();
  const trial = runTunnelTrial(request.map,request.centerline,request.footholds,undefined,request.splitAnchors);
  const pilot = {reached:trial.reached, reason:trial.reason, elapsedSeconds:trial.ticks/60, progress:trial.progress,
    runtimeMs:+(performance.now()-trialStart).toFixed(2), trace:trial.trace, splits:trial.splits};
  return {...base,pms,pilot,passed:item.expected!=='tight' && (item.expected!=='flag' || pilot.reached) && valid};
}

/** Separate geometry coverage from actual pilot runs. Neither suite writes PMS files to the game. */
function stressCaves() {
  const failures: {name:string; reason:string}[] = [];
  let geometryCases = 0, shaftRuns = 0, peakPolygons = 0;
  function check(name:string, settings:TunnelSettings, path?:TunnelPoint[], run=false) {
    if (run) shaftRuns++; else geometryCases++;
    const draft = generateClimbTunnel(settings,path);
    if (!draft.validation.ok) return failures.push({name,reason:draft.validation.reason!});
    const {decoded,valid} = roundTrip(createTunnelMap(draft,settings,{title:'Cave audit',texture:'default.bmp'}));
    peakPolygons = Math.max(peakPolygons,decoded.polygons.length);
    if (!valid) failures.push({name,reason:'PMS round-trip'});
    if (!hasTunnelClearance(draft.centerline,decoded.polygons,10)) failures.push({name,reason:'clearance'});
    if (findPolyJunctions(decoded.polygons).length) failures.push({name,reason:'contact'});
    if (run) {
      const trial = runTunnelTrial(decoded,draft.centerline,draft.footholds);
      if (!trial.reached) failures.push({name,reason:trial.reason ?? 'flag'});
    }
  }
  for (const seed of [0,1,25,35,95,123,215,240,610,1370,2147483647]) {
    for (const [clearance,roughness,difficulty] of [[80,100,'expert'],[132,52,'race'],[220,20,'relaxed']] as const) {
      const settings:TunnelSettings = {...NEW_TUNNEL_SETTINGS,rockStyle:'karst',seed,clearance,roughness,difficulty,decorationBudget:160};
      const id = seed + '-' + clearance + '-';
      for (const direction of ['up','down','across','winding'] as const) check(id+direction,{...settings,direction});
      check(id+'spiral',settings,spiralPath(clearance));
      check(id+'hills',settings,sketchExample({x:0,y:0},clearance));
      check(id+'shaft',settings,[{x:0,y:600},{x:0,y:-100}]);
      check(id+'elbow',settings,[{x:0,y:100},{x:250,y:100},{x:250,y:-220},{x:0,y:-220}]);
    }
  }
  for (const key of ['hills','caldera','default'] as const) {
    const base = key==='default' ? NEW_TUNNEL_SETTINGS : loadTestedTunnel(key).settings;
    for (const y of [150,300,500,700,750,810,1000,1200]) {
      check(key+'-shaft-'+y,{...base,rockStyle:'karst'},[{x:0,y},{x:0,y:0}],true);
    }
  }
  return {geometryCases,shaftRuns,peakPolygons,failures};
}

const args = process.argv.slice(2);
const unknown = args.find(arg => arg.startsWith('-') && arg !== '--stress');
if (unknown) {
  console.error(`Unknown option ${unknown}. Use: npm run quality:climb -- [--stress] [result.json]`);
  process.exit(1);
}
const results = cases.map(measure);
const stress = args.includes('--stress') ? stressCaves() : undefined;
const output = resolve(args.find(arg => arg !== '--stress') ?? 'exports/climb-quality.json');
await mkdir(dirname(output),{recursive:true});
await writeFile(output,JSON.stringify({version:1, runtime:process.version, measuredAt:new Date().toISOString(), results, stress},null,2));
console.table(results.map(({shape,polygons,generationMs,validation,pilot,passed})=>({shape,polygons,generationMs,
  clearance:validation.ok ? +validation.minClearance.toFixed(1) : null, pilot:pilot ? pilot.reached ? 'flag' : pilot.reason : validation.reason,
  seconds:pilot ? +pilot.elapsedSeconds.toFixed(2) : null, passed})));
if (stress) console.log(stress);
console.log(output);
if (results.some(r=>!r.passed) || stress?.failures.length) process.exitCode=1;
