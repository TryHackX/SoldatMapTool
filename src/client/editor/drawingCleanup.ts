/** Takes the paper out of a scan or a photo of a drawing, so that only its lines and colours are left on a clear ground. */

/** Pixels as a canvas gives them: red, green, blue and alpha */
export interface Pixels { data: Uint8ClampedArray; width: number; height: number }
export type Rgb = readonly [number, number, number];

/** Where the paper is how bright: one place for each block of pixels, its darkest and its brightest light around it */
interface Light { block: number; columns: number; rows: number; dark: Float32Array; bright: Float32Array }

export interface Paper {
  /** The colour of the paper in full light */
  color: Rgb;
  /** Light lines on dark paper: everything is worked out on the negative */
  light: boolean;
  shade: Light;
  /** How much each pixel differs from the paper at its place, 0 to 255 */
  difference: Uint8Array;
}

/** Shade makes paper darker, but not darker than this; a black area is ink */
const DEEPEST_SHADE = 0.35;
/** So much of a block has to look like paper to say how bright the paper is there */
const ENOUGH_PAPER = 0.25;
/** Lines are darker than the paper, so its brightness is that of the brighter pixels */
const PAPER_RANK = 0.7;
const LEVELS = 64;

/** What each value of a channel is beside the paper in full light, which has PAPER. Whole numbers, because millions of pixels are compared. */
const PAPER = 255 * 16;
const besidePaper = (color: Rgb, negative: number) => color.map((paper) => Uint16Array.from({ length: 256 }, (_, value) => Math.min(65535, (value ^ negative) * PAPER / Math.max(1, paper))));
const whole = ({ data, width, height }: Pixels) => new Uint32Array(data.buffer, data.byteOffset, width * height);

const brightness = (r: number, g: number, b: number) => 0.3 * r + 0.59 * g + 0.11 * b;

/** Some thousand pixels from all over the picture, those that can be seen */
function sample({ data }: Pixels): number[] {
  const step = Math.max(1, Math.floor(data.length / 4 / 5000)) * 4, found: number[] = [];
  for (let i = 0; i < data.length; i += step) if (data[i + 3] > 127) found.push(i);
  return found;
}

/** True when most of the picture is dark, as a blackboard is */
export function looksDark(picture: Pixels): boolean {
  const { data } = picture, places = sample(picture);
  return places.filter((i) => brightness(data[i], data[i + 1], data[i + 2]) < 96).length > places.length / 2;
}

/** True when the picture has a clear ground already */
export function hasClearGround({ data }: Pixels): boolean {
  let clear = 0;
  for (let i = 3; i < data.length; i += 4) if (data[i] < 128) clear++;
  return clear > data.length / 4 / 20;
}

const median = (values: number[]) => values.sort((a, b) => a - b)[values.length >> 1] ?? 255;

/** The colour of the paper: among the brighter half of the picture, the one in the middle */
function paperColor({ data }: Pixels, places: number[], negative: number): Rgb {
  const seen = places.map((i) => [data[i] ^ negative, data[i + 1] ^ negative, data[i + 2] ^ negative]);
  const middle = median(seen.map(([r, g, b]) => brightness(r, g, b)));
  const upper = seen.filter(([r, g, b]) => brightness(r, g, b) >= middle);
  return [0, 1, 2].map((c) => median(upper.map((pixel) => pixel[c]))) as unknown as Rgb;
}

/** True when much of the picture is a dimmer paper in many different greys: a shadow has them, an area painted in a program has one. */
function hasShade({ data }: Pixels, places: number[], negative: number, color: Rgb): boolean {
  const greys = new Map<number, number>();
  let dim = 0;
  for (const i of places) {
    const [r, g, b] = color.map((paper, c) => (data[i + c] ^ negative) / Math.max(1, paper)), most = Math.max(r, g, b);
    if (most > 0.92 || most < DEEPEST_SHADE || most - Math.min(r, g, b) > 0.08) continue;
    const grey = (data[i] << 16) | (data[i + 1] << 8) | data[i + 2];
    dim++;
    greys.set(grey, (greys.get(grey) ?? 0) + 1);
  }
  return dim > places.length / 20 && Math.max(...greys.values()) < dim / 5;
}

