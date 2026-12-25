import { after } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SoldatMapScanner } from '../src/server/soldatScanner';

const dirs: string[] = [], scanners: SoldatMapScanner[] = [];
// Windows removes a folder only when the index in it is closed
after(() => {
  for (const scanner of scanners) scanner.close();
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

/** A folder under the system's temporary one, removed after the last test of the file, also when a test failed */
export function tempDir(prefix: string): string {
  dirs.push(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  return dirs.at(-1)!;
}

/** A scanner that is closed after the last test of the file, before its folder is removed */
export function openScanner(...args: ConstructorParameters<typeof SoldatMapScanner>): SoldatMapScanner {
  scanners.push(new SoldatMapScanner(...args));
  return scanners.at(-1)!;
}

/** A temporary Soldat folder with these maps, and an empty folder for the index beside it */
export function soldatFolder(prefix: string, maps: Record<string, Uint8Array> = {}) {
  const base = tempDir(prefix), root = path.join(base, 'Soldat'), cache = path.join(base, 'cache'), thumbs = path.join(cache, 'thumbnails');
  for (const dir of [path.join(root, 'maps'), thumbs]) fs.mkdirSync(dir, { recursive: true });
  for (const [name, bytes] of Object.entries(maps)) fs.writeFileSync(path.join(root, 'maps', `${name}.pms`), bytes);
  return { base, root, cache, thumbs };
}
