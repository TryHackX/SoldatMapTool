import { diskPathKey, portableSegment } from './diskPath';
import fs from 'fs';
import { randomUUID } from 'node:crypto';
import os from 'os';
import path from 'path';
import { setImmediate as nextTurn, setTimeout as wait } from 'node:timers/promises';
import { ZipArchive } from 'archiver';
import {
  MapIndexEntry,
  PackBuildOptions,
  PackMissingWarning,
  PackPreviewFile,
  PackPreviewResponse,
} from '../shared/apiTypes';
import { parsePmsFull, patchPmsPropsAndScenery, soldatCrc32 } from '../shared/pmsParser';
import { propsWithScenery, pruneUnusedScenery } from '../shared/sceneryDependencies';
import { APP_VERSION } from '../shared/version';
import { folderName } from '../shared/folderNames';
import { currentLang, t, tp } from './i18n';
import { WorkshopError } from './safeFileWriter';
import { SoldatMapScanner } from './soldatScanner';
import {missingArtworkText,readMissingArtworkText,type MissingArtwork} from './missingArtwork';

interface InternalPackPlan {
  selectedMaps: MapIndexEntry[];
  allFiles: PackPreviewFile[];
  totalUncompressedBytes: number;
  allMissingWarnings: PackMissingWarning[];
  collisionWarnings: string[];
  skippedVanillaCount: number;
  skippedUnusedSceneryCount: number;
  caseFixedCount: number;
}

/**
 * Name of the generated map list inside a pack. Deliberately NOT "mapslist.txt": extracting the pack into
 * a server root would otherwise silently replace the server's own map rotation.
 */
function packMapsListName(packName: string): string {
  const stem = packName.replace(/[^\w.-]+/g, '_').replace(/^_+|_+$/g, '') || 'pack';
  return `mapslist_${stem}.txt`;
}

/** Name of the CRC32 manifest (map name, OpenSoldat CRC32, size) generated into a pack */
function packCrcManifestName(packName: string): string {
  return packMapsListName(packName).replace(/^mapslist_/, 'maps_crc32_');
}

function sanitizeFileName(name: string): string {
  return portableSegment(name,'Soldat_Map_Pack');
}

function companionName(reference: string, diskName: string, fixCase: boolean) {
  if (!fixCase) return diskName;
  return path.posix.parse(reference).name + path.posix.extname(diskName).toLowerCase();
}

/** Called for every map: planning thousands of them takes seconds, and other requests need their turn. Throws once the signal is aborted. */
function shareTheServer(signal?: AbortSignal) {
  let maps = 0;
  return async () => {
    if (++maps % 250) return;
    await nextTurn();
    signal?.throwIfAborted();
  };
}

const byArchivePath = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

