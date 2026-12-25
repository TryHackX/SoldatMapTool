import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkCustomRules, createMapClassifier, isUsableRulePattern, MAX_CUSTOM_RULES, sanitizeCustomRules } from '../src/shared/prefixUtils';
import { derivedNamesOf, isSameMapFamily, versionsOf } from '../src/shared/mapFamily';

const base = { name: 'Fixed maps', prefixes: [] as string[], badgeColor: '#a855f7', priority: 10, enabled: true };

test('a pattern typo is reported instead of silently removing the rule on save', () => {
  assert.equal(isUsableRulePattern('/_f$/i'), true);
  assert.equal(isUsableRulePattern('*_fix'), true);
  assert.equal(isUsableRulePattern('/[/i'), false);
  assert.equal(isUsableRulePattern('a'.repeat(201)), false);
  // Pattern-only rule: the whole rule would disappear
  assert.deepEqual(
    { ...checkCustomRules([{ ...base, id: 'only', pattern: '/[/i' }]), rules: undefined },
    { rules: undefined, dropped: 1, patternsLost: 0 }
  );
  // A rule with prefixes would keep the prefixes but lose its pattern
  const partial = checkCustomRules([{ ...base, id: 'both', prefixes: ['ctf_ns_'], pattern: '/[/i' }]);
  assert.equal(partial.rules.length, 1);
  assert.equal(partial.dropped, 0);
  assert.equal(partial.patternsLost, 1);
  const clean = checkCustomRules([{ ...base, id: 'ok', pattern: '/_f$/i' }]);
  assert.deepEqual([clean.dropped, clean.patternsLost, clean.rules.length], [0, 0, 1]);
});

test('a rule past the limit is counted as lost, so the save cannot push an older rule off the list', () => {
  const full = Array.from({ length: MAX_CUSTOM_RULES }, (_, i) => ({ ...base, id: 'r' + i, name: 'Rule ' + i, prefixes: ['p' + i + '_'] }));
  assert.equal(checkCustomRules(full).dropped, 0);
  const result = checkCustomRules([{ ...base, id: 'new', prefixes: ['new_'] }, ...full]);
  assert.equal(result.dropped, 1);
  assert.equal(result.rules.some((r) => r.id === 'r' + (MAX_CUSTOM_RULES - 1)), false);
});

test('the highest-priority rule labels a shared prefix and the no-prefix group, as in map matching', () => {
  for (const prefix of ['league_', '__none__']) {
    const rules = sanitizeCustomRules(
      ['Higher', 'Lower'].map((name, i) => ({ ...base, id: name, name, prefixes: [prefix], priority: 20 - 10 * i }))
    );
    const classifier = createMapClassifier(rules);
    const result = classifier.classify(prefix === '__none__' ? 'Arena' : 'league_Arena');
    assert.equal(result.modeGroupName, 'Higher', prefix);
    assert.equal(classifier.getPrefixMeta(result.prefix).modeName, 'Higher', prefix);
  }
});

test('a custom rule still replaces the built-in label of a stock prefix', () => {
  const classifier = createMapClassifier(sanitizeCustomRules([{ ...base, id: 'mine', name: 'My CTF', prefixes: ['ctf_'] }]));
  assert.equal(classifier.getPrefixMeta('ctf_').modeName, 'My CTF');
});

test('built-in classifier: longest prefix wins (RSCS / Trenchwars / CTF)', () => {
  const c = createMapClassifier([]);
  assert.equal(c.classify('ctf_cs_office2').modeGroupId, 'rscs');
  assert.equal(c.classify('ctf_ttw_valley').modeGroupId, 'trenchwars');
  assert.equal(c.classify('ctf_Ash').modeGroupId, 'ctf');
  assert.equal(c.classify('ctf_Ash').prefix, 'ctf_');
  assert.equal(c.classify('Arena').prefix, '__none__');
  assert.equal(c.classify('ctf_ns_arena').subprefix, 'ctf_ns_');
});

test('regex rules with g/y flags classify every map consistently', () => {
  const c = createMapClassifier(
    sanitizeCustomRules([{ id: 'r1', name: 'Fixed', prefixes: [], pattern: '/_f$/gy', badgeColor: '#a855f7', priority: 10, enabled: true }])
  );
  for (let i = 0; i < 6; i++) {
    assert.equal(c.classify('ctf_x_f').modeGroupName, 'Fixed', `iteration ${i}`);
  }
});

test('custom prefix rule with higher priority beats a lower-priority pattern rule', () => {
  const c = createMapClassifier(
    sanitizeCustomRules([
      { id: 'ns', name: 'NS', prefixes: ['ctf_ns_'], badgeColor: '#38bdf8', priority: 100, enabled: true },
      { id: 'fixed', name: 'Fixed', prefixes: [], pattern: '*_f', badgeColor: '#a855f7', priority: 1, enabled: true },
    ])
  );
  assert.equal(c.classify('ctf_ns_arena_f').modeGroupName, 'NS');
  assert.equal(c.classify('ctf_cs_office_f').modeGroupName, 'Fixed', 'pattern still beats built-in prefixes');
});

test('sanitizeCustomRules drops malformed rules and normalizes the rest', () => {
  const rules = sanitizeCustomRules([
    null,
    'garbage',
    { name: '', prefixes: ['abc'] },
    { name: 'No prefixes' },
    { name: 'String prefixes', prefixes: 'ctf_ns_, sctfl', badgeColor: 'red', targetGroupId: 'nope' },
    { name: 'Bad regex', pattern: '/([/' },
    { id: 'dup', name: 'A', prefixes: ['a_'] },
    { id: 'dup', name: 'B', prefixes: ['b_'] },
  ]);
  assert.equal(rules.length, 3);
  assert.deepEqual(rules[0].prefixes, ['ctf_ns_', 'sctfl_']);
  assert.equal(rules[0].badgeColor, '#a855f7');
  assert.equal(rules[0].targetGroupId, undefined);
  assert.notEqual(rules[1].id, rules[2].id);
  // must never throw when compiled
  createMapClassifier(rules).classify('ctf_ns_test');
});

test('the versions of a map are found in a long list exactly as two names are compared', () => {
  const long = 'ctf_very_long__name_of_a_map';
  const names = ['c', 'c_f', 'c_x', 'ctf_a', 'ctf_a_o', 'CTF_A_F_O', 'ctf_ab', 'ctf_a_f', long, long + '2', ...derivedNamesOf(long), ...derivedNamesOf('ctf_a')];
  for (const name of names) {
    assert.deepEqual(versionsOf(name, names.map(baseName => ({ baseName }))).map(entry => entry.baseName), names.filter(other => isSameMapFamily(name, other)), name);
  }
});
