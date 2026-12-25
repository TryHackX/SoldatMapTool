import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { MapIndexEntry } from '../shared/apiTypes';
import type { MissingSceneryReport, MissingSceneryRequest, MissingSceneryRow } from '../shared/missingScenery';
import { withMissingGrid } from '../shared/mapFaults';
import { checkSoldatMapLimits, makeDerivedMapName, parsePmsFull, parsePmsSummary, patchPmsPropsAndScenery } from '../shared/pmsParser';
import { removeSceneryStyles } from '../shared/sceneryDependencies';
import { SoldatAssetResolver } from './assetResolver';
import { portableSegment } from './diskPath';
import { t } from './i18n';
import { writeFileAtomic } from './safeFileWriter';
import type { SoldatMapScanner } from './soldatScanner';

// Resolve collisions across the whole library, so exporting a subset keeps the reviewed names.
function outputNames(scanner: SoldatMapScanner, maxLength: number) {
  const entries = scanner.getAllEntries();
  const used = new Set(entries.map(entry => entry.baseName.toLowerCase()));
  const names = new Map<string, string>();
  for (const entry of entries) {
    const stem = portableSegment(entry.baseName, 'map');
    let name = makeDerivedMapName(stem, '_m', maxLength);
    for (let n = 0; used.has(name.toLowerCase()); n++) {
      const digest = createHash('sha256').update(entry.id + '/' + n).digest('hex').slice(0, 8);
      name = stem.slice(0, maxLength - 11) + '_' + digest + '_m';
    }
    used.add(name.toLowerCase());
    names.set(entry.id, name + '.pms');
  }
  return names;
}

function inspect(entry: MapIndexEntry, resolver: SoldatAssetResolver, filename: string) {
  const bytes = fs.readFileSync(entry.fullPath);
  const map = parsePmsSummary(bytes, { inspectSectorReferences: true });
  if (map.version !== 11) throw Error(t('This repair works only for PMS version 11, and this map has version {version}.', { version: map.version }));
  if (map.parseWarnings.length || map.invalidActivePropStyles || map.invalidSectorReferences) {
    throw Error(t('Look at incomplete parts, scenery numbers and collision sectors before saving.'));
  }
  const root = resolver.packageRootForMap(entry.fullPath, entry.sourceId);
  const texture = resolver.resolveMapAsset('textures', map.texture, map.polygonCount, root);
  const missingTexture = texture.status === 'missing' ? texture.referencedName : null;
  const removed = new Set<number>();
  const files = new Map<string, MissingSceneryRow['missing'][number]>();
  for (const def of map.scenery) {
    // Same dependency rules as the scanner and pack builder, including vanilla assets and PNG overrides.
    const asset = resolver.resolveMapAsset('scenery-gfx', def.filename, def.usedCount, root);
    if (asset.status !== 'missing') continue;
    removed.add(def.index);
    const key = asset.referencedName.toLowerCase();
    const file = files.get(key) ?? { name: asset.referencedName, definitions: 0, activeProps: 0 };
    file.definitions++;
    file.activeProps += def.usedCount;
    files.set(key, file);
  }
  if (!removed.size && !missingTexture) return null;

  let output: Uint8Array | undefined;
  let removedProps = 0, madeSolid = false;
  if (removed.size) {
    const { props, scenery } = removeSceneryStyles(parsePmsFull(bytes), removed);
    removedProps = map.propCount - props.length;
    output = patchPmsPropsAndScenery(bytes, props, scenery);
    const withGrid = withMissingGrid(output);
    if (withGrid) [output, madeSolid] = [withGrid, true];
    const verify = parsePmsSummary(output, { inspectSectorReferences: true });
    if (verify.invalidActivePropStyles || verify.invalidSectorReferences || verify.parseWarnings.length ||
        verify.propCount !== props.length || verify.scenery.length !== scenery.length ||
        verify.scenery.some((def, i) => def.filename !== scenery[i].filename || def.usedCount !== scenery[i].usedCount) ||
        checkSoldatMapLimits({ ...verify, sceneryCount: verify.scenery.length }).length) {
      throw Error(t('The copy would be damaged or over a limit of the game.'));
    }
  }
  const missing = [...files.values()];
  const activeProps = missing.reduce((sum, file) => sum + file.activeProps, 0);
  const review = createHash('sha256').update(bytes)
    .update(JSON.stringify([entry.id, entry.fullPath, filename, missing, missingTexture])).digest('hex');
  const row: MissingSceneryRow = {
    id: entry.id, source: entry.sourceLabel, name: entry.fileName, filename: output ? filename : null,
    missing, activeProps, removedProps, remainingActiveProps: map.activePropCount - activeProps, missingTexture, madeSolid, review,
  };
  return { row, output };
}

/** Both steps re-read the PMS and current asset names. The client never supplies paths or style indices.
 * The scan has no export root and therefore cannot write even with a malformed confirmation.
 */
export async function reviewMissingScenery(
  scanner: SoldatMapScanner, request: MissingSceneryRequest, exportRoot?: string, cancelled?: () => boolean
): Promise<MissingSceneryReport> {
  if (!Array.isArray(request?.maps) || !request.maps.length || ![16, 20, 24, 32].includes(request.maxLength) ||
      request.maps.some(item => typeof item?.id !== 'string' || !item.id) ||
      new Set(request.maps.map(item => item.id)).size !== request.maps.length) {
    throw Error(t('Choose a map list and a valid filename length.'));
  }
  if (exportRoot && (request.confirm !== true || request.maps.some(item => typeof item.review !== 'string' || !/^[a-f0-9]{64}$/.test(item.review)))) {
    throw Error(t('Look at the missing scenery and confirm it before saving the copies.'));
  }
  const resolver = new SoldatAssetResolver(scanner.getSoldatPath(), scanner.getExtraSources(), 'dependency-check');
  const names = outputNames(scanner, request.maxLength);
  const report: MissingSceneryReport = { checked: 0, rows: [], errors: [], folder: null };
  for (const { id, review } of request.maps) {
    if (report.checked % 10 === 9) await new Promise<void>(resolve => setImmediate(resolve));
    if (cancelled?.()) break;
    report.checked++;
    try {
      const entry = scanner.getMapEntry(id);
      const filename = names.get(id);
      if (!entry || !filename) throw Error(t('Map file not found: {id}', { id }));
      const result = inspect(entry, resolver, filename);
      if (exportRoot) {
        if (!result?.output || result.row.review !== review) {
          throw Error(t('The map or its missing files changed. Check it again before saving.'));
        }
        if (!report.folder) {
          fs.mkdirSync(exportRoot, { recursive: true });
          report.folder = fs.mkdtempSync(path.join(exportRoot, 'run-'));
        }
        writeFileAtomic(path.join(report.folder, filename), result.output);
      }
      if (result) report.rows.push(result.row);
    } catch (error) {
      report.errors.push({ id, error: error instanceof Error ? error.message : String(error) });
    }
  }
  if (report.folder) {
    try {
      writeFileAtomic(path.join(report.folder, 'report.json'), Buffer.from(JSON.stringify(report, null, 2)));
    } catch (error) {
      report.reportError = error instanceof Error ? error.message : String(error);
    }
  }
  return report;
}