async function collectPackPlan(
  options: PackBuildOptions,
  selectedMaps: MapIndexEntry[],
  scanner: SoldatMapScanner,
  pause: () => Promise<void>,
  preview = false
): Promise<InternalPackPlan> {
  const resolver = scanner.getResolver();
  const filesMap = new Map<string, PackPreviewFile>(); // key = lowerCase(archivePath)
  const allMissingWarnings: PackMissingWarning[] = [];
  const collisionWarnings: string[] = [];

  let skippedVanillaCount = 0;
  let skippedUnusedSceneryCount = 0;
  let caseFixedCount = 0;

  const addPackFile = (
    archivePath: string,
    diskPath: string,
    category: PackPreviewFile['category'],
    sizeBytes: number,
    mapBaseName: string,
    caseRenamedFrom?: string
  ) => {
    const key = archivePath.toLowerCase();
    const existing = filesMap.get(key);
    if (existing) {
      const sameDiskFile =
        existing.diskPath === diskPath ||
        diskPathKey(existing.diskPath) === diskPathKey(diskPath);
      // Linux fix: maps spell the same file differently (e.g. "fx_P_cloud5.png" / "fx_p_cloud5.png"), so the file
      // is packed once per spelling — a case-sensitive server finds each one
      if (options.fixLinuxCase && sameDiskFile && existing.archivePath !== archivePath) {
        const aliasKey = `alias:${archivePath}`;
        const alias = filesMap.get(aliasKey);
        if (alias) {
          alias.usedByMapsCount++;
          if (alias.sampleMaps.length < 6 && !alias.sampleMaps.includes(mapBaseName)) alias.sampleMaps.push(mapBaseName);
          return;
        }
        caseFixedCount++;
        filesMap.set(aliasKey, {
          archivePath,
          diskPath,
          category,
          sizeBytes,
          usedByMapsCount: 1,
          sampleMaps: [mapBaseName],
          caseRenamedFrom,
          caseAliasOf: existing.archivePath,
        });
        return;
      }
      // Same archive path but a different file on disk (two sources, or case-only differences):
      // only one can be packed, so report it instead of silently dropping the other
      if (!sameDiskFile && collisionWarnings.length < 500) {
        collisionWarnings.push(
          t('{file}: packed {packed}, skipped {skipped} ({map})', {
            file: archivePath,
            packed: existing.diskPath,
            skipped: diskPath,
            map: mapBaseName,
          })
        );
      }
      existing.usedByMapsCount++;
      if (existing.sampleMaps.length < 6 && !existing.sampleMaps.includes(mapBaseName)) {
        existing.sampleMaps.push(mapBaseName);
      }
      return;
    }
    if (caseRenamedFrom) {
      caseFixedCount++;
    }
    filesMap.set(key, {
      archivePath,
      diskPath,
      category,
      sizeBytes,
      usedByMapsCount: 1,
      sampleMaps: [mapBaseName],
      caseRenamedFrom,
    });
  };

  for (const map of selectedMaps) {
    await pause();
    const warningStart=allMissingWarnings.length;
    const mapDiskPath = map.fullPath || scanner.getMapFilePath(map.id);
    if (mapDiskPath && fs.existsSync(mapDiskPath)) {
      const removed = preview && options.excludeUnusedScenery ? map.sceneryAssets.filter(s=>!s.usedCount).length : 0;
      addPackFile(`maps/${map.fileName.replace(/\.pms$/i,'.pms')}`, mapDiskPath, 'map', map.fileSize - 55 * removed, map.baseName);
    }

    // 1. Main Texture
    const tex = map.textureInfo;
    if (tex.referencedName) {
      if (tex.status === 'missing' || (!options.excludeVanillaAssets && !tex.diskName)) {
        allMissingWarnings.push({
          mapName: map.baseName,
          category: 'textures',
          referencedName: tex.referencedName,
        });
      } else if (tex.isVanilla && options.excludeVanillaAssets) {
        skippedVanillaCount++;
      } else if (tex.diskName) {
        const fullTexPath =
          tex.diskFullPath ?? resolver.getExactDiskEntry('textures', tex.diskName)?.fullPath ?? null;
        if (fullTexPath) {
          let targetName = tex.diskName;
          let renamedFrom: string | undefined;

          if (options.fixLinuxCase) {
            if (tex.status === 'case-mismatch') {
              targetName = tex.referencedName;
              renamedFrom = tex.diskName;
            } else if (tex.status === 'png-override') {
              const refExt = path.posix.extname(tex.referencedName);
              const refStem = refExt
                ? tex.referencedName.slice(0, -refExt.length)
                : tex.referencedName;
              const desired = `${refStem}.png`;
              if (desired !== tex.diskName) {
                targetName = desired;
                renamedFrom = tex.diskName;
              }
            }
          }

          addPackFile(
            `textures/${targetName}`,
            fullTexPath,
            'texture',
            tex.fileSize,
            map.baseName,
            renamedFrom
          );
        }

        // Optional PNG override companion when .bmp is primary
        if (options.includePngOverrides && tex.pngOverrideDiskName) {
          const pngEntry = resolver.getExactDiskEntry('textures', tex.pngOverrideDiskName);
          const pngFullPath = tex.pngOverrideFullPath ?? pngEntry?.fullPath ?? null;
          if (pngFullPath) {
            addPackFile(
              `textures/${companionName(tex.referencedName, tex.pngOverrideDiskName, options.fixLinuxCase)}`,
              pngFullPath,
              'texture',
              tex.pngOverrideFileSize ?? pngEntry?.size ?? 0,
              map.baseName
            );
          }
        }

      }
      // A package can supply a custom edge for an otherwise stock texture.
      if (options.includeEdgeTextures && tex.edgeDiskName) {
          const isVanillaEdge = tex.edgeIsVanilla ?? (tex.isVanilla && resolver.isVanillaAsset('textures/edges', tex.edgeDiskName));
          if (!isVanillaEdge || !options.excludeVanillaAssets) {
            const edgeEntry = resolver.getExactDiskEntry('textures/edges', tex.edgeDiskName);
            const edgeFullPath = tex.edgeFullPath ?? edgeEntry?.fullPath ?? null;
            if (edgeFullPath) {
              addPackFile(
                `textures/edges/${companionName(tex.referencedName, tex.edgeDiskName, options.fixLinuxCase)}`,
                edgeFullPath,
                'edge',
                tex.edgeFileSize ?? edgeEntry?.size ?? 0,
                map.baseName
              );
            }
          }
      }
    }

    // 2. Scenery files
    const seenMapScenery = new Set<string>();
    for (const sc of map.sceneryAssets) {
      if (!sc.referencedName) continue;
      if (sc.usedCount === 0 && options.excludeUnusedScenery) {
        skippedUnusedSceneryCount++;
        continue;
      }

      const scKey = sc.referencedName;
      if (seenMapScenery.has(scKey)) continue;
      seenMapScenery.add(scKey);

      if (sc.status === 'missing' || (!options.excludeVanillaAssets && !sc.diskName)) {
        allMissingWarnings.push({
          mapName: map.baseName,
          category: 'scenery-gfx',
          referencedName: sc.referencedName,
        });
        continue;
      }

      if (sc.isVanilla && options.excludeVanillaAssets) {
        skippedVanillaCount++;
        continue;
      }

      if (sc.diskName) {
        const fullScPath =
          sc.diskFullPath ??
          resolver.getExactDiskEntry('scenery-gfx', sc.diskName)?.fullPath ??
          null;
        if (fullScPath) {
          let targetName = sc.diskName;
          let renamedFrom: string | undefined;

          if (options.fixLinuxCase) {
            if (sc.status === 'case-mismatch') {
              targetName = sc.referencedName;
              renamedFrom = sc.diskName;
            } else if (sc.status === 'png-override') {
              const refExt = path.posix.extname(sc.referencedName);
              const refStem = refExt
                ? sc.referencedName.slice(0, -refExt.length)
                : sc.referencedName;
              const desired = `${refStem}.png`;
              if (desired !== sc.diskName) {
                targetName = desired;
                renamedFrom = sc.diskName;
              }
            }
          }

          addPackFile(
            `scenery-gfx/${targetName}`,
            fullScPath,
            'scenery',
            sc.fileSize,
            map.baseName,
            renamedFrom
          );
        }

        if (options.includePngOverrides && sc.pngOverrideDiskName) {
          const pngEntry = resolver.getExactDiskEntry('scenery-gfx', sc.pngOverrideDiskName);
          const pngFullPath = sc.pngOverrideFullPath ?? pngEntry?.fullPath ?? null;
          if (pngFullPath) {
            addPackFile(
              `scenery-gfx/${companionName(sc.referencedName, sc.pngOverrideDiskName, options.fixLinuxCase)}`,
              pngFullPath,
              'scenery',
              sc.pngOverrideFileSize ?? pngEntry?.size ?? 0,
              map.baseName
            );
          }
        }
      }
    }
    const packedMap=filesMap.get('maps/'+map.fileName.toLowerCase());
    if (!packedMap || packedMap.diskPath!==mapDiskPath) continue;
    const originalPath=scanner.getMapFilePath?.(map.id) || mapDiskPath;
    const notes:MissingArtwork[]=[];
    if (originalPath && path.basename(path.dirname(originalPath)).toLowerCase()==='maps') {
      const report=path.join(path.dirname(originalPath),'..','missing',path.basename(originalPath).slice(0,-4)+'.txt');
      if (fs.existsSync(report)) {
        const stat=fs.lstatSync(report);
        if (stat.isFile() && stat.size<=1024*1024) notes.push(...readMissingArtworkText(fs.readFileSync(report,'utf8')));
      }
    }
    const missing:MissingArtwork[]=[];
    for (const warning of allMissingWarnings.slice(warningStart)) {
      const category=warning.category==='textures'?'texture':'scenery';
      const saved=notes.filter(n=>n.category===category && n.expected===warning.referencedName);
      if (saved.length) missing.push(...saved);
      else missing.push({category,original:warning.referencedName,expected:warning.referencedName,reason:'missing'});
    }
    if (!tex.edgeDiskName) {
      const missingEdges=notes.filter(n=>n.category==='edge' && n.expected===tex.referencedName);
      if (missingEdges.length) {
        missing.push(...missingEdges);
        allMissingWarnings.push({mapName:map.baseName,category:'textures/edges',referencedName:tex.referencedName});
      }
    }
    if (missing.length) {
      const archivePath='missing/'+path.posix.basename(packedMap.archivePath,'.pms')+'.txt';
      const generatedText=missingArtworkText(missing);
      filesMap.set(archivePath.toLowerCase(),{archivePath,diskPath:'<generated>',category:'generated',generatedText,
        sizeBytes:Buffer.byteLength(generatedText),usedByMapsCount:1,sampleMaps:[map.baseName]});
    }
  }

  // The map list and the README describe the map files that really go into the pack
  const packedMaps = packedMapEntries(filesMap.values(), selectedMaps);

  if (options.generateMapsListTxt && packedMaps.length > 0) {
    const content = generateMapsListContent(packedMaps);
    const listName = packMapsListName(options.packName || 'Soldat_Map_Pack');
    filesMap.set(listName.toLowerCase(), {
      archivePath: listName,
      diskPath: '<generated>',
      category: 'generated',
      sizeBytes: Buffer.byteLength(content, 'utf-8'),
      usedByMapsCount: packedMaps.length,
      sampleMaps: packedMaps.slice(0, 6).map((m) => m.baseName),
    });
  }

  if (options.generateCrcManifest && selectedMaps.length > 0) {
    const listName = packCrcManifestName(options.packName || 'Soldat_Map_Pack');
    const estimate = generateCrcManifestContent(
      options.packName || 'Soldat_Map_Pack',
      crcManifestEntries(Array.from(filesMap.values()), selectedMaps)
    );
    filesMap.set(listName.toLowerCase(), {
      archivePath: listName,
      diskPath: '<generated>',
      category: 'generated',
      sizeBytes: Buffer.byteLength(estimate, 'utf-8'),
      usedByMapsCount: selectedMaps.length,
      sampleMaps: selectedMaps.slice(0, 6).map((m) => m.baseName),
    });
  }

  if (options.generateReadmeManifest && packedMaps.length > 0) {
    const content = generateManifestContent(
      options.packName || 'Soldat_Map_Pack',
      packedMaps,
      allMissingWarnings,
      options.generateMapsListTxt
    );
    filesMap.set('readme_pack.txt', {
      archivePath: 'README_PACK.txt',
      diskPath: '<generated>',
      category: 'generated',
      sizeBytes: Buffer.byteLength(content, 'utf-8'),
      usedByMapsCount: packedMaps.length,
      sampleMaps: packedMaps.slice(0, 6).map((m) => m.baseName),
    });
  }

  const allFiles = Array.from(filesMap.values()).sort((a, b) => byArchivePath.compare(a.archivePath, b.archivePath));

  const totalUncompressedBytes = allFiles.reduce((acc, f) => acc + f.sizeBytes, 0);

  return {
    selectedMaps,
    allFiles,
    totalUncompressedBytes,
    allMissingWarnings,
    collisionWarnings,
    skippedVanillaCount,
    skippedUnusedSceneryCount,
    caseFixedCount,
  };
}

