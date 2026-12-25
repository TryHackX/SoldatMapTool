import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { openStore } from '../src/server/trainingStore';
import { trainingWeight } from '../src/shared/spatialSamples';
import { isStarRating, ratingMatches } from '../src/shared/trainingLabels';

test('ratings use half-star steps from 0.5 to 5', () => {
  for (const ok of [0.5, 1, 1.5, 3, 4.5, 5]) assert.equal(isStarRating(ok), true, String(ok));
  for (const bad of [0, 4.3, 5.5, -1, Number.NaN, Infinity, '4', undefined]) assert.equal(isStarRating(bad), false, String(bad));
});

test('whole-star filters include the half above, half values match exactly, 0 means unrated', () => {
  assert.equal(ratingMatches(4, 4), true);
  assert.equal(ratingMatches(4.5, 4), true);
  assert.equal(ratingMatches(5, 4), false);
  assert.equal(ratingMatches(3.5, 4), false);
  assert.equal(ratingMatches(5, 5), true);
  assert.equal(ratingMatches(0.5, 0.5), true);
  assert.equal(ratingMatches(1, 0.5), false);
  assert.equal(ratingMatches(0, 0), true);
  assert.equal(ratingMatches(0.5, 0), false);
});

test('training weights keep the whole-star values and interpolate halves', () => {
  const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);
  near(trainingWeight(1), 0.35); near(trainingWeight(3), 1); near(trainingWeight(5), 2.5);
  near(trainingWeight(4.5), 2.05); near(trainingWeight(1.5), 0.5);
  const half = trainingWeight(0.5);
  assert.ok(half > 0 && half < 0.35);
  assert.equal(trainingWeight(undefined), 1);
  assert.equal(trainingWeight(4.3), 1);
});

test('a store takes half stars and nothing between them', t => {
  const dir = mkdtempSync(join(tmpdir(), 'sms-halfstar-')), db = openStore(dir);
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const put = db.prepare('INSERT INTO training_source VALUES(?,?,?,?,?)');
  for (const good of [0.5, 4, 4.5]) put.run('x' + good, 5, 50, null, good);
  for (const bad of [4.3, 0, 5.5]) assert.throws(() => put.run('x' + bad, 5, 50, null, bad));
});
