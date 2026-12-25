import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { placeNew } from '../src/server/safeFileWriter';
import { tempDir } from './scratch';

const refuse = (code: string) => { throw Object.assign(new Error(code), { code }); };

test('a file from another drive lies finished beside its place before it gets the name, and never replaces one', (t) => {
  const dir = tempDir('sms-place-'), draft = path.join(dir, 'draft'), target = path.join(dir, 'ctf_new_f.pms');
  fs.writeFileSync(draft, 'the repaired map');
  const link = fs.linkSync, from: string[] = [];
  t.mock.method(fs, 'linkSync', (file: string, to: string) => {
    if (file === draft) refuse('EXDEV');
    from.push(fs.readFileSync(file, 'utf8'));
    link(file, to);
  });
  const copy = t.mock.method(fs, 'copyFileSync');
  assert.equal(placeNew(draft, target), true);
  assert.deepEqual([fs.readFileSync(target, 'utf8'), from], ['the repaired map', ['the repaired map']]);
  assert.ok(copy.mock.calls.every(({ arguments: [, to] }) => to !== target), 'a power cut leaves no half map under the name');
  assert.deepEqual(fs.readdirSync(dir).sort(), ['ctf_new_f.pms', 'draft']);

  fs.writeFileSync(target, 'his own map');
  assert.equal(placeNew(draft, target), false);
  assert.equal(fs.readFileSync(target, 'utf8'), 'his own map');
  assert.deepEqual(fs.readdirSync(dir).sort(), ['ctf_new_f.pms', 'draft']);
});

test('a drive without links gets a copy, but not over a file that is there', (t) => {
  const dir = tempDir('sms-place-'), draft = path.join(dir, 'draft'), target = path.join(dir, 'ctf_new_f.pms');
  fs.writeFileSync(draft, 'the repaired map');
  t.mock.method(fs, 'linkSync', () => refuse('EPERM'));
  assert.equal(placeNew(draft, target), true);
  assert.equal(fs.readFileSync(target, 'utf8'), 'the repaired map');
  fs.writeFileSync(target, 'his own map');
  assert.equal(placeNew(draft, target), false);
  assert.equal(fs.readFileSync(target, 'utf8'), 'his own map');
  assert.deepEqual(fs.readdirSync(dir).sort(), ['ctf_new_f.pms', 'draft']);
});