function groupMapsForSplit(
  selectedMaps: MapIndexEntry[],
  splitBy: 'none' | 'prefix' | 'mode',
  basePackName: string
): Array<{ groupKey: string; packFileName: string; maps: MapIndexEntry[] }> {
  if (!splitBy || splitBy === 'none') {
    return [{ groupKey: 'all', packFileName: basePackName, maps: selectedMaps }];
  }

  const groups = new Map<string, { label: string; maps: MapIndexEntry[] }>();
  for (const m of selectedMaps) {
    const key = splitBy === 'mode' ? m.modeGroupId : m.prefix;
    const rawLabel =
      splitBy === 'mode'
        ? m.modeGroupName.replace(/\([^)]*\)/g, '').trim()
        : m.prefix === '__none__'
        ? 'DM_NoPrefix'
        : m.prefix.replace(/_+$/, '');

    let bucket = groups.get(key);
    if (!bucket) {
      bucket = { label: sanitizeFileName(rawLabel).replace(/\s+/g, '_'), maps: [] };
      groups.set(key, bucket);
    }
    bucket.maps.push(m);
  }

  // Labels can collide after sanitizing ("Capture the Flag (CTF)" / "Capture the Flag (Liga)"): keep names unique
  const usedNames = new Set<string>();
  return Array.from(groups.entries())
    .map(([groupKey, b]) => {
      let packFileName = `${basePackName}_${b.label}`;
      for (let n = 2; usedNames.has(packFileName.toLowerCase()); n++) {
        packFileName = `${basePackName}_${b.label}_${n}`;
      }
      usedNames.add(packFileName.toLowerCase());
      return { groupKey, packFileName, maps: b.maps };
    })
    .sort((a, b) => b.maps.length - a.maps.length);
}

