/** A picture of a test GIF: its numbers of colours, as text rows of digits */
export interface Picture {
  rows: string[];
  delay?: number;
  disposal?: number;
  transparent?: number;
  left?: number; top?: number;
  interlaced?: boolean;
  palette?: number[][];
  /** The codes of the packed pixels in place of the right ones */
  codes?: number[];
}
export const RED = [255, 0, 0], GREEN = [0, 255, 0], BLUE = [0, 0, 255], WHITE = [255, 255, 255];
const word = (n: number) => [n & 255, n >> 8];

/** Writes a GIF with four shared colours. The table of the packing is emptied after every two pixels, so all codes have three bits. */
export function gif(width: number, height: number, pictures: Picture[], palette: number[][] = [RED, GREEN, BLUE, WHITE]): Uint8Array {
  const out = [...Buffer.from('GIF89a'), ...word(width), ...word(height), 0x81, 3, 0, ...palette.flat()];
  for (const { rows, delay = 5, disposal = 1, transparent, left = 0, top = 0, interlaced, palette: own, codes: given } of pictures) {
    out.push(0x21, 0xf9, 4, disposal << 2 | (transparent === undefined ? 0 : 1), ...word(delay), transparent ?? 0, 0);
    out.push(0x2c, ...word(left), ...word(top), ...word(rows[0].length), ...word(rows.length), (own ? 0x81 : 0) | (interlaced ? 0x40 : 0), ...(own ?? []).flat(), 2);
    const codes = given ?? [...rows.join('')].flatMap((digit, i) => i % 2 ? [Number(digit)] : [4, Number(digit)]).concat(5);
    let bits = 0, held = 0;
    const packed: number[] = [];
    for (const code of codes) {
      held |= code << bits;
      for (bits += 3; bits >= 8; bits -= 8, held >>= 8) packed.push(held & 255);
    }
    if (bits) packed.push(held);
    out.push(packed.length, ...packed, 0);
  }
  return Uint8Array.from([...out, 0x3b]);
}
