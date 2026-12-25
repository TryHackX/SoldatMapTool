import { diskPathKey } from './diskPath';
import fs from 'fs';
import path from 'path';
import { createHash } from 'node:crypto';
import { AssetStatus, ExtraMapSource, ResolvedAssetInfo } from '../shared/apiTypes';

export interface DirFileEntry {
  diskName: string;
  fullPath: string;
  size: number;
  mtimeMs?: number;
  sourcePriority: number; // 0 = main Soldat dir, 1 = Soldat downloads/, 2+ = extra archive roots
}

export type AssetCategory =
  | 'textures'
  | 'textures/edges'
  | 'textures/objects'
  | 'scenery-gfx'
  | 'sparks-gfx'
  | 'objects-gfx'
  | 'interface-gfx'
  | 'weapons-gfx';

/** Looks at many files, a few at a time beside the other work. After the computer was switched on every look waits for the disk;
 * what reads the files one after the other then finds them in memory. */
export async function lookAhead(files: Iterable<string>): Promise<void> {
  const next = files[Symbol.iterator]();
  await Promise.all(Array.from({ length: 32 }, async () => {
    for (let one = next.next(); !one.done; one = next.next()) await fs.promises.stat(one.value).catch(() => undefined);
  }));
}

export class SoldatAssetResolver {
  private soldatRoot: string;
  private extraSources: ExtraMapSource[];
  private readonlyExact = new Set<string>();      // e.g. "textures/ananas.bmp"
  private readonlyPngBmpStem = new Set<string>(); // e.g. "textures/ananas" (for .bmp <-> .png vanilla parity)

  private readonly indexes = new Map<string, Map<string, DirFileEntry>>();
  private read = false;
  private preparing?: Promise<void>;
  private packageIndexes = new Map<string, Map<string, Map<string, DirFileEntry>>>();
  private packageKeys = new Map<string,string>();
  private lostFileAt = -Infinity;
  /** Stands for all picture files as the last reload found them */
  public pictures = '';
  /** Changes when a reload found other pictures than before: what was resolved earlier may then be wrong */
  public version = 0;

  constructor(soldatRoot: string, extraSources: ExtraMapSource[] = [],
    private readonly mode: 'full' | 'dependency-check' = 'full') {
    this.soldatRoot = soldatRoot;
    this.extraSources = extraSources;
    if (mode === 'dependency-check') this.reload();
  }

  /** The files of the folders by category. They are read when they are needed first, so that the program can start before. */
  private get dirIndexes(): Map<string, Map<string, DirFileEntry>> {
    if (!this.read) this.reload();
    return this.indexes;
  }

  /** Before the folders are read for the first time: the reading itself then takes a second and not half a minute */
  public async prepare(): Promise<void> {
    if (this.read) return;
    await (this.preparing ??= (async () => {
      for (const [, dir] of this.folders()) {
        const names = await fs.promises.readdir(dir).catch(() => []);
        await lookAhead(names.map((name) => path.join(dir, name)));
      }
    })());
  }

  public getRoot(): string {
    return this.soldatRoot;
  }

  /** The folders themselves are read by the next reload(). */
  public updateSources(soldatRoot: string, extraSources: ExtraMapSource[]): void {
    this.soldatRoot = soldatRoot;
    this.extraSources = extraSources;
  }

  public reload(): void {
    this.read = true;
    this.readonlyExact.clear();
    this.readonlyPngBmpStem.clear();
    this.indexes.clear();
    this.packageIndexes.clear();
    this.packageKeys.clear();

    const roPath = path.join(this.soldatRoot, 'readonly.txt');
    if (fs.existsSync(roPath)) {
      const content = fs.readFileSync(roPath, 'utf-8');
      for (const rawLine of content.split(/\r?\n/)) {
        const line = rawLine.trim().replace(/\\/g, '/').toLowerCase();
        if (!line) continue;
        this.readonlyExact.add(line);
        const ext = path.posix.extname(line);
        if (ext === '.bmp' || ext === '.png') {
          const stem = line.slice(0, -ext.length);
          this.readonlyPngBmpStem.add(stem);
        }
      }
    }

    for (const [category, dir, priority] of this.folders()) this.indexDirectoryIntoCategory(category, dir, priority);
    this.compareWithLastReload();
  }