/** One file the build writes: the pack itself, or one of the split ZIPs or .smap files */
interface PackOutput {
  fileName: string;
  /** Name inside the generated map list and README */
  packName: string;
  maps: MapIndexEntry[];
  options: PackBuildOptions;
  groupKey?: string;
  /** Said once in the build warnings, e.g. a .smap renamed because two maps share a name */
  note?: string;
}

/** The selected format and splitting turned into outputs; the preview and the build both plan from this list */
function packOutputs(options: PackBuildOptions, selectedMaps: MapIndexEntry[], safeName: string): PackOutput[] {
  const splitBy = options.splitBy || 'none';
  if (options.outputFormat === 'zip' && splitBy !== 'none') {
    return groupMapsForSplit(selectedMaps, splitBy, safeName).map((g) => ({
      fileName: `${g.packFileName}.zip`, packName: g.packFileName, maps: g.maps,
      options: { ...options, packName: g.packFileName }, groupKey: g.groupKey,
    }));
  }
  if (options.outputFormat === 'smap') {
    // A .smap holds one map and its files, never the pack's map list, README or CRC manifest
    const usedNames = new Set<string>();
    return selectedMaps.map((map) => {
      const wanted = sanitizeFileName(map.baseName);
      let smapBase = wanted;
      // Two maps with the same name from different sources must not overwrite each other's .smap
      for (let n = 2; usedNames.has(smapBase.toLowerCase()); n++) smapBase = `${wanted}_${n}`;
      usedNames.add(smapBase.toLowerCase());
      return {
        fileName: `${smapBase}.smap`, packName: selectedMaps.length === 1 ? safeName : map.baseName, maps: [map],
        options: { ...options, mapIds: [map.id], generateMapsListTxt: false, generateReadmeManifest: false, generateCrcManifest: false },
        note: smapBase !== wanted ? t('{map}: saved as {file} (duplicate map name)', { map: map.baseName, file: `${smapBase}.smap` }) : undefined,
      };
    });
  }
  return [{ fileName: options.outputFormat === 'folder' ? safeName : `${safeName}.zip`, packName: safeName, maps: selectedMaps, options }];
}

/** True when the build writes several files: the preview then lists each file's contents under its name */
const separateOutputs = (options: PackBuildOptions, mapCount: number) =>
  (options.outputFormat === 'zip' && (options.splitBy || 'none') !== 'none') || (options.outputFormat === 'smap' && mapCount > 1);

const MAX_PREVIEW_FILES = 2500;
const MAX_PREVIEW_WARNINGS = 500;

export async function buildPackPreview(
  options: PackBuildOptions,
  scanner: SoldatMapScanner,
  signal?: AbortSignal
): Promise<PackPreviewResponse> {
  const selectedMaps: MapIndexEntry[] = [];
  for (const id of new Set(options.mapIds)) {
    const entry = scanner.getMapEntry(id);
    if (entry) selectedMaps.push(entry);
  }

  const safeBaseName = sanitizeFileName((options.packName || '').trim().replace(/\.zip$/i,''));
  const outputs = packOutputs(options, selectedMaps, safeBaseName);
  const separate = separateOutputs(options, selectedMaps.length);
  // Each output is planned on its own, as the build does: two split ZIPs sharing a graphic both carry it
  const files: PackPreviewFile[] = [];
  const missingWarnings: PackMissingWarning[] = [];
  const collisionWarnings: string[] = [];
  let totalFilesCount = 0, totalUncompressedBytes = 0, totalMissing = 0;
  let skippedVanillaCount = 0, skippedUnusedSceneryCount = 0, caseFixedCount = 0;
  const pause = shareTheServer(signal);
  for (const output of outputs) {
    const plan = await collectPackPlan(output.options, output.maps, scanner, pause, true);
    totalFilesCount += plan.allFiles.length;
    totalUncompressedBytes += plan.totalUncompressedBytes;
    skippedVanillaCount += plan.skippedVanillaCount;
    skippedUnusedSceneryCount += plan.skippedUnusedSceneryCount;
    caseFixedCount += plan.caseFixedCount;
    for (const f of plan.allFiles) {
      if (files.length >= MAX_PREVIEW_FILES) break;
      files.push(separate ? { ...f, archivePath: `${output.fileName}/${f.archivePath}` } : f);
    }
    for (const w of plan.allMissingWarnings) if (missingWarnings.length < MAX_PREVIEW_WARNINGS) missingWarnings.push(w);
    for (const w of plan.collisionWarnings) if (collisionWarnings.length < MAX_PREVIEW_WARNINGS) collisionWarnings.push(w);
    totalMissing += plan.allMissingWarnings.length;
  }

  return {
    mapCount: selectedMaps.length,
    totalFilesCount,
    files,
    filesTruncated: totalFilesCount > files.length,
    splitGroupsPreview: options.outputFormat === 'zip' && (options.splitBy || 'none') !== 'none'
      ? outputs.map((o) => ({ groupKey: o.groupKey ?? o.fileName, packFileName: o.fileName, mapCount: o.maps.length }))
      : undefined,
    totalUncompressedBytes,
    missingWarningsCount: totalMissing,
    missingWarnings,
    collisionWarnings,
    skippedVanillaCount,
    skippedUnusedSceneryCount,
    caseFixedCount,
  };
}

