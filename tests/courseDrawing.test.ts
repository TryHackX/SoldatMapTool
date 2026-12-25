import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_COURSE, drawCourse, sampleCoursePath } from '../src/shared/courseGenerator';

test('drawn course uses world distance independent of mouse event frequency and safe endpoints', () => {
  const line = [{x:0,y:0},{x:600,y:0}];
  const dense = Array.from({length:61}, (_,i) => ({x:i*10,y:0}));
  assert.deepEqual(sampleCoursePath(line,60), sampleCoursePath(dense,60));
  for (const [key, type] of [['deadly',5],['hurt',7],['bounce',18]] as const) {
    const settings = {...DEFAULT_COURSE, deadly:0, hurt:0, bounce:0, [key]:100};
    const polys = drawCourse(dense, settings);
    assert.ok(polys.some(p => p.polyType === type));
    assert.equal(polys[0].polyType,0);
    assert.equal(polys.at(-1)!.polyType,0);
    assert.deepEqual(polys, drawCourse(line, settings));
  }
  assert.deepEqual(sampleCoursePath([{x:0,y:0},{x:1e7,y:0}],36), []);
  assert.deepEqual(drawCourse([{x:1,y:4},{x:1,y:4}],DEFAULT_COURSE),[]);
});

test('no deadly pit or hurt tile covers a route endpoint or the room to stand on it, in either direction', () => {
  // Standing room above an end tile: a soldier is 14 units tall and 7 wide
  const endRegions = (path: Array<{x:number;y:number}>, spacing: number) => {
    const half = Math.min(180, Math.max(36, spacing)) * 0.78 / 2 + 3.5;
    return [path[0], path.at(-1)!].map(p => ({left:p.x-half,right:p.x+half,top:p.y-14,bottom:p.y+14}));
  };
  const hazardsOnEnds = (path: Array<{x:number;y:number}>, settings: typeof DEFAULT_COURSE) => {
    const regions = endRegions(path, settings.spacing);
    return drawCourse(path, settings).filter(poly => poly.polyType === 5 || poly.polyType === 7).filter(poly => {
      const xs = poly.vertices.map(v => v.x), ys = poly.vertices.map(v => v.y);
      return regions.some(r => Math.min(...xs) < r.right && Math.max(...xs) > r.left && Math.min(...ys) < r.bottom && Math.max(...ys) > r.top);
    }).length;
  };
  const pits = {...DEFAULT_COURSE, seed:9, spacing:56, deadly:100, hurt:0, bounce:0};
  // Straight up and straight down: the pit 50 units under the middle platform reached the lower end tile
  const up = [{x:0,y:0},{x:0,y:-112}];
  for (const path of [up, [...up].reverse()]) {
    assert.ok(drawCourse(path, pits).length > 0, 'the route still draws');
    assert.equal(hazardsOnEnds(path, pits), 0, JSON.stringify(path));
  }
  // A longer climb keeps its pits away from the ends
  const climb = [{x:0,y:0},{x:40,y:-600}];
  for (const path of [climb, [...climb].reverse()]) {
    assert.ok(drawCourse(path, pits).some(p => p.polyType === 5), 'pits remain in the middle');
    assert.equal(hazardsOnEnds(path, pits), 0, JSON.stringify(path));
  }
  // Level route whose last step is short: a hurt tile beside the finish overlapped it
  for (let seed = 1; seed <= 40; seed++) {
    const hurt = {...DEFAULT_COURSE, seed, deadly:0, hurt:100, bounce:0};
    for (const length of [630, 640, 650]) {
      const line = [{x:0,y:0},{x:length,y:0}];
      for (const path of [line, [...line].reverse()]) assert.equal(hazardsOnEnds(path, hurt), 0, `seed ${seed} length ${length}`);
    }
  }
});
