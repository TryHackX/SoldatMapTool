import assert from 'node:assert/strict';
import test from 'node:test';
import {
  drawnPart, findPaper, firstThreshold, hasClearGround, isGrey, looksDark, partOf, turned, withoutPaper, type Pixels, type Rgb,
} from '../src/client/editor/drawingCleanup';

const WIDTH = 640, HEIGHT = 480;
type Look = { paper: Rgb; ink?: Rgb; red?: Rgb; strength?: number; light?: (x: number, y: number) => number; grain?: number; fill?: Rgb };

/** What is drawn at a place: a wavy ground, a box, and a slanting red line */
function part(x: number, y: number): 'ink' | 'red' | 'below' | null {
  const ground = 330 + 40 * Math.sin(x / 60);
  if (x > 60 && x < 580 && Math.abs(y - ground) <= 2) return 'ink';
  if (x >= 200 && x <= 330 && y >= 120 && y <= 190 && (x < 203 || x > 327 || y < 123 || y > 187)) return 'ink';
  if (y > 80 && y < 220 && Math.abs(x - y - 330) <= 2) return 'red';
  return y > ground ? 'below' : null;
}

/** A made-up scan: paper, a drawing on it, the light over it and the grain of the camera. */
function scan({ paper, ink = [50, 50, 56], red = [200, 40, 40], strength = 0.7, light = () => 1, grain = 0, fill }: Look): Pixels {
  let seed = 5;
  const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 2 * grain;
  const data = new Uint8ClampedArray(WIDTH * HEIGHT * 4);
  for (let y = 0, i = 0; y < HEIGHT; y++) for (let x = 0; x < WIDTH; x++, i += 4) {
    const what = part(x, y), color = what === 'ink' ? ink : what === 'red' ? red : what === 'below' ? fill : undefined, n = noise();
    for (let c = 0; c < 3; c++) data[i + c] = (color ? paper[c] + (color[c] - paper[c]) * (what === 'below' ? 1 : strength) : paper[c]) * light(x, y) + n;
    data[i + 3] = 255;
  }
  return { data, width: WIDTH, height: HEIGHT };
}

const alphaAt = ({ data, width }: Pixels, x: number, y: number) => data[(y * width + x) * 4 + 3];
/** How much of the lines is left, and how many pixels of the bare paper too */
function judge(left: Pixels) {
  let lines = 0, kept = 0, dirt = 0;
  for (let y = 0; y < HEIGHT; y++) for (let x = 0; x < WIDTH; x++) {
    const what = part(x, y), seen = alphaAt(left, x, y) > 127;
    if (what === 'ink' || what === 'red') { lines++; if (seen) kept++; } else if (seen) dirt++;
  }
  return { kept: kept / lines, dirt };
}
function cleaned(picture: Pixels, light = looksDark(picture), chosen?: Rgb) {
  const paper = findPaper(picture, light, chosen);
  return { paper, left: withoutPaper(picture, paper, firstThreshold(paper, picture.width)) };
}
const good = (left: Pixels, name: string) => {
  const { kept, dirt } = judge(left);
  assert.ok(kept > 0.98, `${name}: ${Math.round(kept * 100)} % of the lines are left`);
  assert.ok(dirt < 20, `${name}: ${dirt} pixels of paper are left`);
};

test('the paper goes and the drawing stays, on white and on coloured paper', () => {
  const papers: Array<[string, Rgb]> = [['white', [247, 246, 243]], ['yellow', [238, 214, 140]], ['green', [170, 205, 172]]];
  for (const [name, paper] of papers) {
    const picture = scan({ paper, grain: 6 }), { paper: found, left } = cleaned(picture);
    good(left, name);
    found.color.forEach((c, i) => assert.ok(Math.abs(c - paper[i]) < 8, `${name}: the paper is ${found.color}`));
  }
});

test('a shadow across the sheet stays paper, with a soft and with a sharp edge', () => {
  const lights: Array<[string, Look['light']]> = [
    ['darker towards a corner', (x, y) => 1 - 0.45 * (x / WIDTH) * (y / HEIGHT)],
    ['the shadow of a hand', (x, y) => 1 - 0.45 / (1 + Math.exp(-(x + y * 0.4 - 420) / 3))],
  ];
  for (const [name, light] of lights) {
    const picture = scan({ paper: [240, 236, 228], strength: 0.45, light, grain: 5 });
    good(cleaned(picture).left, name);
    // One value for the whole picture cannot do that: paper in the shade is darker than a line in the light
    const red = (x: number, y: number) => picture.data[(y * WIDTH + x) * 4];
    assert.ok(red(WIDTH - 5, HEIGHT - 5) < red(250, 121), `${red(WIDTH - 5, HEIGHT - 5)} and ${red(250, 121)}`);
  }
});

test('a shadow is no drawing where the light burns the rest of the paper out, or where the picture has hardly any grain', () => {
  const shadow = (deep: number) => (x: number) => 1 - deep * Math.max(0, Math.min(1, (x - 250) / 150));
  for (const [name, paper, grain] of [['burnt out', [262, 262, 262], 4], ['smooth', [245, 245, 245], 2]] as Array<[string, Rgb, number]>) {
    for (const deep of [0.25, 0.5]) good(cleaned(scan({ paper, light: shadow(deep), grain })).left, `${name}, ${deep}`);
  }
});