/** How bright the paper is in each block. Blocks that show no paper take it from their neighbours. */
function lightOver(picture: Pixels, places: number[], negative: number, color: Rgb): Light {
  const { data, width, height } = picture, pixels = whole(picture);
  const block = Math.max(8, Math.round(Math.max(width, height) / 128)), columns = Math.ceil(width / block), rows = Math.ceil(height / block);
  const grid = (value: number) => new Float32Array(columns * rows).fill(value);
  // A drawing from another program has the very same paper everywhere: what is darker there is no shade. So has a photo
  // whose paper is burnt out in the light, but there the shade is seen
  const same = places.filter((i) => [0, 1, 2].every((c) => Math.abs((data[i + c] ^ negative) - color[c]) <= 2)).length;
  if (same > places.length / 4 && !hasShade(picture, places, negative, color)) return { block, columns, rows, dark: grid(1), bright: grid(1) };

  const [red, green, blue] = besidePaper(color, negative), levels = new Uint16Array(LEVELS), found = grid(0);
  for (let row = 0; row < rows; row++) for (let column = 0; column < columns; column++) {
    levels.fill(0);
    let paper = 0, all = 0;
    const right = Math.min(width, (column + 1) * block), bottom = Math.min(height, (row + 1) * block);
    for (let y = row * block; y < bottom; y += 2) for (let x = column * block; x < right; x += 2) {
      const pixel = pixels[y * width + x], r = red[pixel & 255], g = green[pixel >> 8 & 255], b = blue[pixel >> 16 & 255];
      const most = r > g ? (r > b ? r : b) : g > b ? g : b, least = r < g ? (r < b ? r : b) : g < b ? g : b;
      all++;
      if (most - least > PAPER / 16 + 0.16 * most) continue;
      paper++;
      levels[Math.min(LEVELS - 1, (r + g + b) * LEVELS / (6 * PAPER) | 0)]++;
    }
    if (paper < all * ENOUGH_PAPER) continue;
    let level = LEVELS - 1;
    for (let above = levels[level]; above < paper * (1 - PAPER_RANK); above += levels[--level]);
    const bright = (level + 0.5) * 2 / LEVELS;
    if (bright >= DEEPEST_SHADE) found[row * columns + column] = bright;
  }
  const around = (from: Float32Array, at: number, work: (value: number) => void) => {
    const column = at % columns, row = (at - column) / columns;
    for (let r = Math.max(0, row - 1); r <= Math.min(rows - 1, row + 1); r++) {
      for (let c = Math.max(0, column - 1); c <= Math.min(columns - 1, column + 1); c++) if (from[r * columns + c]) work(from[r * columns + c]);
    }
  };
  if (!found.some(Boolean)) found.fill(1);
  for (let known = found; known.includes(0);) {
    known = found.slice();
    known.forEach((value, at) => {
      if (value) return;
      let sum = 0, count = 0;
      around(known, at, (near) => { sum += near; count++; });
      if (count) found[at] = sum / count;
    });
    known = found;
  }
  /** The least or the most of each block and those around it */
  const spread = (from: Float32Array, pick: (a: number, b: number) => number) => {
    const next = from.slice();
    for (let at = 0; at < from.length; at++) around(from, at, (near) => { next[at] = pick(next[at], near); });
    return next;
  };
  // A thick line fills whole blocks, but only a few side by side: a shadow is wider
  const wide = spread(spread(spread(spread(found, Math.max), Math.max), Math.min), Math.min);
  const lit = found.map((value, at) => (value < 0.85 * wide[at] ? wide[at] : value));
  // At the edge of a shadow a block has both lights: whatever lies between them is paper
  return { block, columns, rows, dark: spread(lit, Math.min), bright: spread(lit, Math.max) };
}