  /** The folders with pictures and the maps of the game, with their category and their place in the search */
  private folders(): Array<[category: string, dir: string, priority: number]> {
    const found: Array<[string, string, number]> = [];
    // Workshop reviews check current filenames, never stale scan results. They need no metadata
    // or render assets, and an unreadable directory must not pass for an empty one.
    const coreCategories = this.mode === 'dependency-check' ? ['textures', 'scenery-gfx'] : [
      'maps',
      'textures',
      'textures/edges',
      'textures/objects',
      'scenery-gfx',
      'sparks-gfx',
      'objects-gfx',
      'interface-gfx',
      'weapons-gfx',
      'mods/classic/textures',
      'mods/classic/textures/objects',
      'mods/classic/weapons-gfx',
    ];

    for (const relDir of coreCategories) {
      found.push([relDir, path.join(this.soldatRoot, ...relDir.split('/')), 0]);
    }

    // Also index Soldat 1.7+ downloads/ subfolders as fallback (priority 1)
    for (const dlSub of ['textures', 'textures/edges', 'scenery-gfx']) {
      found.push([dlSub, path.join(this.soldatRoot, 'downloads', ...dlSub.split('/')), 1]);
    }

    // Index sibling/root textures & scenery-gfx from any extra map archive folders (priority 2+)
    // e.g. if user adds D:\SoldatArchive\maps or D:\SoldatArchive, check both D:\SoldatArchive\scenery-gfx and parent!
    const checkedRoots = new Set<string>([diskPathKey(this.soldatRoot)]);
    let prio = 2;
    for (const extra of this.extraSources) {
      if (!extra.enabled || !extra.path) continue;
      const candidateRoots = [path.resolve(extra.path), path.resolve(extra.path, '..')];
      for (const candRoot of candidateRoots) {
        const normKey = diskPathKey(candRoot);
        if (checkedRoots.has(normKey)) continue;
        const hasTex = fs.existsSync(path.join(candRoot, 'textures'));
        const hasScen = fs.existsSync(path.join(candRoot, 'scenery-gfx'));
        if (this.mode === 'dependency-check' || hasTex || hasScen) {
          checkedRoots.add(normKey);
          found.push(['textures', path.join(candRoot, 'textures'), prio], ['textures/edges', path.join(candRoot, 'textures', 'edges'), prio],
            ['scenery-gfx', path.join(candRoot, 'scenery-gfx'), prio]);
          prio++;
        }
      }
    }
    return found;
  }

  /** Whether this picture file is known in this state; without `stat` whether it is known at all */
  public knows(file: string, stat?: fs.Stats): boolean {
    const key = diskPathKey(file), exact = '\0' + path.basename(file);
    for (const files of [this.dirIndexes, ...this.packageIndexes.values()].flatMap((indexes) => [...indexes.values()])) {
      const found = files.get(exact);
      if (found && diskPathKey(found.fullPath) === key) return !stat || (found.size === stat.size && found.mtimeMs === stat.mtimeMs);
    }
    return false;
  }

  /** The folders in which the game and the map folders keep their pictures, whether they are there or not */
  public pictureFolders(): string[] {
    const roots = [this.soldatRoot, path.join(this.soldatRoot, 'downloads'), ...this.extraSources.filter(({ enabled, path: dir }) => enabled && dir)
      .flatMap(({ path: dir }) => [path.resolve(dir), path.resolve(dir, '..')])];
    return roots.flatMap((root) => [path.join(root, 'scenery-gfx'), path.join(root, 'textures')]);
  }

  private compareWithLastReload(): void {
    const hash = createHash('sha256').update(this.soldatRoot).update([...this.readonlyExact].join('\n'));
    for (const [category, files] of this.dirIndexes) {
      if (category === 'maps') continue; // the scanner reads the maps itself
      hash.update('\0' + category);
      for (const f of files.values()) hash.update(`\n${f.fullPath}|${f.size}|${f.mtimeMs}`);
    }
    const pictures = hash.digest('hex');
    if (pictures !== this.pictures) this.version++;
    this.pictures = pictures;
  }