interface CrcManifestEntry {
  name: string;
  archivePath: string;
  crc32: number;
  size: number;
}

/**
 * One line per map file that is really in the pack (with name collisions only one file is packed).
 * A build has compared every map with its entry before this, so nothing is read again.
 */
export function crcManifestEntries(
  files: PackPreviewFile[],
  maps: MapIndexEntry[]
): CrcManifestEntry[] {
  const byPath = new Map(maps.map((m) => [diskPathKey(m.fullPath), m]));
  const entries: CrcManifestEntry[] = [];
  for (const f of files) {
    if (f.category !== 'map') continue;
    const map = byPath.get(diskPathKey(f.diskPath));
    entries.push({
      name: map?.baseName ?? path.basename(f.archivePath, path.extname(f.archivePath)),
      archivePath: f.archivePath,
      crc32: map?.crc32 ?? 0,
      size: f.sizeBytes,
    });
  }
  return entries;
}

/**
 * Map list with the OpenSoldat CRC32 of every packed .pms (the checksum client and server compare to decide
 * whether a map has to be downloaded), so a server admin can verify the pack contents.
 */
export function generateCrcManifestContent(packName: string, entries: CrcManifestEntry[]): string {
  const lines = [
    `# ${t('Soldat Map Studio v{version} — map checksums for pack "{pack}"', { version: APP_VERSION, pack: packName })}`,
    `# ${t('Generated: {date} UTC', { date: new Date().toISOString().replace('T', ' ').slice(0, 19) })}`,
    `# ${t('CRC32 in OpenSoldat format (the same checksum the game uses to compare map versions)')}`,
    `# ${t('map;crc32;size_bytes;file')}`,
  ];
  for (const e of entries) {
    const crc = (e.crc32 >>> 0).toString(16).toUpperCase().padStart(8, '0');
    lines.push(`${e.name};${crc};${e.size};${e.archivePath}`);
  }
  lines.push('');
  return lines.join('\r\n');
}

/** Content of a generated pack file, chosen by its archive name */
function generatedFileContent(
  archivePath: string,
  packName: string,
  maps: MapIndexEntry[],
  warnings: PackMissingWarning[],
  files: PackPreviewFile[]
): string {
  const lower = archivePath.toLowerCase();
  if (lower.startsWith('mapslist')) return generateMapsListContent(packedMapEntries(files, maps));
  if (lower.startsWith('maps_crc32')) return generateCrcManifestContent(packName, crcManifestEntries(files, maps));
  const hasMapsList = files.some((f) => f.category === 'generated' && f.archivePath.toLowerCase().startsWith('mapslist'));
  return generateManifestContent(packName, packedMapEntries(files, maps), warnings, hasMapsList);
}

/** Selected maps whose file goes into the pack, in pack order: two selected maps with the same file name count once */
function packedMapEntries(files: Iterable<PackPreviewFile>, maps: MapIndexEntry[]): MapIndexEntry[] {
  const byPath = new Map(maps.map((m) => [diskPathKey(m.fullPath), m]));
  const packed: MapIndexEntry[] = [];
  for (const f of files) {
    if (f.category !== 'map') continue;
    const map = byPath.get(diskPathKey(f.diskPath));
    if (map) packed.push(map);
  }
  return packed;
}

function generateMapsListContent(maps: MapIndexEntry[]): string {
  return maps.map((m) => m.baseName).join('\r\n') + '\r\n';
}

function generateManifestContent(
  packName: string,
  maps: MapIndexEntry[],
  warnings: PackMissingWarning[],
  hasMapsList: boolean
): string {
  const lines: string[] = [];
  lines.push('================================================================');
  lines.push(` SOLDAT MAP PACK: ${packName}`);
  lines.push(` ${t('Generated by: Soldat Map Studio v{version}', { version: APP_VERSION })}`);
  lines.push(` ${t('Date: {date}', { date: new Date().toISOString().replace('T', ' ').slice(0, 19) })}`);
  lines.push(` ${t('Number of maps: {count}', { count: maps.length })}`);
  lines.push('================================================================');
  lines.push('');
  lines.push(t('MAP LIST:'));
  for (const m of maps) {
    const dims = `${Math.round(m.polyBounds.width)}x${Math.round(m.polyBounds.height)}`;
    lines.push(
      ` - ${t('{name} | Mode: {mode} | Poly: {poly} | Scen: {scen} | Size: {size}', {
        name: m.baseName.padEnd(28),
        mode: m.modeGroupName.slice(0, 18).padEnd(18),
        poly: String(m.polygonCount).padStart(4),
        scen: String(m.activePropCount).padStart(3),
        size: dims,
      })}`
    );
  }

  if (warnings.length > 0) {
    lines.push('');
    lines.push(t('MISSING FILE WARNINGS ({count}):', { count: warnings.length }));
    for (const w of warnings) {
      lines.push(` [!] ${t('{map}: missing {file}', { map: w.mapName, file: `${w.category}/${w.referencedName}` })}`);
    }
  }
  lines.push('');
  lines.push(t('INSTALLATION:'));
  lines.push(
    ` ${t('Extract the archive contents directly into the main folder of the Soldat / OpenSoldat game or server.')}`
  );
  if (hasMapsList) {
    lines.push(
      ` ${t("The pack's map list is in {file} — copy its contents into the server's mapslist.txt", {
        file: packMapsListName(packName),
      })}`
    );
    lines.push(` ${t("if you want to add these maps to the rotation (the server's mapslist.txt is not overwritten).")}`);
  }
  lines.push('');
  return lines.join('\r\n');
}

