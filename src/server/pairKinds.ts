/** Sorts pairs of near copies by what sets them apart, for the small filters over the list. */
import fs from 'node:fs';
import path from 'node:path';
import type { MapIndexEntry } from '../shared/apiTypes';
import { changesPlay, isOnlyName, type PairKind } from '../shared/nearCopyTypes';
import { auditKey } from './climbCollections';
import { compareMaps, comparePicture, comparePictures } from './nearCopies';
import { PairCache } from './pairCache';
import type { SoldatMapScanner } from './soldatScanner';

/** Of two maps in the order of their keys. `bare`: nothing but names differs in the files; only then the pictures are looked at.
 * They are `unknown` also when the ground is another one. */
interface Found { plays: boolean; bare: boolean; pictures?: 'same' | 'other' | 'unknown'; newer?: 'left' | 'right' }

/** Raise it when compareMaps or comparePictures judge differently: what is stored was judged by the version before. */
const VERSION = 2;

export class PairKinds {
  private readonly cache: PairCache<Found>;

  constructor(private readonly scanner: Pick<SoldatMapScanner, 'getResolver'>, cacheDir: string) {
    this.cache = new PairCache(path.join(cacheDir, 'near-copy-pairs.sqlite'), VERSION);
  }

  public close(): void {
    this.cache.close();
  }

  /** `left` and `right` in the answer are the maps as they are given here. Fails when a file cannot be read. */
  public async of(left: MapIndexEntry, right: MapIndexEntry): Promise<PairKind> {
    const turned = auditKey(right) < auditKey(left), [a, b] = turned ? [right, left] : [left, right];
    const pair = auditKey(a) + '|' + auditKey(b), { pictures } = this.scanner.getResolver(), known = this.cache.known(pair);
    let found = known && (!known.info.bare || known.pictures === pictures) ? known.info : undefined;
    if (!found) {
      const { plays, bare } = known?.info ?? await this.compared(a, b);
      found = { plays, bare };
      if (bare) {
        const scenery = await comparePictures(a.sceneryAssets, b.sceneryAssets), ground = await comparePicture(a.textureInfo, b.textureInfo);
        const other = [...scenery.found, ...(ground && !ground.same ? [ground] : [])], [first] = other;
        // On another ground the map is another variant, not the same one with other pictures
        found.pictures = scenery.unknown || !ground?.sameThing ? 'unknown' : first ? 'other' : 'same';
        if (first?.newer && other.every(({ newer }) => newer === first.newer)) found.newer = first.newer;
      }
      this.cache.remember([[pair, found]], pictures);
    }
    return {
      ...(found.plays && { plays: true }), ...(found.pictures === 'same' && { only: 'name' }),
      ...(found.pictures === 'other' && { only: 'pictures', ...(found.newer && { newer: turned === (found.newer === 'left') ? 'right' : 'left' }) }),
    };
  }

  private async compared(a: MapIndexEntry, b: MapIndexEntry): Promise<Pick<Found, 'plays' | 'bare'>> {
    if (auditKey(a) === auditKey(b)) return { plays: false, bare: true };
    const { differences, mirrored } = compareMaps(await fs.promises.readFile(a.fullPath), await fs.promises.readFile(b.fullPath));
    // The differences do not say that one map is the other turned over
    return { plays: differences.some(changesPlay), bare: !mirrored && differences.every(isOnlyName) };
  }
}
