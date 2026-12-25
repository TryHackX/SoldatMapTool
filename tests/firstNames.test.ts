import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { auditKey } from '../src/server/climbCollections';
import { FirstNames } from '../src/server/firstNames';
import { soldatCrc32 } from '../src/shared/pmsParser';
import { tempDir } from './scratch';

const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const key = (bytes: Buffer) => auditKey({ crc32: soldatCrc32(bytes), fileSize: bytes.length });

test('while a folder of maps is missing its names are not given up', async (t) => {
  t.mock.method(console, 'log', () => {});
  const dir = tempDir('sms-first-names-'), work = path.join(dir, 'cache', 'job', 'work'), bytes = Buffer.from('cut'), file = path.join(dir, 'ctf_kostar_98a96.pms');
  fs.mkdirSync(work, { recursive: true });
  fs.writeFileSync(path.join(dir, 'cache', 'job', 'job.json'), '{"status":"complete"}');
  fs.writeFileSync(path.join(work, 'plan.json'), JSON.stringify({ maps: [{ source: 'ctf_Kostarica.pms', status: 'ready', output: 'ctf_kostar_98a96.pms', outputSha256: sha(bytes) }] }));
  const names = new FirstNames(path.join(dir, 'first-names.json')), learn = (complete: boolean) => names.learn(path.join(dir, 'cache'), async () => [file], complete);
  await learn(false);
  fs.writeFileSync(file, bytes);
  await learn(true);
  assert.deepEqual([...names.all()], [[key(bytes), 'ctf_Kostarica']]);
});

test('first names come once out of the plans of finished clean archives, by the content of the maps, and stay when the cache is emptied', async (t) => {
  t.mock.method(console, 'log', () => {});
  const dir = tempDir('sms-first-names-'), cache = path.join(dir, 'archive-cleaner'), stored = path.join(dir, 'data', 'first-names.json');
  const [cut, twin, second, unknown] = ['cut', 'twin', 'second', 'unknown'].map((text) => Buffer.from(text));
  const files = Object.entries({ 'ctf_kostar_98a96': cut, 'dm_twin_1a27f': twin, 'dm_x_7aa8e487': second, 'dm_y_1a2b3': unknown }).map(([name, bytes]) => {
    const file = path.join(dir, name + '.pms');
    fs.writeFileSync(file, bytes);
    return file;
  });
  const row = (source: string, bytes: Buffer, status = 'ready') => ({ source, status, output: 'long_name_7aa8e487.pms', outputSha256: sha(bytes) });
  const job = (id: string, status: string, maps: object[]) => {
    fs.mkdirSync(path.join(cache, id, 'work'), { recursive: true });
    fs.writeFileSync(path.join(cache, id, 'job.json'), JSON.stringify({ id, status }));
    fs.writeFileSync(path.join(cache, id, 'work', 'plan.json'), JSON.stringify({ version: 1, maps }));
  };
  // The file that was written decides, but a name that was cut before is none
  job('finished', 'complete', [row('b.zip!/maps/ctf_Kostaricana.pms', cut, 'duplicate'), row('a.zip!/maps/ctf_Kostarica.PMS', cut), row('@installed/maps/dm_twin_1a27f.pms', twin), row('c/Twin of all.pms', twin, 'duplicate')]);
  job('stopped', 'cancelled', [row('d/Second.pms', second)]);
  const names = new FirstNames(stored);
  let asked = 0;
  const learn = (these = [...files, path.join(dir, 'gone_1a2b3.pms')]) => names.learn(cache, async () => { asked++; return these; });
  // A folder in place of a file cannot be read: the others get their names, and the next start tries again
  await assert.rejects(learn([dir, ...files]));
  assert.equal(names.all().size, 2);
  assert.ok(!fs.existsSync(path.join(cache, 'finished', 'work', 'first-names.json')));
  await learn();
  const all = [[key(cut), 'ctf_Kostarica'], [key(twin), 'Twin_of_all']];
  assert.deepEqual([...names.all()].sort(), all.sort());
  await learn();
  assert.equal(asked, 2, 'a plan is worked through once');
  fs.rmSync(stored);
  await learn();
  assert.deepEqual([[...names.all()].sort(), asked], [all, 2], 'a lost file comes back from the lists beside the plans');
  names.add({ '1/1': 'dm_Other' });
  fs.rmSync(cache, { recursive: true });
  await learn();
  assert.deepEqual(new FirstNames(stored).all().size, 3);
});
