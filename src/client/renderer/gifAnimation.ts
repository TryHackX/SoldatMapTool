/**
 * Animated GIF scenery, played the way Soldat 1.7.1 plays it. The game reads the pictures with its stb.dll
 * (stb_image of 2015, whose rules are followed here, also where a browser has others) and shows the one its clock
 * asks for (OpenSoldat, MapGraphics.pas, UpdateProps).
 *
 * The game keeps every picture of a file on the graphics card. Here a picture is decoded when its time comes, so a
 * file with hundreds of large pictures takes the memory of three.
 */

interface GifFrame {
  left: number; top: number; width: number; height: number;
  interlaced: boolean;
  /** Where the colours start in the file, and how many there are */
  palette: number; colours: number;
  /** The colour that leaves the picture below as it is, or -1 */
  transparent: number;
  /** What becomes of this picture before the next one: 1 it stays, 2 it goes, 3 what was there before comes back, 0 nothing stays at all */
  disposal: number;
  /** In 1/100 s. The game passes over a picture without a time. */
  delay: number;
  /** Where the packed pixels start in the file */
  data: number;
}

/** The most a graphics card takes (16384 px a side) less the empty border of 8 px around a scenery, and 256 MB as pixels */
const MAX_SIDE = 16368;
const MAX_PIXELS = 64_000_000;
export const pictureTooLarge = (width: number, height: number): boolean =>
  width > MAX_SIDE || height > MAX_SIDE || width * height > MAX_PIXELS;

const MOST_CODES = 4096;
// One picture is unpacked at a time, so all animations share these tables
const before = new Uint16Array(MOST_CODES);
const last = new Uint8Array(MOST_CODES);
const lengths = new Uint16Array(MOST_CODES);
const colourTable = new Uint32Array(256);

/** The pictures of a GIF file in their order. One without colours or beyond the size of the file ends the list, as in the game. */
function readFrames(bytes: Uint8Array, width: number, height: number): GifFrame[] {
  const word = (at: number) => bytes[at] | (bytes[at + 1] << 8);
  const tableOf = (flags: number) => (flags & 128 ? 2 << (flags & 7) : 0);
  const shared = tableOf(bytes[10]);
  const frames: GifFrame[] = [];
  let at = 13 + shared * 3, transparent = -1, disposal = 0, delay = 0;
  while (at < bytes.length) {
    const block = bytes[at++];
    if (block === 0x21) {
      // The time, the disposal and the transparent colour of the picture that follows
      if (bytes[at] === 0xf9 && bytes[at + 1] === 4) {
        const flags = bytes[at + 2];
        disposal = (flags >> 2) & 7;
        delay = word(at + 3);
        transparent = flags & 1 ? bytes[at + 5] : -1;
      }
      at++;
    } else if (block === 0x2c && at + 9 < bytes.length) {
      const flags = bytes[at + 8], own = tableOf(flags);
      const frame: GifFrame = {
        left: word(at), top: word(at + 2), width: word(at + 4), height: word(at + 6),
        interlaced: (flags & 64) !== 0,
        palette: own ? at + 9 : 13, colours: own || shared,
        transparent, disposal, delay, data: at + 9 + own * 3,
      };
      if (!frame.colours || frame.left + frame.width > width || frame.top + frame.height > height) break;
      frames.push(frame);
      at = frame.data + 1;
    } else break;
    while (bytes[at]) at += bytes[at] + 1;
    at++;
  }
  return frames;
}

/** Unpacks the pixels of a picture (LZW), as numbers of colours. Returns how many there are, or -1 when the game gives this picture up. */
function unpack(bytes: Uint8Array, start: number, out: Uint8Array, room: number): number {
  const smallest = bytes[start];
  if (smallest > 8) return -1;
  const clear = 1 << smallest;
  for (let i = 0; i < clear; i++) {
    last[i] = i;
    lengths[i] = 1;
  }
  let at = start + 1, inBlock = bytes[at++], bits = 0, held = 0, done = 0;
  let size = smallest + 1, next = clear + 2, previous = -1, begun = false;
  while (inBlock && at < bytes.length) {
    held |= bytes[at++] << bits;
    bits += 8;
    if (!--inBlock) inBlock = bytes[at++];
    while (bits >= size) {
      const code = held & ((1 << size) - 1);
      held >>>= size;
      bits -= size;
      if (code === clear) {
        size = smallest + 1;
        next = clear + 2;
        previous = -1;
        begun = true;
        continue;
      }
      if (code === clear + 1) return Math.min(done, room);
      const known = code < next;
      if (!begun || code > next || (!known && previous < 0)) return -1;
      // The pixels of a code are read from its last one back to the first
      const length = known ? lengths[code] : lengths[previous] + 1;
      let to = done + length - 1, walk = known ? code : previous;
      if (!known) to--;
      for (; walk > clear; walk = before[walk], to--) if (to < room) out[to] = last[walk];
      if (to < room) out[to] = walk;
      if (!known && done + length - 1 < room) out[done + length - 1] = walk;
      done += length;
      if (previous >= 0) {
        // A file that fills the table must empty it at once: the game reads no further than that
        if (next === MOST_CODES) return -1;
        before[next] = previous;
        last[next] = walk;
        lengths[next] = lengths[previous] + 1;
        next++;
        if (next === 1 << size && size < 12) size++;
      }
      previous = code;
    }
  }
  return Math.min(done, room);
}