test('chalk on a blackboard is recognised as light on dark', () => {
  const picture = scan({ paper: [34, 48, 42], ink: [225, 228, 222], red: [235, 130, 120], light: (x) => 1.3 - 0.5 * x / WIDTH, grain: 4 });
  assert.equal(looksDark(picture), true);
  const { left, paper } = cleaned(picture);
  good(left, 'board');
  assert.equal(looksDark(scan({ paper: [247, 246, 243] })), false);
  assert.equal(isGrey(picture, paper, 40), true, 'the chalk is white');
});

test('a clicked paper lets lighter lines count as well as darker ones', () => {
  const picture = scan({ paper: [168, 132, 96], ink: [60, 50, 45], red: [250, 250, 246], strength: 0.9, light: (x, y) => 1 - 0.3 * (x / WIDTH) * (y / HEIGHT), grain: 4 });
  const white = (left: Pixels) => alphaAt(left, 480, 150);
  assert.equal(white(cleaned(picture, false).left), 0, 'without the click only what is darker is a line');
  const { left } = cleaned(picture, false, [166, 131, 95]);
  good(left, 'craft paper');
  assert.equal(white(left), 255);
});

test('a drawing of another program keeps its painted areas', () => {
  for (const [name, fill] of [['grey', [128, 128, 128]], ['brown', [120, 84, 40]]] as Array<[string, Rgb]>) {
    const { left } = cleaned(scan({ paper: [255, 255, 255], strength: 1, fill }));
    const at = (450 * WIDTH + 300) * 4;
    assert.deepEqual([...left.data.slice(at, at + 4)], [...fill, 255], name);
    assert.equal(alphaAt(left, 300, 250), 0);
  }
});

test('the lines keep their own colours without the shadow and the paper, or all get one', () => {
  const picture = scan({ paper: [240, 236, 228], strength: 1, light: (x) => 1 - 0.4 * x / WIDTH }), paper = findPaper(picture, false);
  const own = withoutPaper(picture, paper, 40), one = withoutPaper(picture, paper, 40, [255, 0, 200]);
  const at = (150 * WIDTH + 480) * 4, [r, g, b] = own.data.slice(at);
  assert.ok(r > 165 && g < 45 && b < 45, `red is ${r}, ${g}, ${b}`);
  assert.deepEqual([...one.data.slice(at, at + 4)], [255, 0, 200, 255]);
  assert.equal(isGrey(picture, paper, 40), true, 'a pencil drawing with one red line');
  assert.equal(isGrey(scan({ paper: [255, 255, 255], ink: [30, 90, 200] }), findPaper(scan({ paper: [255, 255, 255], ink: [30, 90, 200] }), false), 40), false);
});

test('more is removed the higher the threshold, and dust does not count as a drawing', () => {
  const picture = scan({ paper: [247, 246, 243], strength: 0.4 }), paper = findPaper(picture, false);
  const seen = (threshold: number) => judge(withoutPaper(picture, paper, threshold)).kept;
  assert.ok(seen(40) > 0.98);
  assert.ok(seen(150) < 0.02);
  const dusty = scan({ paper: [247, 246, 243] });
  for (const [x, y] of [[4, 4], [630, 470], [10, 460]]) dusty.data.fill(20, (y * WIDTH + x) * 4, (y * WIDTH + x) * 4 + 3);
  const { left } = cleaned(dusty), { left: x, top, width, height } = drawnPart(left);
  assert.equal(alphaAt(left, 4, 4), 0);
  assert.ok(x > 45 && x < 62 && top > 70 && top < 82 && x + width > 578 && x + width < 595 && top + height > 370 && top + height < 385, JSON.stringify({ x, top, width, height }));
  assert.deepEqual(drawnPart({ data: new Uint8ClampedArray(400), width: 10, height: 10 }), { left: 0, top: 0, width: 10, height: 10 }, 'nothing drawn: nothing is cut');
});

test('a sheet cut out of a photo that shows the table around it is read as if it had been alone', () => {
  const sheet = scan({ paper: [247, 246, 243], grain: 5, light: (x) => 1 - 0.3 * x / WIDTH }), width = WIDTH + 300, height = HEIGHT + 200;
  const photo: Pixels = { data: new Uint8ClampedArray(width * height * 4), width, height };
  for (let i = 0; i < photo.data.length; i += 4) photo.data.set([70, 48, 32, 255], i);
  for (let y = 0; y < HEIGHT; y++) photo.data.set(sheet.data.subarray(y * WIDTH * 4, (y + 1) * WIDTH * 4), ((y + 90) * width + 170) * 4);
  const part = partOf(photo, { left: 170, top: 90, width: WIDTH, height: HEIGHT });
  assert.deepEqual(part, sheet);
  good(cleaned(part).left, 'the sheet alone');
});

test('a quarter turn to the right, four of them, and a ground that is clear already', () => {
  const small: Pixels = { data: new Uint8ClampedArray([1, 0, 0, 255, 2, 0, 0, 255, 3, 0, 0, 255, 4, 0, 0, 255, 5, 0, 0, 255, 6, 0, 0, 255]), width: 3, height: 2 };
  const once = turned(small);
  assert.deepEqual([once.width, once.height, [...once.data].filter((_, i) => i % 4 === 0)], [2, 3, [4, 1, 5, 2, 6, 3]]);
  assert.deepEqual(turned(turned(turned(once))), small);
  assert.equal(hasClearGround(small), false);
  assert.equal(hasClearGround({ ...small, data: small.data.map((value, i) => (i === 3 ? 0 : value)) }), true);
});
