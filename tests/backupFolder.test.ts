import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BackupSession } from '../src/server/backupFolder';

test('a backup is named after the clock on the wall and says where every file came from', (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'sms-backup-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const files = ['textures', 'textures/edges'].map((dir) => path.join(base, dir, 'ctf_a.bmp'));
  for (const file of files) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, file);
  }
  const now = new Date(2026, 10, 1, 17, 52, 47);
  t.mock.timers.enable({ apis: ['Date'], now });
  const root = path.join(base, 'backups');
  const sessions = [new BackupSession(root), new BackupSession(root)];
  assert.equal(sessions[0].directory, null);
  const copies = files.map((file) => sessions[0].preserve(file)!);
  assert.equal(sessions[1].preserve(path.join(base, 'nothing.pms')), undefined);
  sessions[1].preserve(files[0]);
  assert.deepEqual(fs.readdirSync(root), ['2026-11-01-17-52-47', '2026-11-01-17-52-47_2']);
  assert.deepEqual(copies.map((copy) => path.basename(copy)), ['ctf_a.bmp', 'ctf_a_2.bmp']);
  assert.deepEqual(copies.map((copy) => fs.readFileSync(copy, 'utf8')), files);
  const listed = fs.readFileSync(path.join(sessions[0].directory!, 'RESTORE.txt'), 'utf8').split('\r\n').filter((line) => line && !line.startsWith('#'));
  assert.deepEqual(listed, files.map((file, i) => `${file}\t${copies[i]}`));
});
