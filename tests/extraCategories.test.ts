import assert from 'node:assert/strict';
import test from 'node:test';
import type { MapIndexEntry } from '../src/shared/apiTypes';
import { BUILTIN_MODE_GROUPS } from '../src/shared/prefixUtils';
import { EXTRA_MODES, EXTRA_NAMES, RECOGNITION_MODES, generatorMode } from '../src/shared/trainingLabels';
import { extraCandidate } from '../src/server/trainingModes';
import { inEnglish } from '../src/shared/i18n';

const entry = (modeGroupId: string, baseName: string) => ({ modeGroupId, baseName }) as MapIndexEntry;

// Categories are only appended: the trained models know them by their place.
test('Knife Basketball is an appended training category and a library group', () => {
  assert.equal(EXTRA_MODES[11], 'kb');
  assert.equal(RECOGNITION_MODES[17], 'kb');
  assert.equal(inEnglish(EXTRA_NAMES.kb), 'KB · Knife Basketball');
  assert.equal(generatorMode('kb'), 'other');
  assert.deepEqual(BUILTIN_MODE_GROUPS.find(g => g.id === 'kb')?.defaultPrefixes, ['kb_']);
});

test('kb_ maps are suggested as Knife Basketball, the kbx_ author prefix is not', () => {
  assert.equal(extraCandidate(entry('kb', 'kb_tokyofix')), 'kb');
  assert.equal(extraCandidate(entry('sports_fun', 'kb_island')), 'kb');
  assert.equal(extraCandidate(entry('sports_fun', 'kbx_dungeon')), 'sports_fun');
  assert.equal(extraCandidate(entry('ctf', 'ctf_kb_court')), 'kb');
});

test('volleyball is an appended training category next to DB', () => {
  assert.equal(EXTRA_MODES[10], 'volleyball');
  assert.equal(RECOGNITION_MODES[16], 'volleyball');
  assert.equal(inEnglish(EXTRA_NAMES.volleyball), 'Volleyball');
  assert.equal(generatorMode('volleyball'), 'other');
});

test('volleyball names are suggested as volleyball, not as DB or sports', () => {
  for (const name of ['vol_beach', 'vlk_net', 'volley_sand', 'volleyball_2', 'ctf_vol_court'])
    assert.equal(extraCandidate(entry(name.startsWith('ctf_') ? 'ctf' : 'sports_fun', name)), 'volleyball', name);
  assert.equal(extraCandidate(entry('sports_fun', 'db_arena')), 'db');
  assert.equal(extraCandidate(entry('ctf', 'ctf_fb_stadium')), 'sports_fun');
  assert.equal(extraCandidate(entry('ctf', 'ctf_volcano')), undefined);
});
