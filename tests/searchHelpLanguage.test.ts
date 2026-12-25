import { test } from 'node:test';
import assert from 'node:assert/strict';
import { searchExamples } from '../src/client/components/MapBrowserPanel';
import { speak } from '../src/client/i18n';
import { LanguageStore } from '../src/server/languages';
import { ENGLISH } from '../src/shared/i18n';
import { parseSearchQuery, type SearchTerm } from '../src/shared/searchQuery';
import { tempDir } from './scratch';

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

function shapeOf(query: string, filters?: Record<string, string>): string[] {
  return parseSearchQuery(query, filters).terms.map(filterShape);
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

test('search help: the Polish interface gets Polish filters that mean the same thing', (context) => {
  const polish = new LanguageStore().get('pl')!, english = searchExamples().map(([example]) => example);
  speak(polish);
  context.after(() => speak(ENGLISH));
  const translated = searchExamples().map(([example], i) => [english[i], example]).filter(([en, pl]) => en !== pl);
  assert.deepEqual(Object.fromEntries(translated), { 'tag:tournament': 'tag:turniej', 'weather:snow': 'pogoda:snieg' }, 'Polish example tokens');
  for (const [en, pl] of translated) assert.deepEqual(shapeOf(pl, polish.filters), shapeOf(en), `${en} / ${pl}`);
  // Both spellings keep working when typed
  assert.deepEqual(shapeOf('weather:snow pogoda:śnieg pogoda:snieg weather:snieg', polish.filters), ['weather:3', 'weather:3', 'weather:3', 'weather:3']);
});

test('every filter word of 2.27.0 means the same in Polish and in English, and a new language brings its own', () => {
  const dir = tempDir('sms-filters-'), store = new LanguageStore(dir);
  // A saved view with Polish words is also opened with the program in English
  for (const id of ['pl', 'en']) {
    const { filters } = store.get(id)!, meaning = (words: string) => shapeOf(words, filters).join(' ');
    assert.equal(meaning('scenerie>1 poligony>1 colidery>1 spawny>1 boty>1 szer>1 szerokosc>1 szerokość>1 wys>1 wysokosc>1 wysokość>1 rozmiar>1 braki>1 apteczki>1 granaty>1'),
      'num:props>1 num:polys>1 num:colliders>1 num:spawns>1 num:waypoints>1 num:width>1 num:width>1 num:width>1 num:height>1 num:height>1 num:height>1 num:sizeKb>1 num:missing>1 num:medikits>1 num:grenades>1');
    assert.equal(meaning('nazwa:x tytul:x tytuł:x autor:x tekstura:x sceneria:x uzywa:x używa:x prefiks:x tryb:x zrodlo:x źródło:x tagi:x'),
      'field:name field:title field:title field:title field:tex field:scenery field:uses field:uses field:prefix field:mode field:source field:source field:tag');
    assert.equal(meaning('jest:ulubione is:ulubiona is:oryginalne is:domyslne is:domyślne is:wlasne is:własne is:braki is:duplikat is:duplikaty is:limity is:niekompatybilne is:robocze'),
      'flag:fav flag:fav flag:vanilla flag:vanilla flag:vanilla flag:custom flag:custom flag:broken flag:dup flag:dup flag:incompatible flag:incompatible flag:draft');
    assert.equal(meaning('pogoda:brak pogoda:deszcz pogoda:piasek pogoda:burza pogoda:snieg pogoda:śnieg weather:2'), 'weather:0 weather:1 weather:2 weather:2 weather:3 weather:3 weather:2');
    assert.equal(meaning('props:1 prop:1 scen:1 poly:1 col:1 spawn:1 wp:1 bots:1 w:1 h:1 kb:1 author:x texture:x scen:x sc:x src:x crc:x is:favorite is:missing is:bad is:draft-scenery'),
      'num:props=1 num:props=1 num:props=1 num:polys=1 num:colliders=1 num:spawns=1 num:waypoints=1 num:waypoints=1 num:width=1 num:height=1 num:sizeKb=1 field:title field:tex field:scenery field:scenery field:source field:crc flag:fav flag:broken flag:incompatible flag:draft-scenery');
  }
  assert.deepEqual(shapeOf('jet>3 title:x sprengkörper>3', { grenades: 'jet, sprengkörper', name: 'title' }), ['num:jet>3', 'field:title', 'num:grenades>3'], 'a language cannot take an English word away');
  store.add('de', 'Deutsch');
  store.load('de', { texts: {}, filters: { width: { english: 'width, w', words: 'Breite, boty' }, 'weather:snow': 'Schnee', height: '' } });
  const { filters } = store.get('de')!;
  assert.deepEqual(shapeOf('breite>5 wetter:Schnee weather:Schnee width>5 szer>5 boty>5', filters), ['num:width>5', 'text', 'weather:3', 'num:width>5', 'num:width>5', 'num:width>5'], 'the words of the chosen language come before those of another one');
});
