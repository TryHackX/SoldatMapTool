import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { extractionFolder, markExtracted } from '../src/server/extractionFolder';

test('an archive extracted without a chosen folder never shares one with another archive of the same name', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sms-extract-folder-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const out = path.join(root, 'extracted');
  const first = path.join(root, 'a', 'Pack.zip'), second = path.join(root, 'b', 'Pack.zip');
  for (const [file, bytes] of [[first, 'one'], [second, 'second']] as const) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, bytes);
  }
  const extract = (archive: string) => {
    const dir = extractionFolder(out, archive);
    fs.mkdirSync(dir, { recursive: true });
    markExtracted(dir, archive);
    return dir;
  };
  const one = extract(first);
  assert.equal(one, path.join(out, 'Pack'));
  assert.equal(extract(second), path.join(out, 'Pack-2'), 'another archive of that name gets its own folder');
  assert.equal(extract(first), one, 'the same archive again goes where it went before');
  assert.equal(extract(second), path.join(out, 'Pack-2'));
  // A changed archive is another archive.
  fs.writeFileSync(first, 'one, updated');
  assert.equal(extract(first), path.join(out, 'Pack-3'));
  // A folder without a mark (extracted by an earlier version, or made by hand) is somebody else's.
  fs.mkdirSync(path.join(out, 'Old'), { recursive: true });
  const old = path.join(root, 'Old.zip');
  fs.writeFileSync(old, 'old');
  assert.equal(extractionFolder(out, old), path.join(out, 'Old-2'));
  // Windows cannot open a folder whose name ends with a space.
  const spaced = path.join(root, 'Pack 2 .zip');
  fs.writeFileSync(spaced, 'spaced');
  assert.equal(extractionFolder(out, spaced), path.join(out, process.platform === 'win32' ? 'Pack 2' : 'Pack 2 '));
});
