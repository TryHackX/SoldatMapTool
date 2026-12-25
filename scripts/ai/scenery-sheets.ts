/**
 * Contact sheets of scenery art for a vision model (for example GPT) to describe, and the checker that
 * turns its answers into `data/generator/scenery-descriptions/descriptions.jsonl`.
 *
 *   npx tsx scripts/ai/scenery-sheets.ts make  [--out DIR] [--cols 4] [--rows 4] [--kinds scenery]
 *                                              [--format jpg|png] [--all] [--redo-below 0.5] [--per-bin N]
 *                                              [--append]
 *   npx tsx scripts/ai/scenery-sheets.ts next  [--count 5] [--by uses|size] [--spread]
 *   npx tsx scripts/ai/scenery-sheets.ts check
 *   npx tsx scripts/ai/scenery-sheets.ts status
 *
 * Every command takes --store DIR (default data/generator/scenery-descriptions) for dry runs. Their sheets
 * go to DIR/sheets, never into the folder of the real ones.
 *
 * The images are the 224 px renders of the visual cache (`assets.json`, `images-224.bin`): the same
 * pictures SigLIP sees. Identical and mirrored images are grouped and described once. Sheets are sorted
 * by the original size and split into size bins, so one sheet holds pictures of a similar scale.
 * The sheets are disposable (by default a folder on the Desktop); the build records, the taxonomy and
 * the answers stay in `data/generator/scenery-descriptions/`.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { writeFileAtomic } from '../../src/server/safeFileWriter';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CACHE = path.join(ROOT, 'data', 'generator', 'visual-cache');
export const STORE = path.join(ROOT, 'data', 'generator', 'scenery-descriptions');
const SIDE = 224;
const STRIDE = SIDE * SIDE * 4;
const CELL = 240, LABEL = 34, GAP = 2, HEADER = 40;
const FONT = 'Segoe UI, Arial, sans-serif';

export const BINS = [
  { max: 32, name: '1-up-to-32px', label: 'up to 32 px' },
  { max: 64, name: '2-up-to-64px', label: '33-64 px' },
  { max: 128, name: '3-up-to-128px', label: '65-128 px' },
  { max: 256, name: '4-up-to-256px', label: '129-256 px' },
  { max: 512, name: '5-up-to-512px', label: '257-512 px' },
  { max: Infinity, name: '6-over-512px', label: 'over 512 px' },
] as const;

export interface VisualAsset { name: string; kind: string; width: number; height: number; coverage: number; valid: boolean }
export interface SheetCell { cell: number; key: string; names: string[]; width: number; height: number; uses: number; group: string }
export interface SheetRecord { sheet: number; bin: string; file: string; cells: SheetCell[] }
export interface BuildRecord {
  build: string; created: string; out: string; cols: number; rows: number; format: 'png' | 'jpg';
  kinds: string[]; sheets: SheetRecord[]; empty: string[]; updated?: string;
}
export interface Taxonomy {
  version: number;
  note?: string;
  categories: Record<string, { description: string; subcategories: Record<string, string> }>;
  roles: Record<string, string>;
  layers: Record<string, string>;
  /** "old-category" or "old-category/old-sub" → the new name, so older answers stay valid after a rename */
  aliases?: Record<string, string>;
}
export interface Description {
  category: string; subcategory: string; role: string; layer: string; tags: string[];
  tileable: boolean; text: boolean; unsuitable: boolean; caption: string; confidence: number; note?: string;
}
export interface DescriptionRecord extends Description {
  key: string; group: string; width: number; height: number; uses: number;
  build: string; sheet: number; cell: number; taxonomy: number; answeredAt: string;
}

// ---------------------------------------------------------------------------------------------------
// Seed taxonomy: the 39 SigLIP classes of semantic_vision.py grouped, plus common Soldat art.
// It is a starting point. The describer may add, split or rename entries (with aliases).
// ---------------------------------------------------------------------------------------------------

