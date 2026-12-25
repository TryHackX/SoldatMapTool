/** Where a copy has the places of its original: at (x + dx, y + dy), or at (dx - x, y + dy) in a copy mirrored left to right */
export interface MapMove {
  dx: number; dy: number;
  /** The part of the smaller map that lies on equal triangles of the other one then, 0 to 1 */
  share: number;
}

interface Triangle { vertices: ReadonlyArray<{ x: number; y: number }> }
interface Spot { x: number; y: number }

/**
 * Pairs of equal triangles that vote for a move. Rare shapes come first, so only a wall of many equal tiles may be left out.
 * Among the 2,961 pairs of a large library that are similar to 80 % or more this found every moved map, in 70 ms at most.
 */
const MOST_PAIRS = 100_000;
/** The part of the smaller map that must lie on the other one, or the two only happen to share a few triangles */
const LEAST_SHARE = 0.25;

/**
 * A distance in whole pixels. Corners, the middles of triangles and the moves of copies mostly lie on halves, quarters
 * and thirds of a pixel; the step from one pixel to the next is at .363, where none of them is, so the rounding of a
 * saved file cannot put two equal distances on two sides of it.
 */
const wholePixels = (n: number) => Math.floor(n + 0.637);
/** One number for a place in whole pixels, up to a million of them away */
const place = (x: number, y: number) => (wholePixels(x) + 0x100000) * 0x200000 + wholePixels(y) + 0x100000;

/**
 * The middles of the triangles, by shape: the corners seen from the middle in whole pixels, in any order. A copy
 * keeps the shapes of its triangles wherever it was saved, and however an editor sorted them.
 */
function middlesByShape(polygons: readonly Triangle[], mirrored: boolean) {
  const shapes = new Map<string, Spot[]>();
  for (const { vertices } of polygons) {
    const corners = vertices.map((v) => ({ x: mirrored ? -v.x : v.x, y: v.y }));
    const x = corners.reduce((sum, c) => sum + c.x, 0) / corners.length, y = corners.reduce((sum, c) => sum + c.y, 0) / corners.length;
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    const seen = corners.map((c) => [wholePixels(c.x - x), wholePixels(c.y - y)]);
    // A triangle smaller than a pixel has no shape to know it by
    if (seen.every(([dx, dy]) => !dx && !dy)) continue;
    const key = seen.map((c) => c.join()).sort().join(' ');
    const same = shapes.get(key);
    if (same) same.push({ x, y });
    else shapes.set(key, [{ x, y }]);
  }
  return shapes;
}

/** How many triangles of the left map lie on an equal one of the right map after this move, to a pixel or so */
function laidOn(shared: ReadonlyArray<{ a: Spot[]; b: Spot[] }>, dx: number, dy: number) {
  const beside = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]];
  return shared.reduce((sum, { a, b }) => {
    const there = new Set(b.map((q) => place(q.x - dx, q.y - dy)));
    return sum + a.filter((p) => beside.some(([x, y]) => there.has(place(p.x + x, p.y + y)))).length;
  }, 0);
}

/**
 * How far the whole of the right map lies from the left one, found from the triangles both have: the move that
 * lays most of them on each other. Neither the number of polygons nor their order matters, so a copy with a room
 * added or removed is found too. Undefined when the maps share too few triangles to tell.
 */
export function mapMove(left: readonly Triangle[], right: readonly Triangle[], mirrored = false): MapMove | undefined {
  const from = middlesByShape(left, false), to = middlesByShape(right, mirrored);
  const shared = [...from].flatMap(([key, a]) => { const b = to.get(key); return b ? [{ a, b }] : []; })
    .sort((x, y) => x.a.length * x.b.length - y.a.length * y.b.length);
  // One vote of every triangle for each move that lays it on an equal one, by the whole pixel
  const votes = new Map<number, number>();
  let room = MOST_PAIRS;
  const voting = shared.filter(({ a, b }) => (room -= a.length * b.length) >= 0);
  for (const { a, b } of voting) for (const p of a) {
    // Two equal triangles on one spot are one place
    const places = b.map((q) => place(q.x - p.x, q.y - p.y));
    for (const at of places.length > 1 ? new Set(places) : places) votes.set(at, (votes.get(at) ?? 0) + 1);
  }
  let best: { dx: number; dy: number; count: number } | undefined;
  for (const [at, count] of votes) {
    if (best && count < best.count) continue;
    const dx = Math.floor(at / 0x200000) - 0x100000, dy = at % 0x200000 - 0x100000;
    // Of two equally good moves the shorter one
    if (!best || count > best.count || Math.hypot(dx, dy) < Math.hypot(best.dx, best.dy)) best = { dx, dy, count };
  }
  if (!best) return undefined;
  // The exact move, to a tenth of a pixel: an editor may save a map a fraction of a pixel aside
  const exact = new Map<string, { dx: number; dy: number; count: number }>();
  for (const { a, b } of voting) for (const p of a) for (const q of b) {
    const dx = q.x - p.x, dy = q.y - p.y;
    if (Math.abs(dx - best.dx) > 1 || Math.abs(dy - best.dy) > 1) continue;
    const tenth = { dx: Math.round(dx * 10) / 10, dy: Math.round(dy * 10) / 10 }, key = tenth.dx + ',' + tenth.dy;
    const known = exact.get(key);
    if (known) known.count++;
    else exact.set(key, { ...tenth, count: 1 });
  }
  const { dx, dy } = [...exact.values()].reduce((x, y) => (y.count > x.count ? y : x));
  // Walls of equal tiles do not vote, but they are a part of the map that moved
  const count = laidOn(shared, dx, dy), share = Math.min(1, count / Math.min(left.length, right.length));
  // Without a negative zero; a mirrored copy was turned over for the search
  return count < 2 || share < LEAST_SHARE ? undefined : { dx: (mirrored ? -dx : dx) + 0, dy: dy + 0, share };
}