  private indexDirectoryIntoCategory(categoryKey: string, absDir: string, priority: number, indexes=this.indexes): void {
    if (this.mode === 'dependency-check' && categoryKey === 'textures/edges') return;
    let map = indexes.get(categoryKey);
    if (!map) {
      map = new Map<string, DirFileEntry>();
      indexes.set(categoryKey, map);
    }
    if (this.mode === 'full' && !fs.existsSync(absDir)) return;
    try {
      const entries = fs.readdirSync(absDir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isFile() && !(this.mode === 'dependency-check' && entry.isSymbolicLink())) continue;
        const lower = entry.name.toLowerCase();
        const prior = map.get(lower);
        if (prior && prior.sourcePriority < priority) continue;

        const fullPath = path.join(absDir, entry.name);
        let size = 0, mtimeMs = 0;
        if (this.mode === 'full') {
          try {
            const meta=fs.statSync(fullPath);size=meta.size;mtimeMs=meta.mtimeMs;
          } catch {
            size = 0;
          }
        }
        const record={diskName:entry.name,fullPath,size,mtimeMs,sourcePriority:priority};
        if(!map.has(lower))map.set(lower,record);
        map.set('\0'+entry.name,record);
      }
    } catch (error) {
      if (this.mode === 'dependency-check' && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }

  public isVanillaMap(mapFileName: string): boolean {
    if (!this.read) this.reload();
    const norm = `maps/${mapFileName.toLowerCase()}`;
    return this.readonlyExact.has(norm);
  }

  public packageRootForMap(file:string,sourceId:string) {
    if(sourceId==='soldat')return undefined;
    const folder=path.dirname(file);
    return path.basename(folder).toLowerCase()==='maps'?path.dirname(folder):folder;
  }

  private packageDirectories(root:string) {
    const key=diskPathKey(root);
    let index=this.packageIndexes.get(key);
    if(index)return index;
    index=new Map();
    for(const category of ['scenery-gfx','textures','textures/edges']){
      if(this.mode === 'dependency-check' && category === 'textures/edges') continue;
      let folder:string|undefined=root;
      for(const component of category.split('/')){
        try {
          const dirs=fs.readdirSync(folder,{withFileTypes:true}).filter(e=>e.isDirectory()&&e.name.toLowerCase()===component);
          const name=dirs.find(e=>e.name===component)?.name??(dirs.length===1?dirs[0].name:undefined);
          if(!name){folder=undefined;break;}
          folder=path.join(folder,name);
        }catch(error){
          if (this.mode === 'dependency-check') throw error;
          folder=undefined;break;
        }
      }
      if(folder)this.indexDirectoryIntoCategory(category,folder,2,index);
    }
    this.packageIndexes.set(key,index);
    return index;
  }

  /** Short opaque key for decoded/GPU assets and thumbnails; re-scanning changed package images invalidates it. */
  public packageRenderKey(root:string) {
    const key=diskPathKey(root),cached=this.packageKeys.get(key);if(cached)return cached;
    const hash=createHash('sha256').update(key);
    for(const [cat,files] of this.packageDirectories(root)){
      const metadata=[...files].filter(([k])=>k.startsWith('\0')).map(([,f])=>[cat,f.diskName,f.size,f.mtimeMs]);
      metadata.sort((a,b)=>String(a[1])<String(b[1])?-1:String(a[1])>String(b[1])?1:0);
      hash.update(JSON.stringify(metadata));
    }
    const id=hash.digest('hex').slice(0,24);this.packageKeys.set(key,id);return id;
  }

  public isVanillaAsset(category: 'textures' | 'textures/edges' | 'scenery-gfx', filename: string): boolean {
    if (!this.read) this.reload();
    const clean = filename.trim().replace(/\\/g, '/').toLowerCase();
    const fullRel = `${category}/${clean}`;
    if (this.readonlyExact.has(fullRel)) return true;

    const ext = path.posix.extname(clean);
    if (ext === '.bmp' || ext === '.png') {
      const stem = `${category}/${clean.slice(0, -ext.length)}`;
      if (this.readonlyPngBmpStem.has(stem)) return true;
    }
    return false;
  }

  /**
   * Resolves a texture or scenery filename referenced inside a .pms file.
   * Implements OpenSoldat's FindImagePath (.png override + case-insensitivity)
   * while preserving exact disk filenames & full multi-source paths for MPA packaging.
   */
  public resolveMapAsset(
    category: 'textures' | 'scenery-gfx',
    rawRefName: string,
    usedCount: number,
    packageRoot?: string
  ): ResolvedAssetInfo {
    const referencedName = rawRefName.trim().replace(/\\/g, '/');
    if (!referencedName) {
      const def = category === 'textures' ? this.findBestRenderFile('textures', 'default.bmp',false,packageRoot) : null;
      return {
        category,
        referencedName: '',
        diskName: def?.diskName ?? null,
        diskFullPath: def?.fullPath ?? null,
        isVanilla: true,
        status: 'vanilla',
        usedCount,
        fileSize: 0,
      };
    }

    const lowerRef = referencedName.toLowerCase();
    const ext = path.posix.extname(lowerRef);
    const stemLower = ext ? lowerRef.slice(0, -ext.length) : lowerRef;
    const pngLower = `${stemLower}.png`;
    const local=packageRoot?this.packageDirectories(packageRoot):undefined;
    const localFiles=local?.get(category);
    const useLocal=localFiles?.has(lowerRef)||localFiles?.has(pngLower);
    const dirMap=(useLocal?localFiles:this.dirIndexes.get(category)) ?? new Map<string,DirFileEntry>();

    const exactOrCaseEntry = dirMap.get('\0'+referencedName)??dirMap.get(lowerRef) ?? null;
    const pngEntry = pngLower !== lowerRef ? (dirMap.get('\0'+referencedName.slice(0,referencedName.length-ext.length)+'.png')??dirMap.get(pngLower) ?? null) : null;

    const isVanilla = !useLocal && (exactOrCaseEntry?.sourcePriority ?? 0) < 2 &&
      (pngEntry?.sourcePriority ?? 0) < 2 && this.isVanillaAsset(category, referencedName);

    let edgeDiskName: string | null = null;
    let edgeFullPath: string | null = null;
    let edgeFileSize = 0;
    let edgeIsVanilla = false;
    if (category === 'textures') {
      const localEdges = local?.get('textures/edges');
      const edgeMap = localEdges?.has(lowerRef) || localEdges?.has(pngLower) ? localEdges : this.dirIndexes.get('textures/edges');
      if (edgeMap) {
        const edgeOrig = edgeMap.get('\0'+referencedName) ?? edgeMap.get(lowerRef);
        const edgePng = pngLower === lowerRef ? edgeOrig :
          edgeMap.get('\0'+path.posix.parse(referencedName).name+'.png') ?? edgeMap.get(pngLower);
        const chosenEdge = edgePng ?? edgeOrig;
        edgeDiskName = chosenEdge?.diskName ?? null;
        edgeFullPath = chosenEdge?.fullPath ?? null;
        edgeFileSize = chosenEdge?.size ?? 0;
        edgeIsVanilla = !!chosenEdge && chosenEdge.sourcePriority < 2 && this.isVanillaAsset('textures/edges', chosenEdge.diskName);
      }
    }

    if (!exactOrCaseEntry && !pngEntry) {
      return {
        category,
        referencedName,
        diskName: null,
        diskFullPath: null,
        pngOverrideDiskName: null,
        pngOverrideFullPath: null,
        edgeDiskName,
        edgeFullPath,
        edgeFileSize,
        edgeIsVanilla,
        isVanilla,
        status: isVanilla ? 'vanilla' : 'missing',
        usedCount,
        fileSize: 0,
      };
    }

    let status: AssetStatus = 'custom';
    let primaryEntry: DirFileEntry;
    let pngCompanion: string | null = null;
    let pngCompanionPath: string | null = null;

    if (exactOrCaseEntry) {
      primaryEntry = exactOrCaseEntry;
      if (pngEntry) {
        pngCompanion = pngEntry.diskName;
        pngCompanionPath = pngEntry.fullPath;
      }
      if (isVanilla) {
        status = 'vanilla';
      } else if (exactOrCaseEntry.diskName !== referencedName) {
        status = 'case-mismatch';
      } else {
        status = 'custom';
      }
    } else {
      primaryEntry = pngEntry!;
      status = isVanilla ? 'vanilla' : 'png-override';
    }

    return {
      category,
      referencedName,
      diskName: primaryEntry.diskName,
      diskFullPath: primaryEntry.fullPath,
      pngOverrideDiskName: pngCompanion,
      pngOverrideFullPath: pngCompanionPath,
      pngOverrideFileSize: pngCompanion ? pngEntry?.size : undefined,
      edgeDiskName,
      edgeFullPath,
      edgeFileSize,
      edgeIsVanilla,
      isVanilla,
      status,
      usedCount,
      fileSize: primaryEntry.size,
    };
  }

  /**
   * Finds the exact file path to serve for rendering in the WebGL2 viewer.
   * Supports both HD (.png override preferred) and Classic 1.6 (.bmp preferred)!
   */
  public findBestRenderFile(
    category: AssetCategory,
    rawFilename: string,
    preferClassicBmp = false,
    packageRoot?:string
  ): DirFileEntry | null {
    const clean = rawFilename.trim().replace(/\\/g, '/');
    if (!clean) return null;

    const lower = clean.toLowerCase();
    const ext = path.posix.extname(lower);
    const stem = ext ? lower.slice(0, -ext.length) : lower;
    const pngCandidate = `${stem}.png`;
    const bmpCandidate = `${stem}.bmp`;
    const originalStem=ext?clean.slice(0,-ext.length):clean;
    const candidates=preferClassicBmp?[originalStem+'.bmp',clean,originalStem+'.png']:[originalStem+'.png',clean,originalStem+'.bmp'];
    const ordered=candidates.map(n=>n.toLowerCase()===lower?clean:n);
    const lookup = (files?: Map<string,DirFileEntry>) => {
      if (files) for (const name of ordered) {
        const hit = files.get('\0'+name) ?? files.get(name.toLowerCase());
        if (hit) return hit;
      }
      return null;
    };
    if(packageRoot){
      const hit = lookup(this.packageDirectories(packageRoot).get(category));
      if (hit) return hit;
      if((category==='textures'||category==='textures/edges')&&stem!=='default'){
        // First try the named game/shared image. A folder-specific default is used only when
        // the name is absent everywhere, so it cannot hide an ordinary game asset.
        const global=this.dirIndexes.get(category);
        const found=[lower,pngCandidate,bmpCandidate].some(n=>global?.has(n));
        if(!found)return this.findBestRenderFile(category,'default.bmp',preferClassicBmp,packageRoot);
      }
    }
    const dirMap = this.dirIndexes.get(category);
    if (!dirMap) return null;

    if (preferClassicBmp) {
      // Check mods/classic first if available, then exact .bmp on disk, then fallback to .png
      const classicDir = this.dirIndexes.get(`mods/classic/${category}`);
      const stockClassic = classicDir?.get('\0'+(bmpCandidate === lower ? clean : originalStem+'.bmp'))
        ?? classicDir?.get(bmpCandidate) ?? classicDir?.get('\0'+clean) ?? classicDir?.get(lower);
      if(stockClassic)return stockClassic;
    }
    const hit = lookup(dirMap);
    if (hit) return hit;

    // Fallback for classic textures/objects or weapons-gfx
    if (category === 'textures/objects') {
      const classicObj = this.dirIndexes.get('mods/classic/textures/objects');
      if (classicObj?.has(lower)) return classicObj.get(lower)!;
    }
    if (category === 'weapons-gfx') {
      const classicWep = this.dirIndexes.get('mods/classic/weapons-gfx');
      if (classicWep?.has(lower)) return classicWep.get(lower)!;
    }

    if (category === 'textures' || category === 'textures/edges') {
      return preferClassicBmp
        ? dirMap.get('default.bmp') ?? dirMap.get('default.png') ?? null
        : dirMap.get('default.png') ?? dirMap.get('default.bmp') ?? null;
    }

    return null;
  }

  /**
   * The same for a file that is about to be read. The picture folders are read only by a forced scan, so a picture
   * deleted since then is still in the lists: they are read again, but not for every missing file of a map.
   */
  public findExistingRenderFile(
    category: AssetCategory,
    rawFilename: string,
    preferClassicBmp = false,
    packageRoot?: string
  ): DirFileEntry | null {
    const entry = this.findBestRenderFile(category, rawFilename, preferClassicBmp, packageRoot);
    if (!entry || fs.existsSync(entry.fullPath)) return entry;
    if (performance.now() - this.lostFileAt < 5000) return null;
    this.reload();
    this.lostFileAt = performance.now();
    const next = this.findBestRenderFile(category, rawFilename, preferClassicBmp, packageRoot);
    return next && fs.existsSync(next.fullPath) ? next : null;
  }

  public getExactDiskEntry(
    category: 'textures' | 'textures/edges' | 'scenery-gfx',
    diskName: string
  ): DirFileEntry | null {
    const dirMap = this.dirIndexes.get(category);
    if (!dirMap) return null;
    return dirMap.get('\0'+diskName) ?? dirMap.get(diskName.toLowerCase()) ?? null;
  }

  public listCategoryEntries(
    category: 'textures' | 'textures/edges' | 'scenery-gfx',
    packageRoot?: string
  ): DirFileEntry[] {
    const entries = new Map<string, DirFileEntry>();
    const directories = [this.dirIndexes.get(category)];
    if (packageRoot) directories.push(this.packageDirectories(packageRoot).get(category));
    for (const files of directories) {
      if (files) for (const file of files.values()) entries.set(file.diskName, file);
    }
    return [...entries.values()];
  }
}