interface BuiltPackResult {
  outputPath: string;
  fileName: string;
  sizeBytes: number;
  fileCount: number;
  format: 'zip' | 'smap' | 'folder';
  splitArchiveCount?: number;
  warnings: string[]; // files that could not be packed (disappeared / locked) and name collisions
}

export async function executePackBuild(
  options: PackBuildOptions,
  scanner: SoldatMapScanner,
  defaultOutputRoot: string
): Promise<BuiltPackResult> {
  const outRoot = options.customOutputFolder?.trim()
    ? path.resolve(options.customOutputFolder.trim())
    : defaultOutputRoot;

  const requested = [...new Set(options.mapIds)];
  const indexed = requested
    .map((id) => scanner.getMapEntry(id))
    .filter((m): m is MapIndexEntry => Boolean(m));
  const selectionWarnings: string[] = [];
  if (indexed.length < requested.length) {
    const gone = requested.filter((id) => !scanner.getMapEntry(id));
    selectionWarnings.push(tp(gone.length,
      '{n} selected map is no longer in the library and was left out: {maps}',
      '{n} selected maps are no longer in the library and were left out: {maps}',
      { maps: gone.slice(0, 20).join(', ') + (gone.length > 20 ? ', …' : '') }));
  }

  if (indexed.length === 0) {
    throw new Error(t('No maps selected for packing.'));
  }

  // The artwork comes from the last scan, so every map must still be the file that scan read: a map edited
  // since then could need other graphics. One map buffer at a time; a map whose unused sceneries are dropped
  // is staged, and the archiver lazily opens each staged file, so the same snapshot supplies the CRC manifest
  // and every output format.
  const prune = Boolean(options.excludeUnusedScenery) && indexed.some(m=>m.sceneryAssets.some(s=>!s.usedCount));
  const temp=prune?await fs.promises.mkdtemp(path.join(os.tmpdir(),'soldat-pack-scenery-')):null;
  try {
    const prepared:MapIndexEntry[]=[];
    const vanished:string[]=[];
    for(const m of indexed){
      const source=m.fullPath||scanner.getMapFilePath(m.id);
      let bytes:Buffer;
      try{
        if(!source)throw Object.assign(Error('missing'),{code:'ENOENT'});
        bytes=await fs.promises.readFile(source);
      }catch(err){
        if((err as NodeJS.ErrnoException).code!=='ENOENT')throw err;
        vanished.push(m.fileName);
        continue;
      }
      if(bytes.length!==m.fileSize||soldatCrc32(bytes)!==(m.crc32>>>0)){
        throw Error(t('{file} changed while the pack was being built. Build the pack again.',{file:m.fileName}));
      }
      if(!temp||!m.sceneryAssets.some(s=>!s.usedCount)){prepared.push(m);continue;}
      const parsed=parsePmsFull(bytes);
      const {props,lostCount}=propsWithScenery(parsed);
      const trimmed=pruneUnusedScenery({props,scenery:parsed.scenery});
      if(lostCount)selectionWarnings.push(tp(lostCount,
        '{map}: {n} object without a picture was left out, the game never drew it',
        '{map}: {n} objects without a picture were left out, the game never drew them',{map:m.baseName}));
      if(!trimmed.removedCount&&!lostCount){prepared.push(m);continue;}
      const patched=patchPmsPropsAndScenery(bytes,trimmed.props,trimmed.scenery);
      const fullPath=path.join(temp,prepared.length+'.pms');
      await fs.promises.writeFile(fullPath,patched,{flag:'wx'});
      const sourceStat=await fs.promises.stat(source!);
      await fs.promises.utimes(fullPath,sourceStat.atime,sourceStat.mtime);
      prepared.push({...m,fullPath,fileSize:patched.byteLength,crc32:soldatCrc32(patched)});
    }
    if(vanished.length){
      selectionWarnings.push(tp(vanished.length,
        '{n} selected map is no longer on disk and was left out: {maps}',
        '{n} selected maps are no longer on disk and were left out: {maps}',
        {maps:vanished.slice(0,20).join(', ')+(vanished.length>20?', …':'')}));
    }
    if(prepared.length===0)throw new Error(selectionWarnings.join(' '));
    const result=await packPreparedMaps(options,scanner,outRoot,prepared);
    return {...result,warnings:[...selectionWarnings,...result.warnings].slice(0,500)};
  }finally{
    if(temp)await fs.promises.rm(temp,{recursive:true,force:true});
  }
}

/** Packs maps as their entries describe them; the files the entries name must not change until it is done */
export async function packPreparedMaps(
  options: PackBuildOptions, scanner: SoldatMapScanner, outRoot: string, maps: MapIndexEntry[], signal?: AbortSignal
): Promise<BuiltPackResult> {
  fs.mkdirSync(outRoot, { recursive: true });
  await removeOldUnfinished(outRoot);
  return executeSelectedPack(options, scanner, sanitizeFileName((options.packName || '').trim().replace(/\.zip$/i,'')), outRoot, maps, signal);
}

/** The game looks for a map with the name of its .smap, so that file cannot get a number: the owner has to agree to replace it */
export class PackExistsError extends WorkshopError {
  constructor(public readonly file: string) {
    super(t('File {file} already exists in the target folder. Confirm the overwrite to continue.', { file: path.basename(file) }), 409);
  }
}

/** Another program has the pack open, so it cannot get its name. Trying again helps as soon as that program lets go. */
class PackInUseError extends WorkshopError {
  constructor(file: string) {
    super(t('Another program has {file} open, or the file is write-protected. Close it there and try again.', { file }), 423);
  }
}

const UNFINISHED = /\.part-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}$/;