export const SEED_TAXONOMY: Taxonomy = {
  version: 1,
  note: 'Seed from the SigLIP classes.',
  categories: {
    vegetation: { description: 'Living or dead plants.', subcategories: {
      tree: 'A whole tree with trunk.', canopy: 'Treetops, foliage masses, forest silhouettes in the foreground.',
      bush: 'Shrubs, ferns, leafy plants.', grass: 'Grass strips, tufts, reeds, weeds.',
      vine: 'Hanging vines, roots, creepers.', flower: 'Flowers and small blossoms.', 'dead-plant': 'Dead trees, stumps, logs, dry branches.' } },
    rock: { description: 'Natural stone.', subcategories: {
      boulder: 'A single rock or a pile of rocks.', outcrop: 'Rock formations, cliff pieces, ledges of stone.',
      stalactite: 'Stalactites, stalagmites, icicles.', crystal: 'Crystals and gems.' } },
    ground: { description: 'Pieces of ground or terrain surface.', subcategories: {
      dirt: 'Earth, mud, gravel.', sand: 'Sand and dunes.', snow: 'Snow and ice on the ground.', rubble: 'Debris, rubble, scrap piles.',
      pattern: 'A repeating ground pattern or tiles.' } },
    structure: { description: 'Built parts of maps: buildings and their pieces.', subcategories: {
      bunker: 'Bunkers, pillboxes, fortifications, trench works.', wall: 'Walls of brick, stone, concrete, wood or metal.',
      door: 'Doors, gates, hatches.', window: 'Windows and openings.', roof: 'Roofs, awnings, ceilings.',
      bridge: 'Bridges, walkways, scaffolds.', ladder: 'Ladders.', stairs: 'Stairs and steps.',
      beam: 'Boards, logs, girders, rails used as beams.', pipe: 'Pipes and ducts.', fence: 'Fences, railings, barbed wire.',
      barrier: 'Barricades, tank traps, concrete blocks.', tower: 'Towers, chimneys, lighthouses, masts.',
      building: 'A whole house, cabin or building.', ruins: 'Ruins, broken walls, pillars of old buildings.',
      pillar: 'Columns and pillars.' } },
    equipment: { description: 'Movable objects and fittings.', subcategories: {
      crate: 'Wooden or metal crates and boxes.', barrel: 'Barrels, drums, canisters.', sandbags: 'Sandbags.',
      ammo: 'Ammunition boxes, military supplies.', furniture: 'Tables, chairs, beds, shelves.',
      machine: 'Machines, generators, electrical cabinets, vending machines.', lamp: 'Lamps, lanterns, streetlights.',
      cable: 'Cables, ropes, wires, chains.', container: 'Shipping containers, tanks for liquids.', tire: 'Tires and wheels.' } },
    vehicle: { description: 'Vehicles, whole or wrecked.', subcategories: {
      car: 'Cars, vans, pickups.', truck: 'Trucks and buses.', tank: 'Tanks and armoured vehicles.',
      aircraft: 'Helicopters, planes, jets.', boat: 'Boats and ships.', wreck: 'Wrecked vehicles.' } },
    sky: { description: 'Objects in the sky.', subcategories: {
      sun: 'The sun.', moon: 'The moon.', cloud: 'Clouds.', stars: 'Stars, starfields.', planet: 'Planets.',
      'sky-gradient': 'A sky colour gradient.' } },
    backdrop: { description: 'Large distant background pictures.', subcategories: {
      mountains: 'Mountain ranges and hills.', skyline: 'City skylines.', forest: 'Distant forests.',
      landscape: 'Other landscapes and panoramas.', interior: 'A background of a room or a hall.' } },
    water: { description: 'Water.', subcategories: {
      waterfall: 'Waterfalls.', surface: 'Water surfaces, lakes, waves.', drops: 'Drops, drips, splashes of water.' } },
    effect: { description: 'Light and atmosphere.', subcategories: {
      glow: 'Soft glows, flares, small stars of light.', 'light-beam': 'Light cones and rays.', shadow: 'Shadows, dark gradients.',
      smoke: 'Smoke and steam.', fire: 'Fire and flames.', explosion: 'Explosions.', mist: 'Fog and mist.',
      particles: 'Sparks, dust, rain, snowflakes.' } },
    decal: { description: 'Marks on a surface.', subcategories: {
      'bullet-hole': 'Bullet holes, impacts.', crack: 'Cracks and scratches.', splatter: 'Blood or paint splatters.',
      stain: 'Dirt, moss, rust stains.', graffiti: 'Graffiti and painted marks.' } },
    signage: { description: 'Signs, writing and symbols.', subcategories: {
      sign: 'Road and warning signs, boards.', arrow: 'Arrows and direction marks.', flag: 'Flags and banners.',
      lettering: 'Letters, words, numbers.', logo: 'Logos and emblems.', symbol: 'Icons and symbols.',
      watermark: 'Author signatures, credits, watermarks.' } },
    character: { description: 'People, animals and creatures.', subcategories: {
      person: 'People.', soldier: 'Soldiers.', animal: 'Animals and birds.', creature: 'Monsters and fantasy creatures.',
      face: 'Portraits and faces.', 'game-sprite': 'Characters copied from other games or cartoons.' } },
    remains: { description: 'Death and gore.', subcategories: {
      skeleton: 'Skeletons and bones.', skull: 'Skulls.', corpse: 'Dead bodies.', gore: 'Body parts and gore.' } },
    weapon: { description: 'Weapons.', subcategories: {
      gun: 'Firearms.', blade: 'Knives and swords.', explosive: 'Grenades, mines, bombs.', turret: 'Turrets and mounted guns.' } },
    abstract: { description: 'Pure shapes without a depicted object.', subcategories: {
      'solid-shape': 'A plain coloured shape or rectangle.', gradient: 'A plain gradient.', geometric: 'Geometric patterns.',
      line: 'Thin lines or strips.' } },
    picture: { description: 'Rectangular pictures shown as they are.', subcategories: {
      photo: 'Photographs.', illustration: 'Drawings and paintings.', screenshot: 'Screenshots and game menus.',
      poster: 'Posters and framed pictures.' } },
    other: { description: 'Nothing above fits.', subcategories: { unknown: 'Unclear or unrecognisable.' } },
  },
  roles: {
    'ground-prop': 'Stands on a floor or platform (trees, crates, bunkers).',
    'wall-panel': 'Covers or decorates a wall or a polygon face (panels, windows).',
    'structural-edge': 'Outlines or spans platforms and gaps (beams, girders, bridges, pipes, ledges).',
    hanging: 'Hangs from a ceiling or a top edge (vines, lamps, cables, stalactites).',
    backdrop: 'Large background art behind everything (landscapes, skylines).',
    'sky-object': 'Sun, moon, clouds, stars.',
    overlay: 'Light, shadow or atmosphere drawn over the terrain (glows, beams, fog).',
    decal: 'A small mark applied onto a surface (cracks, bullet holes, splats).',
    tile: 'A seamless piece repeated side by side.',
    'standalone-art': 'A picture, sign or text placed as it is.',
    other: 'None of these.',
  },
  layers: {
    back: 'Behind the terrain (the Back scenery layer).',
    mid: 'On the terrain, behind the soldiers (the Mid scenery layer).',
    front: 'In front of the soldiers (the Front scenery layer).',
    any: 'Works on any layer.',
  },
  aliases: {},
};

// ---------------------------------------------------------------------------------------------------
// Pure helpers (exported for tests)
// ---------------------------------------------------------------------------------------------------

/** Content group of one RGBA render: equal for identical and horizontally mirrored pictures */
export function contentGroup(rgba: Uint8Array, side = SIDE): string {
  const plain = Buffer.alloc(rgba.length), flipped = Buffer.alloc(rgba.length);
  const row = side * 4;
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const from = y * row + x * 4, to = y * row + (side - 1 - x) * 4;
      // Fully transparent pixels count as one colour, whatever RGB they keep
      if (rgba[from + 3] === 0) continue;
      for (let c = 0; c < 4; c++) {
        plain[from + c] = rgba[from + c];
        flipped[to + c] = rgba[from + c];
      }
    }
  }
  const a = createHash('sha1').update(plain).digest('hex');
  const b = createHash('sha1').update(flipped).digest('hex');
  return (a < b ? a : b).slice(0, 16);
}

