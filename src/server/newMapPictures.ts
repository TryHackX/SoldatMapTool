import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileNameFrom } from '../shared/mapFileName';
import { AssetBindings, fold, inspectArchiveImage, type CatalogFile } from './archiveBindings';
import type { SoldatAssetResolver } from './assetResolver';
import { unusableSegment } from './diskPath';
import { comparePicture } from './nearCopies';

const FOLDER = { scenery: 'scenery-gfx', texture: 'textures', edge: 'textures/edges' } as const;
type Folder = typeof FOLDER[keyof typeof FOLDER];
/** So long a name of a picture may be in a map file */
const LONGEST = { scenery: 50, texture: 24 } as const;
const stemOf = (name: string) => name.slice(0, name.length - path.posix.extname(name).length);
const sha256 = (data: Uint8Array | string) => createHash('sha256').update(data).digest('hex');

/** A picture under its name in a folder of the game. `rel` stands on one that is only planned: its place in the game folder. */
interface Lying { name: string; file: string; size: number; sha256?: string; rel?: string }
/** What a map writes for a picture. `files`: the planned pictures it needs, by their places in the game folder */
export interface PlacedPicture { ref: string; files: string[]; missing?: true }

/** The picture the game shows for a reference: a PNG stands in for every other format */
function shown(group: readonly Lying[], ref: string): Lying | undefined {
  const names = [stemOf(fold(ref)) + '.png', fold(ref), stemOf(fold(ref)) + '.bmp'];
  return names.map((name) => group.find((one) => fold(one.name) === name)).find((one) => one);
}

/**
 * Finds the pictures of the maps of a pack and plans the names under which they can lie in the game folder. No file there is
 * written over, and no map of the library looks different afterwards: where the game has another picture under a name, the
 * picture of the pack gets a new one, which its map has to be told. A picture the game has already is not planned again.
 */
export class NewMapPictures {
  /** The planned pictures: their places in the game folder and the files of the pack */
  public readonly planned = new Map<string, CatalogFile>();
  private readonly lying = new Map<Folder, Map<string, Lying[]>>();
  private readonly bySize = new Map<string, Lying[]>();
  private readonly usable = new Map<string, boolean>();
  private readonly placed = new Map<string, Promise<string | undefined>>();

  /** `index`: the pictures of the pack, `fileOf`: where the unpacked bytes of one lie */
  constructor(resolver: SoldatAssetResolver, private readonly index: AssetBindings, private readonly fileOf: (sha256: string) => string) {
    for (const folder of Object.values(FOLDER)) {
      this.lying.set(folder, new Map());
      // Pictures of other map folders are none of the game
      for (const { diskName, fullPath, size, sourcePriority } of resolver.listCategoryEntries(folder)) {
        if (sourcePriority < 2) this.lay(folder, { name: diskName, file: fullPath, size });
      }
    }
  }

  private group(folder: Folder, name: string): Lying[] {
    return this.lying.get(folder)!.get(stemOf(fold(name))) ?? [];
  }

  private lay(folder: Folder, picture: Lying): void {
    const stem = stemOf(fold(picture.name)), size = folder + '|' + picture.size;
    this.lying.get(folder)!.set(stem, [...this.group(folder, picture.name), picture]);
    this.bySize.set(size, [...this.bySize.get(size) ?? [], picture]);
  }

  /** The picture of the pack for a reference of one of its maps; a damaged one is none */
  private async inPack(kind: keyof typeof FOLDER, name: string, scope: string, modern = true): Promise<CatalogFile | undefined> {
    const found = this.index.resolve(kind, name, scope, modern, kind === 'edge');
    if (!('file' in found)) return undefined;
    const { file } = found;
    if (!this.usable.has(file.sha256)) this.usable.set(file.sha256, !!await inspectArchiveImage(await fs.promises.readFile(this.fileOf(file.sha256)), file.name));
    return this.usable.get(file.sha256) ? file : undefined;
  }

  private async sameBytes(there: Lying, picture: CatalogFile): Promise<boolean> {
    if (there.size !== picture.size) return false;
    there.sha256 ??= sha256(await fs.promises.readFile(there.file));
    return there.sha256 === picture.sha256;
  }

  /** The file a map of the pack shows for a scenery, for a comparison with a map of the library */
  public async drawing(name: string, scope: string): Promise<string | undefined> {
    const own = await this.inPack('scenery', name, scope);
    return own ? this.fileOf(own.sha256) : shown(this.group(FOLDER.scenery, name), name)?.file;
  }

