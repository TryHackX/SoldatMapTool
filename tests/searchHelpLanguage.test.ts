import { test } from 'node:test';
import assert from 'node:assert/strict';
import { searchExamples } from '../src/client/components/MapBrowserPanel';
import { POLISH } from './helpers';
import { parseSearchQuery, type SearchTerm } from '../src/shared/searchQuery';

// The kind of filter a token becomes, without the user's own value (a tag name may differ between languages)
function filterShape(term: SearchTerm): string {
  switch (term.kind) {
    case 'field':
      return `field:${term.field}`;
    case 'num':
      return `num:${term.field}${term.op}${term.value}`;
    case 'flag':
      return `flag:${term.flag}`;
    case 'weather':
      return `weather:${term.value}`;
    default:
      return 'text';
  }
}

function shapeOf(query: string): string[] {
  return parseSearchQuery(query).terms.map(filterShape);
}

test('search help: the English interface shows and inserts English filters', () => {
  // Node tests run with the English interface; the shown text is also the inserted text
  const examples = searchExamples().map(([example]) => example);
  assert.ok(examples.includes('weather:snow'), examples.join(' '));
  assert.ok(examples.includes('tag:tournament'), examples.join(' '));
  for (const example of examples) {
    assert.doesNotMatch(example, /pogoda|snieg|turniej/, example);
    assert.ok(!shapeOf(example).includes('text'), `${example} is a real filter, not a plain word`);
  }
});

test('search help: the Polish interface gets Polish filters that mean the same thing', () => {
  const translated = searchExamples().map(([example]) => [example, POLISH[example]] as const).filter(
    (pair): pair is readonly [string, string] => typeof pair[1] === 'string'
  );
  assert.deepEqual(
    Object.fromEntries(translated),
    { 'tag:tournament': 'tag:turniej', 'weather:snow': 'pogoda:snieg' },
    'Polish example tokens'
  );
  for (const [en, pl] of translated) assert.deepEqual(shapeOf(pl), shapeOf(en), `${en} / ${pl}`);
  // Both spellings keep working when typed
  assert.deepEqual(shapeOf('weather:snow pogoda:śnieg pogoda:snieg weather:snieg'), [
    'weather:3',
    'weather:3',
    'weather:3',
    'weather:3',
  ]);
});