/** A build ended by a crash or a locked file leaves its unfinished pack behind */
async function removeOldUnfinished(folder: string): Promise<void> {
  for (const name of await fs.promises.readdir(folder)) {
    if (!UNFINISHED.test(name)) continue;
    const file = path.join(folder, name);
    try {
      if (Date.now() - (await fs.promises.lstat(file)).mtimeMs < 24 * 3600 * 1000) continue;
      await fs.promises.rm(file, { recursive: true, force: true });
    } catch {
      // Still in use: the next build tries again
    }
  }
}

/** The first of Name, Name_2, Name_3, ... that is free: a new pack never replaces or joins an earlier one */
function freePath(folder: string, name: string, extension = ''): string {
  for (let i = 1; ; i++) {
    const file = path.join(folder, (i === 1 ? name : `${name}_${i}`) + extension);
    if (!fs.existsSync(file)) return file;
  }
}

/**
 * Builds a pack under a name that shows it is unfinished and gives it the name `target` answers once it is complete.
 * A failed build removes what it wrote.
 */
async function publishPack<T>(outRoot: string, target: () => string, build: (unfinished: string) => Promise<T>) {
  const unfinished = path.join(outRoot, `${path.basename(target())}.part-${randomUUID().slice(0, 18)}`);
  try {
    const built = await build(unfinished);
    for (let attempt = 0; ; attempt++) {
      const outputPath = target();
      try {
        fs.renameSync(unfinished, outputPath);
        return { outputPath, built };
      } catch (err) {
        // Windows scanners can briefly hold newly written files
        if (!['EBUSY', 'EPERM', 'EACCES'].includes((err as NodeJS.ErrnoException).code ?? '')) throw err;
        if (attempt >= 6) throw new PackInUseError(path.basename(outputPath));
        await wait(100 * 2 ** attempt);
      }
    }
  } catch (err) {
    await fs.promises.rm(unfinished, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => undefined);
    throw err;
  }
}

async function executeSelectedPack(
  options:PackBuildOptions,scanner:SoldatMapScanner,safeName:string,outRoot:string,selectedMaps:MapIndexEntry[],signal?:AbortSignal
):Promise<BuiltPackResult>{
  const splitBy = options.splitBy || 'none';
  const outputs = packOutputs(options, selectedMaps, safeName);
  const pause = shareTheServer(signal);

  // One .zip for every prefix or mode
  if (options.outputFormat === 'zip' && splitBy !== 'none') {
    const groups = outputs;
    const bundleDirName = `${safeName}_${folderName(splitBy === 'mode' ? 'packsByMode' : 'packsByPrefix', currentLang())}`;

    let totalBytes = 0;
    const warnings: string[] = [];
    const { outputPath: bundleDir } = await publishPack(outRoot, () => freePath(outRoot, bundleDirName), async (folder) => {
      fs.mkdirSync(folder);
      for (const grp of groups) {
        const grpPlan = await collectPackPlan(grp.options, grp.maps, scanner, pause);
        const zipped = await createZipArchive(
          path.join(folder, grp.fileName),
          grpPlan.allFiles,
          grp.maps,
          grp.packName,
          grpPlan.allMissingWarnings
        );
        totalBytes += zipped.bytes;
        warnings.push(...grpPlan.collisionWarnings, ...zipped.warnings);
      }
    });

    return {
      outputPath: bundleDir,
      fileName: tp(groups.length, '{name} ({n} .zip pack)', '{name} ({n} .zip packs)', { name: path.basename(bundleDir) }),
      sizeBytes: totalBytes,
      fileCount: groups.length,
      format: 'folder',
      splitArchiveCount: groups.length,
      warnings: warnings.slice(0, 500),
    };
  }

  if (options.outputFormat === 'folder') {
    const plan = await collectPackPlan(options, selectedMaps, scanner, pause);
    const warnings: string[] = [...plan.collisionWarnings];
    let copied = 0;

    // A Windows / macOS folder holds one spelling of a name, so the extra Linux spellings would only overwrite
    // the same file (and race between parallel copies)
    const caseInsensitiveTarget = process.platform === 'win32' || process.platform === 'darwin';
    const aliases = plan.allFiles.filter((f) => f.caseAliasOf);
    if (caseInsensitiveTarget && aliases.length > 0) {
      warnings.push(
        t(
          'Maps spell {files} in a different letter case (e.g. {example}) — this folder holds one name per file; ' +
            'for a Linux server, send the ZIP pack, which contains every spelling.',
          { files: tp(aliases.length, '{n} file', '{n} files'), example: aliases[0].archivePath }
        )
      );
    }

    // Async copies, 8 at a time, so a 20k-file folder export never freezes the server
    const queue = plan.allFiles.filter((f) => !(caseInsensitiveTarget && f.caseAliasOf));
    let next = 0;
    let writtenBytes = 0;
    const worker = async (folder: string) => {
      while (next < queue.length) {
        const file = queue[next++];
        const destPath = path.join(folder, ...file.archivePath.split('/'));
        await fs.promises.mkdir(path.dirname(destPath), { recursive: true });
        if (file.category === 'generated') {
          const content = file.generatedText ?? generatedFileContent(
            file.archivePath,
            safeName,
            selectedMaps,
            plan.allMissingWarnings,
            plan.allFiles
          );
          await fs.promises.writeFile(destPath, content, 'utf-8');
          writtenBytes += Buffer.byteLength(content);
          copied++;
        } else {
          try {
            await fs.promises.copyFile(file.diskPath, destPath);
            if (file.category==='map') {
              const sourceStat=await fs.promises.stat(file.diskPath);
              await fs.promises.utimes(destPath,sourceStat.atime,sourceStat.mtime);
            }
            const stat = await fs.promises.stat(destPath);
            writtenBytes += stat.size;
            copied++;
          } catch (err) {
            // On a full disk every later copy fails too, and the pack would lack most of its files
            if (['ENOSPC', 'EDQUOT'].includes((err as NodeJS.ErrnoException).code ?? '')) throw err;
            warnings.push(
              t('{file}: not copied ({error})', {
                file: file.archivePath,
                error: err instanceof Error ? err.message : String(err),
              })
            );
          }
        }
      }
    };
    const { outputPath: targetFolder } = await publishPack(outRoot, () => freePath(outRoot, safeName), async (folder) => {
      fs.mkdirSync(folder);
      const outcomes = await Promise.allSettled(Array.from({ length: 8 }, () => worker(folder)));
      const failed = outcomes.find(r => r.status === 'rejected');
      if (failed?.status === 'rejected') throw failed.reason;
    });

    return {
      outputPath: targetFolder,
      fileName: path.basename(targetFolder),
      sizeBytes: writtenBytes,
      fileCount: copied,
      format: 'folder',
      warnings: warnings.slice(0, 500),
    };
  }

  if (options.outputFormat === 'smap') {
    if (outputs.length === 1) {
      const [single] = outputs;
      const singlePlan = await collectPackPlan(single.options, single.maps, scanner, pause);
      const smapName = single.fileName;
      const target = path.join(outRoot, smapName);
      const { outputPath: smapPath, built: zipped } = await publishPack(outRoot, () => {
        if (fs.existsSync(target) && diskPathKey(options.replaceFile ?? '') !== diskPathKey(target)) throw new PackExistsError(target);
        return target;
      }, (file) => createZipArchive(file, singlePlan.allFiles, single.maps, single.packName, []));
      return {
        outputPath: smapPath,
        fileName: smapName,
        sizeBytes: zipped.bytes,
        fileCount: zipped.fileCount,
        format: 'smap',
        warnings: [...singlePlan.collisionWarnings, ...zipped.warnings],
      };
    } else {
      let totalSize = 0;
      const warnings: string[] = [];
      const { outputPath: smapFolder } = await publishPack(outRoot, () => freePath(outRoot, `${safeName}_smap`), async (folder) => {
        fs.mkdirSync(folder);
        for (const output of outputs) {
          const singlePlan = await collectPackPlan(output.options, output.maps, scanner, pause);
          if (output.note) warnings.push(output.note);
          const zipped = await createZipArchive(
            path.join(folder, output.fileName),
            singlePlan.allFiles,
            output.maps,
            output.packName,
            []
          );
          totalSize += zipped.bytes;
          warnings.push(...singlePlan.collisionWarnings, ...zipped.warnings);
        }
      });
      return {
        outputPath: smapFolder,
        fileName: tp(selectedMaps.length, '{name} ({n} .smap file)', '{name} ({n} .smap files)', {
          name: path.basename(smapFolder),
        }),
        sizeBytes: totalSize,
        fileCount: selectedMaps.length,
        format: 'smap',
        warnings: warnings.slice(0, 500),
      };
    }
  }

  // Standard single .zip Soldat Map Pack
  const plan = await collectPackPlan(options, selectedMaps, scanner, pause);
  const { outputPath: zipPath, built: zipped } = await publishPack(outRoot, () => freePath(outRoot, safeName, '.zip'),
    (file) => createZipArchive(file, plan.allFiles, selectedMaps, safeName, plan.allMissingWarnings, signal));

  return {
    outputPath: zipPath,
    fileName: path.basename(zipPath),
    sizeBytes: zipped.bytes,
    fileCount: zipped.fileCount,
    format: 'zip',
    warnings: [...plan.collisionWarnings, ...zipped.warnings].slice(0, 500),
  };
}

