import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement, type ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { drawBareTerrain } from '../src/client/components/BareTerrain';
import { MapStage } from '../src/client/components/MapStage';
import { STAGE_OVERLAYS } from '../src/client/renderer/types';
import { fitToScreen } from '../src/client/utils/fitToScreen';
import { createEmptyMap, makeQuadPolys } from '../src/shared/emptyMap';
import { POLY_TYPES } from '../src/shared/soldatConstants';

const map = createEmptyMap();
map.polygons = [
  ...makeQuadPolys(0,0,50,100),
  ...makeQuadPolys(40,0,100,100,{polyType:5}),
  ...makeQuadPolys(200,0,250,100,{polyType:3}),
  ...makeQuadPolys(300,0,350,100,{polyType:24}),
];
const frame = {left:0, top:0, right:350, bottom:100, width:350, height:100};
const render = (options: Partial<ComponentProps<typeof MapStage>>) =>
  renderToStaticMarkup(createElement(MapStage, {map,frame,...options}));

test('the polygon types are named under both the textured picture and the bare terrain, and only when asked for', () => {
  assert.equal(STAGE_OVERLAYS.showPolyTypes || STAGE_OVERLAYS.showWireframe || STAGE_OVERLAYS.showOutline, false);
  assert.doesNotMatch(render({}), /Polygon types on the map/);
  for (const geometryOnly of [false,true]) {
    const html = render({geometryOnly,overlays:{...STAGE_OVERLAYS,showPolyTypes:true}});
    assert.equal(html.includes('data-render='), !geometryOnly);
    assert.match(html, /Polygon types on the map/);
    // Special types only: neither plain terrain nor a background face has a colour of its own on the map
    assert.deepEqual([...html.matchAll(/background-color:(#[0-9a-f]+)/g)].map(m => m[1]), [POLY_TYPES[5].color, POLY_TYPES[3].color]);
    assert.match(html, /Deadly/);
  }
});

test('each picture of a stage says what it shows', () => {
  const pictures = (html: string) => [...html.matchAll(/<canvas role="img" aria-label="([^"]+)"/g)].map(m => m[1]);
  // Until the textures are there the bare terrain stands in for them
  assert.deepEqual(pictures(render({})), ['Map with textures and scenery', 'Terrain preview']);
  assert.deepEqual(pictures(render({geometryOnly:true})), ['Terrain preview']);
});

test('a picture has one pixel for every pixel of the screen under it, and is emptied only for another size', () => {
  const before = globalThis.window;
  try {
    const canvas = {sizes:0, w:0, h:0, get width() { return this.w; }, set width(n) { this.w = n; this.sizes++; }, get height() { return this.h; }, set height(n) { this.h = n; }};
    const size = (ratio: number | undefined, w: number, h: number) => {
      globalThis.window = {devicePixelRatio:ratio} as never;
      fitToScreen(canvas as never, {w,h});
      return [canvas.w,canvas.h];
    };
    assert.deepEqual(size(1,1098,597.6), [1098,598]);
    size(1,1098,597.6);
    assert.equal(canvas.sizes, 1);
    assert.deepEqual(size(1.5,1000,600), [1500,900]);
    assert.deepEqual(size(undefined,1000,600), [1000,600]);
    // Very large screens stay within what the graphics card can hold, in the same shape
    assert.deepEqual(size(3,2000,1000), [4096,2048]);
    assert.deepEqual(size(1,0.2,600), [1,600]);
  } finally { globalThis.window = before; }
});

test('the bare terrain is drawn for the part in view, over the background of the game', () => {
  const calls: Array<{op:string; args:unknown[]}> = [];
  const stops: unknown[][] = [];
  const state: Record<string, unknown> = {};
  const ctx = new Proxy(state, {
    get: (target, name: string) => name in target ? target[name] : (...args: unknown[]) => {
      calls.push({op:name,args:name === 'fill' ? [target.fillStyle] : args});
      return name === 'createLinearGradient' ? {addColorStop:(...stop: unknown[]) => { stops.push(stop); }} : undefined;
    },
  }) as unknown as CanvasRenderingContext2D;
  const colours = {...map, sectorsDivision:20, bgColorTop:{r:1,g:2,b:3,a:255}, bgColorBtm:{r:4,g:5,b:6,a:255}};
  // Two pixels for one world unit; the Deadly quad and the two on the right lie outside
  drawBareTerrain(ctx, colours, {left:-10,top:-20,right:30,bottom:80}, 80, 200);
  assert.deepEqual(calls.find(c => c.op === 'createLinearGradient')?.args, [0,(-500+20)*2,0,(500+20)*2]);
  assert.deepEqual(stops, [[0,'rgb(1 2 3)'],[1,'rgb(4 5 6)']]);
  assert.deepEqual(calls.find(c => c.op === 'fillRect')?.args, [0,0,80,200]);
  assert.equal(calls.filter(c => c.op === 'fill').length, 2);
  assert.deepEqual(calls.filter(c => c.op === 'moveTo').map(c => c.args), [[20,40],[20,40]]);
  const [first] = map.polygons, mean = (channel:'r'|'g'|'b') => Math.round(first.vertices.reduce((sum,v) => sum + v.color[channel],0) / 3);
  assert.deepEqual(calls.find(c => c.op === 'fill')?.args, [`rgb(${mean('r')} ${mean('g')} ${mean('b')} / 1)`]);
  // Nothing is drawn for polygons past any of the four sides of the view
  for (const [left,top] of [[-9000,0],[9000,0],[0,-9000],[0,9000]]) {
    calls.length = 0;
    drawBareTerrain(ctx, colours, {left,top,right:left+500,bottom:top+500}, 100, 100);
    assert.deepEqual(calls.map(c => c.op), ['createLinearGradient','fillRect']);
  }
});