/** One row of the picture, with the light between the middles of the blocks */
function lightRow({ block, columns, rows }: Light, grid: Float32Array, y: number, row: Float32Array) {
  const at = Math.max(0, Math.min(rows - 1, (y + 0.5) / block - 0.5)), upper = Math.floor(at), lower = Math.min(rows - 1, upper + 1), low = at - upper;
  const value = (column: number) => grid[upper * columns + column] * (1 - low) + grid[lower * columns + column] * low;
  let x = 0;
  for (let column = -1; column < columns; column++) {
    const from = value(Math.max(0, column)), step = (value(Math.min(columns - 1, column + 1)) - from) / block;
    const start = (column + 0.5) * block, end = Math.min(row.length, Math.ceil(start + block - 0.5));
    for (; x < end; x++) row[x] = from + (x + 0.5 - start) * step;
  }
}

/**
 * Finds the paper of a picture and how much each pixel differs from it. The paper is compared at every place with its
 * brightness around there, so a shadow across the sheet stays paper. `chosen` is a colour of the paper he clicked: then
 * lighter lines count as well as darker ones.
 */
export function findPaper(picture: Pixels, light: boolean, chosen?: Rgb): Paper {
  const { width, height } = picture, pixels = whole(picture), negative = light ? 255 : 0, places = sample(picture);
  const color = chosen ? chosen.map((c) => c ^ negative) as unknown as Rgb : paperColor(picture, places, negative);
  const shade = lightOver(picture, places, negative, color), difference = new Uint8Array(width * height);
  const row = new Float32Array(width), dark = new Int32Array(width), bright = new Int32Array(width), [red, green, blue] = besidePaper(color, negative);
  /** What makes 255 << 16 of paper in the light of this row */
  const levelled = (grid: Float32Array, y: number, to: Int32Array) => {
    lightRow(shade, grid, y, row);
    for (let x = 0; x < width; x++) to[x] = 4096 / row[x];
  };
  for (let y = 0, at = 0; y < height; y++) {
    // It changes so slowly that one row stands for four
    if (y % 4 === 0) {
      levelled(shade.dark, y, dark);
      if (chosen) levelled(shade.bright, y, bright);
    }
    for (let x = 0; x < width; x++, at++) {
      const pixel = pixels[at], r = red[pixel & 255], g = green[pixel >> 8 & 255], b = blue[pixel >> 16 & 255];
      let far = 255 - (Math.min(r, g, b) * dark[x] >> 16);
      if (chosen) far = Math.max(far, Math.min(255, (Math.max(r, g, b) * bright[x] >> 16) - 255));
      if (far > 0) difference[at] = pixel >>> 24 === 255 ? far : far * (pixel >>> 24) / 255;
    }
  }
  return { color, light, shade, difference };
}

/** The threshold to begin with: above the noise and the grain of this paper where it is worst, and below a soft pencil line. */
export function firstThreshold({ difference }: Paper, width: number): number {
  const height = difference.length / width, tile = Math.max(8, Math.ceil(Math.max(width, height) / 12)), noise: number[] = [];
  for (let top = 0; top < height; top += tile) for (let left = 0; left < width; left += tile) {
    let sum = 0, count = 0;
    for (let y = top; y < Math.min(height, top + tile); y += 7) for (let x = left; x < Math.min(width, left + tile); x += 7) {
      const far = difference[y * width + x];
      if (far < 60) { sum += far * far; count++; }
    }
    if (count) noise.push(Math.sqrt(sum / count));
  }
  noise.sort((a, b) => a - b);
  return Math.round(Math.max(36, Math.min(90, 4 * (noise[Math.floor(noise.length * 0.9)] ?? 0))));
}

