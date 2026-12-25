import assert from 'node:assert/strict';
import test from 'node:test';
import { decodeProjectFile, encodeProjectFile } from '../src/client/editor/projectFile';
import { loadTestedTunnel } from './fixtures/tunnels';
import { runPmsTunnelTrial } from '../src/client/editor/tunnelTrial';
import { createTunnelMap, generateClimbTunnel, hasTunnelClearance, NEW_TUNNEL_SETTINGS } from '../src/shared/climbTunnel';
import { hasInwardNormals, polygonSignedArea2 } from '../src/shared/pmsCompiler';
import { parsePmsFull, serializePms, SOLDAT_MAP_LIMITS } from '../src/shared/pmsParser';
import { doesPolyCollideSoldier } from '../src/shared/soldatConstants';
import { createTunnelProject, rebuildTunnelSection } from '../src/shared/tunnelProject';
import { isTunnelSettings } from '../src/shared/tunnelSketch';

const karst = { ...NEW_TUNNEL_SETTINGS, rockStyle: 'karst' as const };
const header = { title: 'Cave test', texture: 'default.bmp' };
const shaft = [{x:0,y:600}, {x:0,y:-100}];
const line = [{x:0,y:0}, {x:1800,y:0}];

test('karst hollows out real vaults over the same pencil line and keeps legacy projects reproducible', () => {
  const old = generateClimbTunnel(NEW_TUNNEL_SETTINGS, line);
  const classic = generateClimbTunnel({ ...karst, rockStyle: 'classic' }, line);
  const cave = generateClimbTunnel(karst, line);
  assert.ok(cave.validation.ok);
  assert.deepEqual(classic, old);
  assert.deepEqual(cave.centerline, classic.centerline);
  assert.deepEqual(cave.spawnpoints, classic.spawnpoints);
  assert.deepEqual(cave.stations.map(s => s.right), classic.stations.map(s => s.right));
  assert.ok(cave.stations.every((s, i) => s.left.y <= classic.stations[i].left.y));
  assert.ok(cave.stations.some((s, i) => s.left.y < classic.stations[i].left.y - 10));
  assert.ok(isTunnelSettings(karst));
  assert.equal(isTunnelSettings({...karst, rockStyle:'invalid'}), false);
  const map = createTunnelMap(cave, karst, header);
  const project = createTunnelProject(cave, karst, line);
  const reopened = decodeProjectFile(encodeProjectFile('ctf_kz_cave',{...map,editorTunnels:[project]}));
  assert.deepEqual(reopened.map.editorTunnels![0].settings, karst);
  assert.deepEqual(generateClimbTunnel(reopened.map.editorTunnels![0].settings, line).polygons, cave.polygons);
  const result = rebuildTunnelSection(reopened.map, reopened.map.editorTunnels![0], 3, {widthOffset:8});
  assert.ok(result.ok);
  assert.ok(result.changedPolygons > 0 && result.changedPolygons < map.polygons.length / 2);
});

test('karst veins spend only spare polygons, preserve collisions and leave clearance in narrow shafts', () => {
  const plain = generateClimbTunnel({...karst, decorationBudget:0}, line);
  const marked = generateClimbTunnel(karst, line, plain.polygons.length + 4);
  assert.ok(marked.validation.ok);
  assert.equal(marked.chamberReport?.decorations, 4);
  assert.deepEqual(marked.polygons.slice(0,-4), plain.polygons);
  assert.ok(marked.polygons.slice(-4).every(p => !doesPolyCollideSoldier(p.polyType, 1, false)));
  assert.equal(generateClimbTunnel(karst, line, 70).validation.reason, 'limit');
  const narrow = generateClimbTunnel({...karst, seed:215, clearance:80, roughness:100, difficulty:'expert'}, shaft);
  assert.ok(narrow.validation.ok);
  assert.ok(hasTunnelClearance(narrow.centerline, narrow.polygons, 10));
});

test('after saving PMS the pilot reaches all four automatic destinations, three reference routes and a vertical exit', () => {
  const cases = [
    ...(['up','down','across','winding'] as const).map(direction => ({name:direction, settings:{...karst,direction}, path:undefined})),
    ...(['hills','spiral','winding'] as const).map(name => {
      const recipe = loadTestedTunnel(name);
      return {name:recipe.name, settings:{...recipe.settings, rockStyle:karst.rockStyle},
        path:recipe.method === 'draw' ? recipe.path : undefined};
    }),
    {name:'shaft', settings:karst, path:shaft},
  ];
  for (const {name, settings, path} of cases) {
    const draft = generateClimbTunnel(settings, path);
    assert.ok(draft.validation.ok, name);
    const map = createTunnelMap(draft, settings, header);
    const bytes = serializePms(map);
    const restored = parsePmsFull(bytes);
    assert.deepEqual(serializePms(restored), bytes);
    assert.equal(restored.parseWarnings.length, 0);
    assert.ok(restored.polygons.length <= SOLDAT_MAP_LIMITS.maxPolys);
    assert.ok(restored.polygons.every(p => hasInwardNormals(p) && polygonSignedArea2(...p.vertices) > 0));
    assert.ok(hasTunnelClearance(draft.centerline, restored.polygons, 10));
    const indexed = new Set(restored.sectorsPolys?.flatMap(s => Array.from(s)));
    assert.ok(restored.polygons.every((p, i) => indexed.has(i + 1) === (p.polyType !== 3)));
    const trial = runPmsTunnelTrial(map, draft.centerline, draft.footholds);
    assert.ok(trial.reached, name + ' ' + trial.reason);
  }
});