/** Files that vanish or are locked mid-build are reported instead of silently missing. After a failure the file is closed, not removed. */
function createZipArchive(
  zipPath: string,
  files: PackPreviewFile[],
  selectedMaps: MapIndexEntry[],
  packName: string,
  warnings: PackMissingWarning[],
  signal?: AbortSignal
): Promise<{ bytes: number; fileCount: number; warnings: string[] }> {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const output = fs.createWriteStream(zipPath, { flags: 'wx' });
    const archive = new ZipArchive({ zlib: { level: 6 } });
    const buildWarnings: string[] = [];
    let fileCount = 0;
    let failed = false;

    const fail = (err: unknown) => {
      if (failed) return;
      failed = true;
      archive.abort();
      output.destroy();
      const refuse = () => reject(err instanceof Error ? err : new Error(String(err)));
      // A Windows output handle must close before its partial file can be removed.
      if (output.closed) refuse();
      else output.once('close', refuse);
    };

    const stop = () => fail(signal!.reason);
    signal?.addEventListener('abort', stop, { once: true });
    output.on('close', () => {
      signal?.removeEventListener('abort', stop);
      if (!failed) resolve({ bytes: archive.pointer(), fileCount, warnings: buildWarnings });
    });
    output.on('error', fail);
    archive.on('error', fail);
    archive.on('entry', () => { fileCount++; });
    archive.on('warning', (err: Error & { code?: string }) => {
      buildWarnings.push(t('File skipped in the pack: {error}', { error: err.message }));
    });

    archive.pipe(output);

    for (const f of files) {
      if (f.category === 'generated') {
        archive.append(f.generatedText ?? generatedFileContent(f.archivePath, packName, selectedMaps, warnings, files), {
          name: f.archivePath,
        });
      } else if (fs.existsSync(f.diskPath)) {
        archive.file(f.diskPath, { name: f.archivePath });
      } else {
        buildWarnings.push(t('{file}: the file disappeared from disk before packing', { file: f.archivePath }));
      }
    }

    archive.finalize().catch(fail);
  });
}
