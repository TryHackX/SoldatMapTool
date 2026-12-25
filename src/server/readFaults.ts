import fs from 'node:fs';
import { mapFaults, type MapFaults } from '../shared/mapFaults';
import { parsePmsFull } from '../shared/pmsParser';

/** What was found in a map file. `gone`: it could not be opened, which says nothing about the map */
export type FaultsRead = MapFaults | 'fine' | 'damaged' | 'gone';

export function readFaults(file: string): FaultsRead {
  let bytes: Buffer;
  try { bytes = fs.readFileSync(file); } catch { return 'gone'; }
  try {
    const map = parsePmsFull(bytes);
    return map.parseWarnings.length ? 'damaged' : mapFaults(map) ?? 'fine';
  } catch {
    return 'damaged';
  }
}