const roundOf = (frames: readonly GifFrame[]) => frames.reduce((sum, frame) => sum + frame.delay, 0);

export class GifAnimation {
  /** The picture shown now, as the graphics card takes it: a pixel of a GIF is either opaque or not there at all */
  readonly pixels: Uint8ClampedArray;
  /** The length of one round in 1/100 s */
  duration: number;
  /** The number of the picture shown now, or -1 when not even the first one can be read */
  shown = -1;

  private readonly screen: Uint32Array;
  private readonly kept: Uint32Array;
  private readonly numbers: Uint8Array;

  constructor(private readonly bytes: Uint8Array, readonly width: number, readonly height: number, private readonly frames: GifFrame[]) {
    const buffer = new ArrayBuffer(width * height * 4);
    this.screen = new Uint32Array(buffer);
    this.pixels = new Uint8ClampedArray(buffer);
    this.kept = new Uint32Array(frames.some((frame) => frame.disposal === 3) ? width * height : 0);
    this.numbers = new Uint8Array(frames.reduce((most, frame) => Math.max(most, frame.width * frame.height), 0));
    this.duration = roundOf(frames);
    this.show(0);
  }

  get length(): number {
    return this.frames.length;
  }

  /** The memory this animation takes, in bytes */
  get size(): number {
    return this.bytes.length + this.pixels.length + this.kept.byteLength + this.numbers.length;
  }

  /** The number of the picture the game shows after this time. Every placement of a file shows the same one. */
  frameAt(seconds: number): number {
    if (!this.duration) return 0;
    const round = this.duration / 100, time = Math.trunc(100 * (seconds - round * Math.trunc(seconds / round)));
    let sum = 0, i = 0;
    while (sum + this.frames[i].delay < time && i + 1 < this.frames.length) sum += this.frames[i++].delay;
    return i;
  }

  /**
   * Goes on to this picture. Each one is drawn over those before it, so none can be left out. After `budget`
   * milliseconds the rest waits for the next call: a very large animation gets slower instead of the program.
   */
  show(index: number, budget = Infinity): void {
    const until = performance.now() + budget;
    if (index < this.shown) this.restart();
    while (this.shown < index) {
      if (!this.next()) {
        // The game reads no further than a picture it cannot unpack, and goes round with those before it
        this.frames.length = this.shown;
        this.duration = roundOf(this.frames);
        this.restart();
        if (this.frames.length) this.next();
        return;
      }
      if (performance.now() >= until) return;
    }
  }

  private restart(): void {
    this.screen.fill(0);
    this.shown = -1;
  }

  private next(): boolean {
    const past = this.frames[this.shown], frame = this.frames[++this.shown];
    if (past) {
      if (past.disposal === 0) this.screen.fill(0);
      if (past.disposal === 2) this.eachRow(past, (from, to) => this.screen.fill(0, from, to));
      if (past.disposal === 3) this.eachRow(past, (from, to) => this.screen.set(this.kept.subarray(from, to), from));
    }
    if (frame.disposal === 3) this.eachRow(frame, (from, to) => this.kept.set(this.screen.subarray(from, to), from));
    return this.draw(frame);
  }

  private eachRow({ left, top, width, height }: GifFrame, act: (from: number, to: number) => void): void {
    for (let y = top; y < top + height; y++) act(y * this.width + left, y * this.width + left + width);
  }

  private draw(frame: GifFrame): boolean {
    const { bytes, screen, numbers } = this, { left, top, width, height } = frame;
    const count = unpack(bytes, frame.data, numbers, width * height);
    if (count < 0) return false;
    for (let i = 0, at = frame.palette; i < 256; i++, at += 3) {
      // Red comes first in memory. The transparent colour, and a number past the end of the table, draw nothing.
      colourTable[i] = i < frame.colours && i !== frame.transparent ? (0xff000000 | (bytes[at + 2] << 16) | (bytes[at + 1] << 8) | bytes[at]) >>> 0 : 0;
    }
    let from = 0;
    // An interlaced picture holds every eighth row first, then the rows between
    for (const [first, step] of frame.interlaced ? [[0, 8], [4, 8], [2, 4], [1, 2]] : [[0, 1]]) {
      for (let y = first; y < height && from < count; y += step) {
        const row = (top + y) * this.width + left;
        for (let x = 0; x < width && from < count; x++) {
          const colour = colourTable[numbers[from++]];
          if (colour) screen[row + x] = colour;
        }
      }
    }
    return true;
  }
}

/** The animation in a GIF file: nothing for any other file, for a single picture, and for pictures without times, which the game does not move */
export function readGifAnimation(bytes: Uint8Array): GifAnimation | undefined {
  if (bytes.length < 14 || String.fromCharCode(...bytes.subarray(0, 4)) !== 'GIF8') return undefined;
  const width = bytes[6] | (bytes[7] << 8), height = bytes[8] | (bytes[9] << 8);
  if (!width || !height || pictureTooLarge(width, height)) return undefined;
  const frames = readFrames(bytes, width, height);
  if (frames.length < 2) return undefined;
  const animation = new GifAnimation(bytes, width, height, frames);
  return animation.shown < 0 || !animation.duration ? undefined : animation;
}