  /** Decides where the picture for the reference `ref` of a map lies, and plans it when it has to be written */
  public async place(kind: 'scenery' | 'texture', ref: string, scope: string): Promise<PlacedPicture> {
    const folder = FOLDER[kind];
    // Without a name the game takes its own ground
    if (!ref) return { ref, files: [] };
    const own = await this.inPack(kind, ref, scope);
    if (!own) return shown(this.group(folder, ref), ref) ? this.placedAs(kind, ref) : { ref, files: [], missing: true };
    // The old small drawing beside a large PNG goes with it: tools read the size of the scenery from it
    const small = await this.inPack(kind, ref, scope, false), edge = kind === 'texture' ? await this.inPack('edge', ref, scope) : undefined;
    const pictures = [own, ...(small && small.sha256 !== own.sha256 ? [small] : [])], key = JSON.stringify([kind, fold(ref), pictures.map((one) => one.sha256), edge?.sha256]);
    if (!this.placed.has(key)) this.placed.set(key, this.plan(kind, ref, pictures, edge));
    return this.placedAs(kind, await this.placed.get(key)! ?? ref);
  }

  private placedAs(kind: 'scenery' | 'texture', ref: string): PlacedPicture {
    const all = [...this.group(FOLDER[kind], ref), ...(kind === 'texture' ? this.group(FOLDER.edge, ref) : [])];
    return { ref, files: all.flatMap(({ rel }) => rel ?? []) };
  }

  /** The new reference, or nothing when the map keeps its own */
  private async plan(kind: 'scenery' | 'texture', ref: string, pictures: CatalogFile[], edge?: CatalogFile): Promise<string | undefined> {
    const folder = FOLDER[kind], [own] = pictures, there = shown(this.group(folder, ref), ref), edgeThere = shown(this.group(FOLDER.edge, ref), ref);
    if (there && (!edge || edgeThere)) {
      if (await this.sameBytes(there, own) && (!edge || await this.sameBytes(edgeThere!, edge))) return undefined;
      // The same picture saved again, or a larger drawing of the same thing: the game shows that one in every other map too
      const seen = await comparePicture({ referencedName: 'there', diskFullPath: there.file }, { referencedName: 'own', diskFullPath: this.fileOf(own.sha256) });
      if (seen?.same || (seen?.sameThing && seen.newer === 'left')) return undefined;
    }
    if (!this.group(folder, ref).length && !(edge && this.group(FOLDER.edge, ref).length) && !unusableSegment(ref) && !ref.startsWith('.')) {
      this.write(kind, ref, pictures, edge);
      return undefined;
    }
    const twin = edge ? undefined : await this.twin(kind, own);
    if (twin) return twin;
    const ext = path.posix.extname(ref), digest = sha256([...pictures, ...(edge ? [edge] : [])].map((one) => one.sha256).join('|'));
    for (let n = 0; ; n++) {
      const end = '_' + digest.slice(0, 8) + (n ? '_' + n : ''), name = (fileNameFrom(stemOf(ref)) || 'picture').slice(0, LONGEST[kind] - end.length - Math.max(4, ext.length)) + end + ext;
      const known = shown(this.group(folder, name), name);
      if (known && await this.sameBytes(known, own)) return name;
      if (known || (edge && this.group(FOLDER.edge, name).length)) continue;
      this.write(kind, name, pictures, edge);
      return name;
    }
  }

  /** The name under which the game has these very bytes already */
  private async twin(kind: 'scenery' | 'texture', own: CatalogFile): Promise<string | undefined> {
    const folder = FOLDER[kind];
    for (const one of this.bySize.get(folder + '|' + own.size) ?? []) {
      if (one.name.length <= LONGEST[kind] && shown(this.group(folder, one.name), one.name) === one &&
        !(kind === 'texture' && this.group(FOLDER.edge, one.name).length) && await this.sameBytes(one, own)) return one.name;
    }
    return undefined;
  }

  private write(kind: 'scenery' | 'texture', ref: string, pictures: CatalogFile[], edge?: CatalogFile): void {
    const wanted = path.posix.extname(ref);
    for (const [folder, picture] of [...pictures.map((one) => [FOLDER[kind], one] as const), ...(edge ? [[FOLDER.edge, edge] as const] : [])]) {
      const ext = path.posix.extname(picture.name), name = stemOf(ref) + (fold(ext) === fold(wanted) ? wanted : ext.toLowerCase()), rel = folder + '/' + name;
      this.planned.set(rel, picture);
      this.lay(folder, { name, file: this.fileOf(picture.sha256), size: picture.size, sha256: picture.sha256, rel });
    }
  }
}
