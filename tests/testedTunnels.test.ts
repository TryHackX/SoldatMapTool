import test from 'node:test';
import assert from 'node:assert/strict';
import { loadTestedTunnel, TESTED_TUNNELS, type TestedTunnel } from './fixtures/tunnels';
import { createTunnelMap, generateClimbTunnel, NEW_TUNNEL_SETTINGS } from '../src/shared/climbTunnel';
import { parsePmsFull, serializePms } from '../src/shared/pmsParser';
import { runPmsTunnelTrial, runTunnelTrial } from '../src/client/editor/tunnelTrial';
import { sketchExample } from '../src/client/editor/tunnelBlueprint';
import { findPolyJunctions } from '../src/shared/polyJunctions';
import { validateMapDocument } from '../src/shared/mapValidator';
import { EditorDocument } from '../src/client/editor/EditorDocument';
import { probableMode } from '../src/client/editor/choiceHistory';
import { createTunnelProject } from '../src/shared/tunnelProject';

test('a climb map needs no Bravo start, with its tunnel project or finished, while a CTF map is warned about a missing one',()=>{
  const {settings,path,name}=loadTestedTunnel('hills');
  const draft=generateClimbTunnel(settings,path);
  const map=createTunnelMap(draft,settings,{title:name,texture:'default.bmp'});
  const recipe=createTunnelProject(draft,settings,path);
  const issues=(target:typeof map,baseName:string=name)=>{
    const open=new EditorDocument({map:target,initialBaseName:baseName}).getSnapshot();
    return validateMapDocument(target,{mapBaseName:baseName,climb:probableMode(open)==='climb'}).map(i=>i.id);
  };
  assert.ok(!issues(map).includes('ctf_missing_bravo_spawn'));
  assert.ok(!issues({...map,editorTunnels:[recipe]},'ctf_new').includes('ctf_missing_bravo_spawn'));
  assert.ok(issues(map,'ctf_new').includes('ctf_missing_bravo_spawn'));
  assert.ok(issues({...map,spawnpoints:map.spawnpoints.filter(p=>p.team!==6)}).includes('ctf_missing_bravo_flag'));
});

for (const key of Object.keys(TESTED_TUNNELS) as TestedTunnel[]) {
  test('the ' + key + ' starter reaches the flag after PMS export', () => {
    const { settings, method, path, name } = loadTestedTunnel(key);
    assert.equal(settings.profileSource, 'builtin');
    const draft = generateClimbTunnel(settings, method === 'draw' ? path : undefined);
    assert.ok(draft.validation.ok, draft.validation.reason);
    const map = createTunnelMap(draft, settings, { title: name, texture: 'default.bmp' });
    const saved = parsePmsFull(serializePms(map));
    assert.deepEqual(findPolyJunctions(saved.polygons), []);
    const run = runTunnelTrial(saved, draft.centerline, draft.footholds);
    assert.ok(run.reached, run.reason);
  });
}

const SEEDS = Array.from({ length: 10 }, (_, i) => i * 7919 + 123);

for (const [direction, least] of [['up', 9], ['winding', 8]] as const) {
  test('an automatic route ' + direction + ' can be finished in at least ' + least + ' of 10 versions', () => {
    const stopped = SEEDS.filter(seed => {
      const settings = { ...NEW_TUNNEL_SETTINGS, direction, seed };
      const draft = generateClimbTunnel(settings);
      const map = createTunnelMap(draft, settings, { title: direction, texture: 'default.bmp' });
      return !runPmsTunnelTrial(map, draft.centerline, draft.footholds).reached;
    });
    assert.ok(SEEDS.length - stopped.length >= least, 'stopped in the versions ' + stopped);
  });
}

test('a soldier who drops from the spawn or stands at the flag of a steep route does not land on ground that hurts', () => {
  for (const seed of [123, 8042, 31799, 79313]) {
    const settings = { ...NEW_TUNNEL_SETTINGS, seed };
    const draft = generateClimbTunnel(settings, sketchExample({ x: 0, y: 0 }, settings.clearance));
    for (const { x, y, team } of draft.spawnpoints) for (const step of [-15, 0, 15]) {
      let ground: { y: number; type: number } | undefined;
      for (const { vertices, polyType: type } of draft.polygons) vertices.forEach((a, i) => {
        const b = vertices[(i + 1) % 3];
        if (Math.min(a.x, b.x) > x + step || Math.max(a.x, b.x) <= x + step) return;
        const at = a.y + (b.y - a.y) * (x + step - a.x) / (b.x - a.x);
        if (at > y && (!ground || at < ground.y)) ground = { y: at, type };
      });
      assert.ok(ground && ![5, 6, 7].includes(ground.type), `version ${seed}, team ${team}: ground type ${ground?.type}`);
    }
  }
});
