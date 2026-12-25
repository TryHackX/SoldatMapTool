import { mulberry32 } from '@shared/random';
import { getAssetCacheEpoch, loadSoldatAssetImage, type ProcessedImageAsset } from './assetLoader';

export type WeatherKind = 1 | 2 | 3;
export const WEATHER_SIZE = 1024;
const SHEET = 576;

export function weatherKind(value: number | undefined): WeatherKind | null {
  return value === 1 || value === 2 || value === 3 ? value : null;
}

// Particle counts and spacing follow the ZitroStats replay viewer. The original sprites
// are resolved locally, outside the user's map package, just like the other game sprites.
const SETTINGS = {
  1: { file: 'rain.png', count: 11, density: 0.26 },
  2: { file: 'sand.png', count: 207, density: 0.22 },
  3: { file: 'snow.png', count: 84, density: 0.55 },
};

type Particle = {
  width: number;
  height: number;
  pixels: number[]; // local x, y, premultiplied RGBA
};

// Cut out connected, non-transparent pixels. Limit total work on modified game assets
// (e.g. an opaque photograph or scattered noise instead of the usual particles).
function extractParticles(asset: ProcessedImageAsset): Particle[] {
  const { width, height, premultipliedData: data } = asset;
  if (width !== SHEET || height !== SHEET || data.length !== width * height * 4) return [];
  const marked = new Uint8Array(width * height);
  const stack: number[] = [];
  const particles: Particle[] = [];
  function visit(index: number) {
    if (!marked[index] && data[index * 4 + 3]) {
      marked[index] = 1;
      stack.push(index);
    }
  }

  for (let i = 0; i < marked.length; i++) {
    if (marked[i] || !data[i * 4 + 3]) continue;
    if (particles.length >= 512) return [];
    let left = width, right = 0, top = height, bottom = 0;
    const pixels: number[] = [];
    visit(i);
    while (stack.length) {
      const index = stack.pop()!;
      const x = index % width, y = Math.floor(index / width);
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
      if (right - left >= 64 || bottom - top >= 192) return [];
      const offset = index * 4;
      pixels.push(x, y, data[offset], data[offset + 1], data[offset + 2], data[offset + 3]);
      if (x > 0) visit(index - 1);
      if (x + 1 < width) visit(index + 1);
      if (y > 0) visit(index - width);
      if (y + 1 < height) visit(index + width);
    }
    for (let j = 0; j < pixels.length; j += 6) {
      pixels[j] -= left;
      pixels[j + 1] -= top;
    }
    particles.push({ width: right - left + 1, height: bottom - top + 1, pixels });
  }
  return particles;
}

function syntheticParticles(kind: WeatherKind): Particle[] {
  const random = mulberry32(97 + kind);
  const streaks = [90, 99, 85, 85, 122, 63, 131, 99, 58, 36, 32];
  return Array.from({ length: SETTINGS[kind].count }, (_, index) => {
    const shade = random();
    const width = kind === 1 ? 4 + index % 2 : random() < 0.15 ? 5 : 4;
    const height = kind === 1 ? streaks[index] : width;
    const tone = kind === 2 ? 11 + 129 * shade ** 3 : shade < 0.8 ? 255 : 143 + 97 * random();
    const pixels: number[] = [];
    for (let y = 0; y < height; y++) {
      const f = y / (height - 1);
      for (let x = 0; x < width; x++) {
        if (kind === 1) {
          pixels.push(x, y, (54 + 20 * shade) * (1 - f) + 95 * f,
            (62 + 24 * shade) * (1 - f) + 111 * f, (61 + 24 * shade) * (1 - f) + 109 * f, 255);
        } else {
          pixels.push(x, y, tone, tone, kind === 2 ? tone * 0.92 : tone, 255);
        }
      }
    }
    return { width, height, pixels };
  });
}

// Shuffle a grid to avoid clumps. Wrap every particle across tile edges, including corners.
export function makeWeatherTexture(kind: WeatherKind, source: ProcessedImageAsset | null): Uint8ClampedArray {
  let pieces = source ? extractParticles(source) : [];
  if (!pieces.length) pieces = syntheticParticles(kind);
  const random = mulberry32(7919 * kind + 17);
  const size = WEATHER_SIZE;
  const count = Math.max(1, Math.round(SETTINGS[kind].density * pieces.length * (size / SHEET) ** 2));
  const side = Math.ceil(Math.sqrt(count));
  const cells = Array.from({ length: side * side }, (_, i) => i);
  for (let i = cells.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [cells[i], cells[j]] = [cells[j], cells[i]];
  }
  const tile = new Uint8ClampedArray(size * size * 4);
  for (let i = 0; i < count; i++) {
    const { width, height, pixels } = pieces[Math.floor(random() * pieces.length)];
    const x = Math.floor((cells[i] % side + random()) * size / side - width / 2);
    const y = Math.floor((Math.floor(cells[i] / side) + random()) * size / side - height / 2);
    const flipX = random() < 0.5;
    const flipY = kind !== 1 && random() < 0.5;
    for (let k = 0; k < pixels.length; k += 6) {
      const u = (size + x + (flipX ? width - pixels[k] - 1 : pixels[k])) % size;
      const v = (size + y + (flipY ? height - pixels[k + 1] - 1 : pixels[k + 1])) % size;
      const offset = (v * size + u) * 4;
      const remain = 1 - pixels[k + 5] / 255;
      for (let c = 0; c < 4; c++) tile[offset + c] = pixels[k + c + 2] + tile[offset + c] * remain;
    }
  }
  return tile;
}

// At most three tiles (12 MiB) shared between the two WebGL contexts. Invalidate on a
// new game directory or asset refresh. No read, texture creation or GPU upload on dry maps.
const tiles = new Map<WeatherKind, Promise<Uint8ClampedArray>>();
let lastEpoch = -1;
export function loadWeatherTexture(kind: WeatherKind): Promise<Uint8ClampedArray> {
  const epoch = getAssetCacheEpoch();
  if (lastEpoch !== epoch) {
    lastEpoch = epoch;
    tiles.clear();
  }
  const cached = tiles.get(kind);
  if (cached) return cached;
  const tile = loadSoldatAssetImage('sparks-gfx', SETTINGS[kind].file, true)
    .catch(() => null)
    .then(image => makeWeatherTexture(kind, image));
  tiles.set(kind, tile);
  return tile;
}