export function binOf(width: number, height: number): number {
  const side = Math.max(width, height);
  return BINS.findIndex((bin) => side <= bin.max);
}

/** Sorts groups by size, splits them into size bins and fills sheets of cols × rows cells per bin */
export function planSheets(
  groups: Array<Omit<SheetCell, 'cell'>>,
  cols: number,
  rows: number,
  format: 'png' | 'jpg',
  perBin = Infinity,
  firstSheet = 1
): SheetRecord[] {
  const perSheet = cols * rows;
  const sorted = [...groups].sort((a, b) =>
    Math.max(a.width, a.height) - Math.max(b.width, b.height) || a.width * a.height - b.width * b.height ||
    (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const sheets: SheetRecord[] = [];
  for (let bin = 0; bin < BINS.length; bin++) {
    const members = sorted.filter((g) => binOf(g.width, g.height) === bin);
    for (let i = 0; i < members.length && i < perBin * perSheet; i += perSheet) {
      const sheet = firstSheet + sheets.length;
      sheets.push({
        sheet,
        bin: BINS[bin].name,
        file: `${BINS[bin].name}/sheet-${String(sheet).padStart(4, '0')}.${format}`,
        cells: members.slice(i, i + perSheet).map((g, j) => ({ ...g, cell: j + 1 })),
      });
    }
  }
  return sheets;
}

const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Problems of the taxonomy file itself; empty when it can be used */
export function taxonomyProblems(t: Taxonomy): string[] {
  const out: string[] = [];
  if (!Number.isInteger(t?.version) || t.version < 0) out.push('version must be a whole number');
  if (!t?.categories || typeof t.categories !== 'object') return [...out, 'categories are missing'];
  for (const [name, cat] of Object.entries(t.categories)) {
    if (!NAME.test(name)) out.push(`category "${name}" must be lowercase-with-dashes`);
    if (!cat?.description?.trim()) out.push(`category "${name}" needs a description`);
    const subs = Object.entries(cat?.subcategories ?? {});
    if (!subs.length) out.push(`category "${name}" needs at least one subcategory`);
    for (const [sub, text] of subs) {
      if (!NAME.test(sub)) out.push(`subcategory "${name}/${sub}" must be lowercase-with-dashes`);
      if (typeof text !== 'string' || !text.trim()) out.push(`subcategory "${name}/${sub}" needs a description`);
    }
  }
  for (const field of ['roles', 'layers'] as const) {
    const entries = Object.entries(t[field] ?? {});
    if (!entries.length) out.push(`${field} are missing`);
    for (const [name, text] of entries) {
      if (!NAME.test(name)) out.push(`${field.slice(0, -1)} "${name}" must be lowercase-with-dashes`);
      if (typeof text !== 'string' || !text.trim()) out.push(`${field.slice(0, -1)} "${name}" needs a description`);
    }
  }
  return out;
}

/** Applies the taxonomy aliases (a renamed subcategory first, then a renamed category) */
export function resolveName(t: Taxonomy, category: string, subcategory: string): [string, string] {
  const aliases = t.aliases ?? {};
  const full = aliases[`${category}/${subcategory}`];
  if (full) {
    const [c, s] = full.split('/');
    return [c, s ?? subcategory];
  }
  return [aliases[category] ?? category, subcategory];
}

/** Checks one answer file against its sheet and the taxonomy; returns the descriptions per cell or the problems */
export function checkAnswer(
  raw: unknown,
  sheet: SheetRecord,
  build: string,
  t: Taxonomy
): { items: Map<number, Description>; taxonomy: number } | { errors: string[] } {
  const errors: string[] = [];
  const answer = raw as { build?: unknown; sheet?: unknown; taxonomy?: unknown; items?: unknown };
  if (!answer || typeof answer !== 'object') return { errors: ['the file is not a JSON object'] };
  if (answer.build !== build) errors.push(`"build" must be "${build}"`);
  if (answer.sheet !== sheet.sheet) errors.push(`"sheet" must be ${sheet.sheet}`);
  if (!Array.isArray(answer.items)) return { errors: [...errors, '"items" must be a list'] };
  const items = new Map<number, Description>();
  const seen = new Set<number>();
  for (const [i, value] of (answer.items as unknown[]).entries()) {
    const item = value as Record<string, unknown>;
    const at = `item ${i + 1}`;
    if (!item || typeof item !== 'object') { errors.push(`${at}: not an object`); continue; }
    const cell = item.cell;
    if (!Number.isInteger(cell) || (cell as number) < 1 || (cell as number) > sheet.cells.length) {
      errors.push(`${at}: "cell" must be a number from 1 to ${sheet.cells.length}`);
      continue;
    }
    const where = `cell ${cell}`;
    if (seen.has(cell as number)) { errors.push(`${where}: described twice`); continue; }
    seen.add(cell as number);
    const problems: string[] = [];
    const text = (field: string, max: number) => {
      const v = item[field];
      if (typeof v !== 'string' || !v.trim() || v.length > max) problems.push(`"${field}" must be text of 1-${max} characters`);
      return typeof v === 'string' ? v.trim() : '';
    };
    const flag = (field: string) => {
      if (typeof item[field] !== 'boolean') problems.push(`"${field}" must be true or false`);
      return item[field] === true;
    };
    const [category, subcategory] = resolveName(t, text('category', 40), text('subcategory', 40));
    const cat = t.categories[category];
    if (category && !cat) problems.push(`unknown category "${category}" (add it to taxonomy.json with a description, or use an existing one)`);
    else if (cat && subcategory && !(subcategory in cat.subcategories)) {
      problems.push(`unknown subcategory "${category}/${subcategory}" (add it to taxonomy.json with a description, or use an existing one)`);
    }
    const role = text('role', 40);
    if (role && !(role in t.roles)) problems.push(`unknown role "${role}"`);
    const layer = text('layer', 20);
    if (layer && !(layer in t.layers)) problems.push(`unknown layer "${layer}"`);
    const tags = item.tags;
    if (!Array.isArray(tags) || tags.length > 8 || tags.some((tag) => typeof tag !== 'string' || !/^[a-z0-9][a-z0-9 -]{0,31}$/.test(tag))) {
      problems.push('"tags" must be a list of at most 8 short lowercase words');
    }
    const caption = text('caption', 140);
    const confidence = item.confidence;
    if (typeof confidence !== 'number' || !(confidence >= 0 && confidence <= 1)) problems.push('"confidence" must be a number from 0 to 1');
    const note = item.note;
    if (note !== undefined && (typeof note !== 'string' || note.length > 200)) problems.push('"note" must be text of at most 200 characters');
    const description: Description = {
      category, subcategory, role, layer, tags: Array.isArray(tags) ? (tags as string[]) : [],
      tileable: flag('tileable'), text: flag('text'), unsuitable: flag('unsuitable'), caption,
      confidence: typeof confidence === 'number' ? confidence : 0,
      ...(typeof note === 'string' && note.trim() ? { note: note.trim() } : {}),
    };
    if (problems.length) errors.push(...problems.map((p) => `${where}: ${p}`));
    else items.set(cell as number, description);
  }
  for (const c of sheet.cells) if (!items.has(c.cell) && !errors.some((e) => e.startsWith(`cell ${c.cell}:`))) errors.push(`cell ${c.cell}: missing`);
  if (errors.length) return { errors };
  return { items, taxonomy: Number.isInteger(answer.taxonomy) ? (answer.taxonomy as number) : t.version };
}

// ---------------------------------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------------------------------

const readJson = <T>(file: string): T => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) as T;
const writeJson = (file: string, value: unknown) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeFileAtomic(file, Buffer.from(JSON.stringify(value, null, 1) + '\n'));
};
const ASSETS = path.join(CACHE, 'assets.json');
const readAssets = () => fs.existsSync(ASSETS) ? readJson<VisualAsset[]>(ASSETS) : [];
const buildsDir = (store: string) => path.join(store, 'builds');
const answerFile = (store: string, build: string, sheet: number) =>
  path.join(store, 'answers', build, `sheet-${String(sheet).padStart(4, '0')}.json`);