/** What is left of the picture above the threshold, in its own colours without the shadow, or all in one colour. */
export function withoutPaper(picture: Pixels, { color, light, shade, difference }: Paper, threshold: number, lines?: Rgb): Pixels {
  const { data, width, height } = picture, negative = light ? 255 : 0, left = new Uint8ClampedArray(data.length);
  // Around the threshold the lines get their soft edge
  const soft = Math.max(6, threshold * 0.4), alphas = Uint8Array.from({ length: 256 }, (_, far) => {
    const k = Math.max(0, Math.min(1, (far - threshold) / soft + 0.5));
    return Math.round(255 * k * k * (3 - 2 * k));
  });
  const bright = new Float32Array(width), around = [-2, 2, -2 * width, 2 * width, -2 * width - 2, -2 * width + 2, 2 * width - 2, 2 * width + 2];
  for (let y = 0, at = 0; y < height; y++) {
    if (!lines && y % 4 === 0) lightRow(shade, shade.bright, y, bright);
    for (let x = 0; x < width; x++, at++) {
      const alpha = alphas[difference[at]], i = at * 4;
      if (!alpha) continue;
      // A grain of the paper has no line around it
      let near = 0;
      for (const step of around) if (difference[at + step] >= threshold) near++;
      if (near < 2) continue;
      left[i + 3] = alpha;
      for (let c = 0; c < 3; c++) {
        if (lines) { left[i + c] = lines[c]; continue; }
        // The edge of a line is a mixture with the paper: only the ink of it is kept
        const paper = color[c], mixed = (data[i + c] ^ negative) / bright[x];
        left[i + c] = Math.max(0, Math.min(255, paper + (mixed - paper) * 255 / alpha)) ^ negative;
      }
    }
  }
  return { data: left, width, height };
}

/** The part of the picture that holds the drawing, with a small margin; all of it when nothing is drawn. */
export function drawnPart({ data, width, height }: Pixels): { left: number; top: number; width: number; height: number } {
  const across = new Uint32Array(width), down = new Uint32Array(height);
  for (let y = 0, i = 3; y < height; y++) for (let x = 0; x < width; x++, i += 4) if (data[i] > 127) { across[x]++; down[y]++; }
  // A grain of dust is no drawing
  const seen = (count: number) => count > 2, margin = Math.round(Math.max(width, height) / 100);
  const edges = (counts: Uint32Array) => {
    const first = counts.findIndex(seen), last = counts.findLastIndex(seen);
    return first < 0 ? [0, counts.length] : [Math.max(0, first - margin), Math.min(counts.length, last + 1 + margin)];
  };
  const [left, right] = edges(across), [top, bottom] = edges(down);
  return { left, top, width: right - left, height: bottom - top };
}

export type Part = ReturnType<typeof drawnPart>;

/** A part of the picture by itself */
export function partOf(picture: Pixels, { left, top, width, height }: Part): Pixels {
  const from = whole(picture), to = new Uint32Array(width * height);
  for (let y = 0; y < height; y++) to.set(from.subarray((top + y) * picture.width + left, (top + y) * picture.width + left + width), y * width);
  return { data: new Uint8ClampedArray(to.buffer), width, height };
}

/** The picture turned by 90 degrees to the right. */
export function turned({ data, width, height }: Pixels): Pixels {
  const from = new Uint32Array(data.buffer, data.byteOffset, width * height), to = new Uint32Array(width * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) to[x * height + height - 1 - y] = from[y * width + x];
  return { data: new Uint8ClampedArray(to.buffer), width: height, height: width };
}

/** True when the lines have hardly any colour beside their paper, as pencil and ink have: on a dark map their grey could not be seen. */
export function isGrey({ data }: Pixels, { color, light, difference }: Paper, threshold: number): boolean {
  const negative = light ? 255 : 0;
  let colour = 0, count = 0;
  for (let at = 0; at < difference.length; at += 3) {
    if (difference[at] < threshold * 1.5) continue;
    const [r, g, b] = color.map((paper, c) => (data[at * 4 + c] ^ negative) * 255 / Math.max(1, paper));
    colour += Math.max(r, g, b) - Math.min(r, g, b);
    count++;
  }
  return colour < 40 * count;
}