export function loadTaxonomy(store = STORE): Taxonomy {
  const file = path.join(store, 'taxonomy.json');
  if (!fs.existsSync(file)) writeJson(file, SEED_TAXONOMY);
  return readJson<Taxonomy>(file);
}

export function listBuilds(store = STORE): BuildRecord[] {
  const dir = buildsDir(store);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => /^b\d{3,}\.json$/.test(f)).sort().map((f) => readJson<BuildRecord>(path.join(dir, f)));
}

export function defaultOut(store: string): string {
  const desktop = path.join(os.homedir(), 'Desktop');
  return store === STORE && fs.existsSync(desktop) ? path.join(desktop, 'Soldat scenery sheets (temp)') : path.join(store, 'sheets');
}

/** A copied store still names the sheet folder of the store it came from, which it must not change */
const ownsSheets = (store: string, build: BuildRecord) => store === STORE || path.resolve(build.out).startsWith(store + path.sep);

const storeOf = (named: Map<string, string>) => path.resolve(named.get('store') ?? STORE);

/** Number of maps that use each asset index (from the visual dataset's maps.jsonl) */
async function readUses(file: string, count: number): Promise<Uint32Array> {
  const uses = new Uint32Array(count);
  if (!fs.existsSync(file)) return uses;
  const lines = readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity });
  for await (const line of lines) {
    if (!line.trim()) continue;
    let map: { props?: unknown[][]; texture?: unknown; edge?: unknown };
    try { map = JSON.parse(line); } catch { continue; }
    const seen = new Set<number>();
    for (const prop of map.props ?? []) if (typeof prop?.[0] === 'number') seen.add(prop[0]);
    for (const value of [map.texture, map.edge]) if (typeof value === 'number') seen.add(value);
    for (const index of seen) if (index >= 0 && index < count) uses[index]++;
  }
  return uses;
}

/** Every valid answer of every build; the newest answer file wins per picture */
export function collectAnswers(store = STORE, t = loadTaxonomy(store)) {
  const records = new Map<string, DescriptionRecord>();
  const stamps = new Map<string, number>();
  const errors: Array<{ file: string; errors: string[] }> = [];
  const answered = new Map<string, Set<number>>();
  for (const build of listBuilds(store)) {
    const done = new Set<number>();
    answered.set(build.build, done);
    const dir = path.join(store, 'answers', build.build);
    if (!fs.existsSync(dir)) continue;
    const bySheet = new Map(build.sheets.map((s) => [s.sheet, s]));
    for (const name of fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort()) {
      const file = path.join(dir, name);
      const number = Number(/^sheet-(\d+)\.json$/.exec(name)?.[1]);
      const sheet = bySheet.get(number);
      if (!sheet) { errors.push({ file, errors: [`build ${build.build} has no sheet ${name.replace('.json', '')}`] }); continue; }
      let raw: unknown;
      try { raw = readJson(file); } catch (err) { errors.push({ file, errors: [`not valid JSON: ${(err as Error).message}`] }); continue; }
      const result = checkAnswer(raw, sheet, build.build, t);
      if ('errors' in result) { errors.push({ file, errors: result.errors }); continue; }
      done.add(sheet.sheet);
      const mtime = fs.statSync(file).mtimeMs;
      for (const cell of sheet.cells) {
        const d = result.items.get(cell.cell)!;
        for (const key of cell.names) {
          if ((stamps.get(key) ?? -1) > mtime) continue;
          stamps.set(key, mtime);
          records.set(key, {
            key, group: cell.group, width: cell.width, height: cell.height, uses: cell.uses, ...d,
            build: build.build, sheet: sheet.sheet, cell: cell.cell, taxonomy: result.taxonomy,
            answeredAt: new Date(mtime).toISOString(),
          });
        }
      }
    }
  }
  return { records, errors, answered };
}

// ---------------------------------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------------------------------

const xml = (s: string) => s.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]!);

async function renderSheet(sheet: SheetRecord, cols: number, rows: number, total: number, image: (key: string) => Buffer,
  file: string, format: 'png' | 'jpg') {
  const width = cols * CELL + (cols + 1) * GAP;
  const height = HEADER + rows * (LABEL + CELL) + (rows + 1) * GAP;
  const canvas = Buffer.alloc(width * height * 4);
  const fill = (x0: number, y0: number, w: number, h: number, r: number, g: number, b: number) => {
    for (let y = y0; y < y0 + h; y++) {
      for (let x = x0; x < x0 + w; x++) {
        const i = (y * width + x) * 4;
        canvas[i] = r; canvas[i + 1] = g; canvas[i + 2] = b; canvas[i + 3] = 255;
      }
    }
  };
  fill(0, 0, width, height, 16, 16, 20);
  const bin = BINS.find((b) => b.name === sheet.bin)!;
  const svg: string[] = [
    `<text x="10" y="27" font-family="${FONT}" font-size="20" font-weight="700" fill="#ffffff">Sheet ${sheet.sheet} of ${total}</text>`,
    `<text x="${width - 10}" y="27" text-anchor="end" font-family="${FONT}" font-size="16" fill="#b8b8c4">${xml(bin.label)} · cells 1-${sheet.cells.length}</text>`,
  ];
  for (const cell of sheet.cells) {
    const col = (cell.cell - 1) % cols, row = Math.floor((cell.cell - 1) / cols);
    const x0 = GAP + col * (CELL + GAP), y0 = HEADER + GAP + row * (LABEL + CELL + GAP);
    fill(x0, y0, CELL, LABEL, 43, 43, 49);
    fill(x0, y0 + LABEL, CELL, CELL, 128, 128, 128);
    const pixels = image(cell.key);
    const ox = x0 + (CELL - SIDE) / 2, oy = y0 + LABEL + (CELL - SIDE) / 2;
    for (let y = 0; y < SIDE; y++) {
      for (let x = 0; x < SIDE; x++) {
        const s = (y * SIDE + x) * 4, a = pixels[s + 3];
        if (!a) continue;
        const d = ((oy + y) * width + ox + x) * 4;
        for (let c = 0; c < 3; c++) canvas[d + c] = Math.round((pixels[s + c] * a + canvas[d + c] * (255 - a)) / 255);
      }
    }
    const copies = cell.names.length > 1 ? ` · ${cell.names.length} files` : '';
    svg.push(
      `<text x="${x0 + 8}" y="${y0 + 26}" font-family="${FONT}" font-size="24" font-weight="700" fill="#ffffff">#${cell.cell}</text>`,
      `<text x="${x0 + CELL - 8}" y="${y0 + 23}" text-anchor="end" font-family="${FONT}" font-size="15" fill="#c8c8d0">${cell.width}×${cell.height}${copies}</text>`
    );
  }
  const overlay = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${svg.join('')}</svg>`);
  const out = sharp(canvas, { raw: { width, height, channels: 4 } }).composite([{ input: overlay, top: 0, left: 0 }]).removeAlpha();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  await (format === 'jpg' ? out.jpeg({ quality: 90, chromaSubsampling: '4:4:4' }) : out.png({ compressionLevel: 9 })).toFile(file);
}

/** Sheet numbers as short ranges, for example "1–79, 709" */
export function sheetRanges(numbers: number[]): string {
  const sorted = [...numbers].sort((a, b) => a - b);
  const parts: string[] = [];
  for (let i = 0; i < sorted.length;) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j++;
    parts.push(i === j ? `${sorted[i]}` : `${sorted[i]}–${sorted[j]}`);
    i = j + 1;
  }
  return parts.join(', ');
}

/**
 * Accounts for every file of the build's kinds in the visual cache: in a cell on a sheet (one picture with
 * any number of identical or mirrored copies), or the reason it is not on a sheet.
 */
export function accountFiles(build: BuildRecord, records: Map<string, DescriptionRecord>, assets: VisualAsset[]) {
  const onSheets = new Set(build.sheets.flatMap((s) => s.cells.flatMap((c) => c.names)));
  const empty = new Set(build.empty);
  const cells = build.sheets.reduce((sum, s) => sum + s.cells.length, 0);
  const notShown: Array<{ key: string; reason: 'described' | 'empty' | 'unreadable' | 'newer'; detail: string }> = [];
  let total = 0;
  for (const asset of assets) {
    if (!build.kinds.includes(asset.kind)) continue;
    total++;
    const key = `${asset.kind}/${asset.name}`;
    if (onSheets.has(key)) continue;
    const described = records.get(key);
    if (!asset.valid) notShown.push({ key, reason: 'unreadable', detail: 'unreadable: broken, or not an image' });
    else if (described) notShown.push({ key, reason: 'described', detail: `described in build ${described.build}, sheet ${described.sheet}` });
    // The visual cache keeps the first frame of an animated GIF, as the map preview does
    else if (empty.has(key)) notShown.push({ key, reason: 'empty', detail: /\.gif$/i.test(key) ? 'nothing visible in the first frame' : 'nothing visible' });
    else notShown.push({ key, reason: 'newer', detail: 'not in this build yet: run make --append' });
  }
  notShown.sort((a, b) => a.detail.localeCompare(b.detail, 'en', { numeric: true }) || a.key.localeCompare(b.key));
  const of = (reason: string) => notShown.filter((n) => n.reason === reason).length;
  return {
    total, cells, files: onSheets.size, copies: onSheets.size - cells, notShown,
    described: of('described'), empty: of('empty'), unreadable: of('unreadable'), newer: of('newer'),
  };
}

function writeIndex(build: BuildRecord, records: Map<string, DescriptionRecord>) {
  const count = (n: number) => n.toLocaleString('en-US');
  const assets = readAssets();
  const account = assets.length ? accountFiles(build, records, assets) : undefined;
  const parts: string[] = [];
  const contents: string[] = [];
  for (const bin of BINS) {
    const sheets = build.sheets.filter((s) => s.bin === bin.name);
    if (!sheets.length) continue;
    const ranges = sheetRanges(sheets.map((s) => s.sheet));
    const pictures = sheets.reduce((sum, s) => sum + s.cells.length, 0);
    const files = sheets.reduce((sum, s) => sum + s.cells.reduce((n, c) => n + c.names.length, 0), 0);
    contents.push(`<a href="#${bin.name}">${xml(bin.label)}</a>: sheets ${ranges}`);
    parts.push(`<h2 id="${bin.name}">${xml(bin.label)} · ${sheets.length} sheets (${ranges}) · ${count(pictures)} pictures, ${count(files)} files</h2>`);
    for (const sheet of sheets) {
      const rows = sheet.cells.map((c) => {
        const d = records.get(c.key);
        return `<tr><td>${c.cell}</td><td>${xml(c.names.map((n) => n.replace(/^[a-z]+\//, '')).join(', '))}</td><td>${c.width}×${c.height}</td>` +
          `<td>${c.uses}</td><td>${d ? xml(`${d.category}/${d.subcategory}`) : ''}</td><td>${d ? xml(d.role) : ''}</td>` +
          `<td>${d ? xml(d.caption) : ''}</td><td>${d ? d.confidence.toFixed(2) : ''}</td></tr>`;
      }).join('');
      const done = sheet.cells.every((c) => records.has(c.key));
      parts.push(`<section><img loading="lazy" src="${xml(sheet.file)}" alt="Sheet ${sheet.sheet}">` +
        `<details${done ? '' : ' class="todo"'}><summary>Sheet ${sheet.sheet}${done ? ' · described' : ''}</summary>` +
        `<table><tr><th>#</th><th>files</th><th>size</th><th>maps</th><th>category</th><th>role</th><th>caption</th><th>conf.</th></tr>${rows}</table></details></section>`);
    }
  }
  let summary = '';
  let missing = '';
  if (account) {
    const row = (n: string, text: string) => `<tr><td class="n">${n}</td><td>${text}</td></tr>`;
    const below = ' (<a href="#not-on-sheets">listed below</a>)';
    summary = `<table class="sum"><caption>All ${count(account.total)} ${xml(build.kinds.join(' and '))} files of the visual cache are accounted for</caption>` +
      row(count(account.cells), `pictures on ${count(build.sheets.length)} sheets, one per cell. The last sheets of a size section can be partly filled.`) +
      row(`+ ${count(account.copies)}`, 'copies: identical or mirrored files that share the cell of their twin. Such a cell says “· N files”, and the table under each sheet names every file.') +
      (account.described ? row(`+ ${count(account.described)}`, `files described in another build${below}`) : '') +
      (account.empty ? row(`+ ${count(account.empty)}`, `files with nothing visible: fully transparent, colour-key green, or an animated GIF whose first frame is empty${below}`) : '') +
      (account.unreadable ? row(`+ ${count(account.unreadable)}`, `unreadable files: broken, or not an image${below}`) : '') +
      (account.newer ? row(`+ ${count(account.newer)}`, `files newer than this build: run <code>make --append</code>${below}`) : '') +
      row(`= ${count(account.total)}`, 'files') + '</table>';
    // A build of a few uncertain pictures would list thousands of described files: name only the rest then
    const listed = account.described > 1000 ? account.notShown.filter((n) => n.reason !== 'described') : account.notShown;
    if (account.notShown.length) {
      missing = `<h2 id="not-on-sheets">Files not on these sheets · ${count(account.notShown.length)}</h2>` +
        (listed.length < account.notShown.length ? `<p>The ${count(account.described)} files described in other builds are not listed.</p>` : '') +
        `<table><tr><th>file</th><th>why</th></tr>${listed.map((n) => `<tr><td>${xml(n.key.replace(/^[a-z]+\//, ''))}</td><td>${xml(n.detail)}</td></tr>`).join('')}</table>`;
    }
  }
  const added = build.updated ? ` Sheets were added on ${xml(build.updated.slice(0, 10))}; older sheet images still show the earlier total in their header.` : '';
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Scenery sheets ${build.build}</title>
<style>body{background:#141418;color:#ddd;font:14px Segoe UI,Arial,sans-serif;margin:16px}h2{margin:24px 0 8px}
section{display:inline-block;vertical-align:top;margin:0 12px 16px 0;max-width:500px}img{width:500px;display:block;border:1px solid #333}
summary{cursor:pointer;color:#9cf}details.todo summary{color:#999}table{border-collapse:collapse;font-size:12px}
td,th{border:1px solid #333;padding:2px 4px;text-align:left;vertical-align:top}.sum{font-size:13px;margin:8px 0}
.sum caption{text-align:left;font-weight:600;padding:4px 0}td.n{text-align:right;white-space:nowrap}.toc a,.sum a{color:#9cf}</style></head><body>
<h1>Soldat scenery sheets · build ${build.build}</h1><p>${build.sheets.length} sheets, made ${xml(build.created)}.${added}
Disposable: <code>scenery-sheets.ts make</code> recreates them. Descriptions live in data/generator/scenery-descriptions.</p>
${summary}<p class="toc">${contents.join(' · ')}${missing ? ' · <a href="#not-on-sheets">not on these sheets</a>' : ''}</p>
${parts.join('\n')}${missing}</body></html>`;
  fs.writeFileSync(path.join(build.out, 'index.html'), html, 'utf8');
}

// ---------------------------------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------------------------------

function args(argv: string[]) {
  const named = new Map<string, string>();
  const flags = new Set<string>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) { named.set(a.slice(2), next); i++; } else flags.add(a.slice(2));
  }
  return { named, flags };
}

async function make(argv: string[]) {
  const { named, flags } = args(argv);
  const redoBelow = named.has('redo-below') ? Number(named.get('redo-below')) : undefined;
  const perBin = named.has('per-bin') ? Math.max(1, Number(named.get('per-bin'))) : Infinity;
  const store = storeOf(named);
  const previous = listBuilds(store);
  // --append adds the pictures the current build does not show yet as extra sheets of that build,
  // with its layout: existing sheet numbers, files and answers stay as they are
  const current = flags.has('append') ? previous.at(-1) : undefined;
  if (flags.has('append') && !current) throw new Error('Nothing to append to: run "make" first.');
  if (current && !ownsSheets(store, current)) throw new Error(`The sheets of ${current.build} lie outside this store (${current.out}). Run "make" without --append.`);
  const cols = current?.cols ?? Math.max(1, Math.min(8, Number(named.get('cols') ?? 4)));
  const rows = current?.rows ?? Math.max(1, Math.min(8, Number(named.get('rows') ?? 4)));
  const format = current?.format ?? (named.get('format') === 'png' ? 'png' : 'jpg');
  const kinds = current?.kinds ?? (named.get('kinds') ?? 'scenery').split(',').map((k) => k.trim()).filter(Boolean);
  const out = path.resolve(current?.out ?? named.get('out') ?? defaultOut(store));
  const shown = new Set(current?.sheets.flatMap((s) => s.cells.flatMap((c) => c.names)) ?? []);
  loadTaxonomy(store);

  const assets = readJson<VisualAsset[]>(ASSETS);
  const bin = path.join(CACHE, 'images-224.bin');
  if (!fs.existsSync(bin) || fs.statSync(bin).size !== assets.length * STRIDE) {
    throw new Error('images-224.bin is missing or out of date. Run the visual training once (npm run train:visual -- cuda).');
  }
  console.log('Counting how many maps use each picture…');
  const uses = await readUses(path.join(CACHE, 'maps.jsonl'), assets.length);
  const described = new Map([...collectAnswers(store).records.values()].map((r) => [r.key, r.confidence]));
  const fd = fs.openSync(bin, 'r');
  try {
    const read = (index: number) => {
      const buf = Buffer.alloc(STRIDE);
      fs.readSync(fd, buf, 0, STRIDE, index * STRIDE);
      return buf;
    };
    const groups = new Map<string, { indices: number[] }>();
    const empty: string[] = [];
    console.log('Grouping identical and mirrored pictures…');
    assets.forEach((asset, index) => {
      if (!asset.valid || !kinds.includes(asset.kind)) return;
      const pixels = read(index);
      // Only pictures with nothing to see on a sheet are left out. Sparse art (a starfield on a large
      // transparent canvas, a few drops) has a tiny average coverage but is still worth describing.
      let opaque = 0;
      for (let i = 3; i < pixels.length && opaque < 4; i += 4) if (pixels[i] >= 16) opaque++;
      if (opaque < 4) { empty.push(`${asset.kind}/${asset.name}`); return; }
      const group = contentGroup(pixels);
      const entry = groups.get(group) ?? { indices: [] };
      entry.indices.push(index);
      groups.set(group, entry);
    });
    const indexOf = new Map<string, number>();
    const pending: Array<Omit<SheetCell, 'cell'>> = [];
    for (const [group, { indices }] of groups) {
      const keys = indices.map((i) => `${assets[i].kind}/${assets[i].name}`);
      if (keys.some((k) => shown.has(k))) continue;
      // Skip pictures that are described, unless asked to redo all or the uncertain ones
      if (!flags.has('all')) {
        const scores = keys.map((k) => described.get(k)).filter((v): v is number => v !== undefined);
        if (scores.length && (redoBelow === undefined || Math.max(...scores) >= redoBelow)) continue;
      }
      indices.sort((a, b) => uses[b] - uses[a] || (assets[a].name < assets[b].name ? -1 : 1));
      const lead = indices[0];
      indexOf.set(`${assets[lead].kind}/${assets[lead].name}`, lead);
      pending.push({
        key: `${assets[lead].kind}/${assets[lead].name}`,
        names: indices.map((i) => `${assets[i].kind}/${assets[i].name}`),
        width: assets[lead].width, height: assets[lead].height,
        uses: indices.reduce((sum, i) => sum + uses[i], 0), group,
      });
    }
    const sheets = planSheets(pending, cols, rows, format, perBin, Math.max(0, ...(current?.sheets.map((s) => s.sheet) ?? [])) + 1);
    if (current && !sheets.length) {
      console.log(`Build ${current.build} already shows every picture that is not described yet. Nothing to add.`);
      return;
    }
    const build: BuildRecord = current
      ? { ...current, sheets: [...current.sheets, ...sheets], empty, updated: new Date().toISOString() }
      : {
        build: `b${String(previous.length + 1).padStart(3, '0')}`, created: new Date().toISOString(), out, cols, rows, format,
        kinds, sheets, empty,
      };
    if (!current) {
      // Remove only the sheet files older builds wrote into this folder
      for (const old of previous.filter((b) => path.resolve(b.out) === out)) {
        for (const s of old.sheets) {
          for (const f of [s.file, s.file.replace(/\.(png|jpg)$/, '.json')]) fs.rmSync(path.join(out, f), { force: true });
        }
      }
    }
    fs.mkdirSync(out, { recursive: true });
    console.log(`Rendering ${sheets.length} sheets (${pending.length} pictures, ${empty.length} with nothing visible skipped) into ${out}`);
    let done = 0;
    const queue = [...sheets];
    await Promise.all(Array.from({ length: 4 }, async () => {
      for (let sheet = queue.shift(); sheet; sheet = queue.shift()) {
        await renderSheet(sheet, cols, rows, build.sheets.length, (key) => read(indexOf.get(key)!), path.join(out, sheet.file), format);
        writeJson(path.join(out, sheet.file.replace(/\.(png|jpg)$/, '.json')), { build: build.build, ...sheet });
        if (++done % 50 === 0 || done === sheets.length) console.log(`  ${done}/${sheets.length}`);
      }
    }));
    writeJson(path.join(buildsDir(store), `${build.build}.json`), build);
    writeIndex(build, collectAnswers(store).records);
    console.log(current
      ? `Build ${build.build}: added sheets ${sheets[0]?.sheet ?? '-'}-${sheets.at(-1)?.sheet ?? '-'} (${sheets.length}), now ${build.sheets.length} sheets in ${out}.`
      : `Build ${build.build}: ${sheets.length} sheets in ${out} (open index.html to browse).`);
  } finally {
    fs.closeSync(fd);
  }
}

function next(argv: string[]) {
  const { named, flags } = args(argv);
  const count = Math.max(1, Number(named.get('count') ?? 5));
  const store = storeOf(named);
  const build = listBuilds(store).at(-1);
  if (!build) throw new Error('No sheets yet: run "make" first.');
  const { answered } = collectAnswers(store);
  const done = answered.get(build.build) ?? new Set<number>();
  const left = build.sheets.filter((s) => !done.has(s.sheet));
  const usesOf = (s: SheetRecord) => s.cells.reduce((sum, c) => sum + c.uses, 0);
  let pick: SheetRecord[];
  if (flags.has('spread') && left.length > count) {
    // An even spread over all size bins, for a pilot
    pick = Array.from({ length: count }, (_, i) => left[Math.floor((i + 0.5) * left.length / count)]);
  } else {
    // The most used pictures first: a third of the sheets covers most of the art placed in maps
    const ordered = named.get('by') === 'size' ? left : [...left].sort((a, b) => usesOf(b) - usesOf(a) || a.sheet - b.sheet);
    pick = ordered.slice(0, count);
  }
  console.log(`Build ${build.build}: ${build.sheets.length - left.length} of ${build.sheets.length} sheets described, ${left.length} left.`);
  for (const sheet of pick) {
    console.log(`\nSheet ${sheet.sheet} · ${BINS.find((b) => b.name === sheet.bin)!.label} · ${sheet.cells.length} cells · used ${usesOf(sheet)} times in maps`);
    console.log(`  image:  ${path.join(build.out, sheet.file)}`);
    console.log(`  answer: ${answerFile(store, build.build, sheet.sheet)}`);
    for (const c of sheet.cells) {
      const more = c.names.length > 1 ? ` (+${c.names.length - 1} copies)` : '';
      console.log(`  ${String(c.cell).padStart(2)}  ${c.key.replace(/^[a-z]+\//, '')}${more}  ${c.width}×${c.height}  ${c.uses} map${c.uses === 1 ? '' : 's'}`);
    }
  }
  if (!pick.length) console.log('Nothing left in this build.');
}

/** The descriptions the present file holds by key; a line that cannot be read counts as none */
function writtenKeys(file: string): string[] {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').flatMap((line) => {
    try { return [String(JSON.parse(line).key)]; } catch { return []; }
  });
}

export function check(store = STORE, assets = readAssets()) {
  const t = loadTaxonomy(store);
  const problems = taxonomyProblems(t);
  if (problems.length) {
    console.log('taxonomy.json has problems, fix them first:');
    for (const p of problems) console.log(`  - ${p}`);
    process.exitCode = 1;
    return;
  }
  const { records, errors, answered } = collectAnswers(store, t);
  for (const e of errors.slice(0, 40)) {
    console.log(`${e.file}`);
    for (const m of e.errors.slice(0, 12)) console.log(`  - ${m}`);
    if (e.errors.length > 12) console.log(`  … and ${e.errors.length - 12} more`);
  }
  if (errors.length > 40) console.log(`… and ${errors.length - 40} more files with problems`);
  if (errors.length) process.exitCode = 1;
  const target = path.join(store, 'descriptions.jsonl');
  const lost = writtenKeys(target).filter((key) => !records.has(key));
  if (lost.length) {
    console.log(`Nothing was written: ${lost.length} files described in descriptions.jsonl have no valid answer any more, for example ${lost[0]}.`);
    console.log('Repair the answers or taxonomy.json (a renamed entry needs an alias). To accept the loss, move descriptions.jsonl away first.');
    process.exitCode = 1;
    return;
  }
  // The files of one cell only look the same at 224 px; each has its own size
  for (const a of assets) {
    const record = records.get(`${a.kind}/${a.name}`);
    if (record) { record.width = a.width; record.height = a.height; }
  }
  const lines = [...records.values()].sort((a, b) => (a.key < b.key ? -1 : 1)).map((r) => JSON.stringify(r));
  fs.mkdirSync(store, { recursive: true });
  writeFileAtomic(target, Buffer.from(lines.join('\n') + (lines.length ? '\n' : '')));
  const byCategory: Record<string, number> = {};
  const bySubcategory: Record<string, number> = {};
  const groups = new Set<string>();
  for (const r of records.values()) {
    if (groups.has(r.group)) continue;
    groups.add(r.group);
    byCategory[r.category] = (byCategory[r.category] ?? 0) + 1;
    bySubcategory[`${r.category}/${r.subcategory}`] = (bySubcategory[`${r.category}/${r.subcategory}`] ?? 0) + 1;
  }
  const unused = Object.entries(t.categories).flatMap(([c, v]) => Object.keys(v.subcategories).map((s) => `${c}/${s}`))
    .filter((name) => !bySubcategory[name]);
  const builds = listBuilds(store);
  writeJson(path.join(store, 'summary.json'), {
    taxonomy: t.version, pictures: groups.size, files: records.size,
    lowConfidence: [...records.values()].filter((r) => r.confidence < 0.5).length,
    unsuitable: [...records.values()].filter((r) => r.unsuitable).length,
    builds: builds.map((b) => ({ build: b.build, sheets: b.sheets.length, described: answered.get(b.build)?.size ?? 0 })),
    byCategory, bySubcategory, unusedSubcategories: unused, invalidAnswerFiles: errors.length,
  });
  const current = builds.at(-1);
  if (current && ownsSheets(store, current) && fs.existsSync(current.out)) writeIndex(current, records);
  console.log(`${groups.size} pictures (${records.size} files) described · ${errors.length} answer files need fixing.`);
}

function status(argv: string[]) {
  const store = storeOf(args(argv).named);
  const builds = listBuilds(store);
  const { records, errors, answered } = collectAnswers(store);
  for (const b of builds) console.log(`${b.build}: ${answered.get(b.build)?.size ?? 0}/${b.sheets.length} sheets described · ${b.out}`);
  console.log(`${records.size} files described · ${errors.length} answer files need fixing · taxonomy v${loadTaxonomy(store).version}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, ...rest] = process.argv.slice(2);
  const commands: Record<string, (argv: string[]) => unknown> = { make, next, status, check: (argv) => check(storeOf(args(argv).named)) };
  const run = commands[command ?? ''];
  if (!run) {
    console.log('Usage: npx tsx scripts/ai/scenery-sheets.ts make|next|check|status  (see the comment at the top of the file)');
    process.exitCode = 2;
  } else {
    Promise.resolve().then(() => run(rest)).catch((err) => {
      console.error(err instanceof Error ? err.message : err);
      process.exitCode = 1;
    });
  }
}
