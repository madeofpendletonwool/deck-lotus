import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkDeck, compactGaps, faceKey } from './phaseCoverage.js';

const entry = (name, ...gaps) => ({
  card_name: name, supported: !gaps.length, gap_details: gaps.map(([handler, source_text]) => ({ handler, source_text })),
});

test('gaps keep the rules text and say what kind of problem it is', () => {
  assert.equal(compactGaps(entry('Sol Ring')), null);
  assert.deepEqual(compactGaps(entry('Callous Oppressor', ['Effect:unknown', 'As ~ enters, an opponent chooses a creature type.'])),
    [['missing', 'As Callous Oppressor enters, an opponent chooses a creature type.']]);
  assert.deepEqual(compactGaps(entry('X', ['Misparse:wrong_zone', 'A'], ['Swallow:Condition_If', 'B'], ['Misparse:other', 'A'])),
    [['wrong', 'A'], ['part', 'B']]);
});

test('developer messages become plain words or are left out', () => {
  assert.deepEqual(compactGaps(entry('Jötun Grunt',
    ['Keyword:CumulativeUpkeep', 'No engine handler for Keyword:CumulativeUpkeep'],
    ['Keyword:CumulativeUpkeepUnsupportedCost', 'No engine handler for Keyword:CumulativeUpkeepUnsupportedCost'])),
  [['missing', 'Cumulative Upkeep']]);
  assert.deepEqual(compactGaps(entry('Akroma, Angel of Wrath Avatar', ['CardType:Vanguard', 'No engine handler for CardType:Vanguard'])),
    [['missing', 'Vanguard (card type)']]);
  const structural = ['ResolverFeature:x', 'Not handled by the engine (structural): x'];
  assert.deepEqual(compactGaps(entry('Y', structural)), [['missing', '']]);
  assert.deepEqual(compactGaps(entry('Y', structural, ['Effect:unknown', 'Draw a card'])), [['missing', 'Draw a card']]);
  assert.deepEqual(compactGaps({ card_name: 'Z', supported: false }), [['missing', '']]);
});

test('a deck is checked by face, once per card, without its maybeboard', () => {
  const data = new Map([
    ['sol ring', null], ['fire', null], ['ice', [['wrong', 'Tap target permanent.']]], ["lim-dûl's vault", [['missing', 'Look']]],
  ]);
  const result = checkDeck([
    { name: 'Sol Ring', board_type: 'mainboard' },
    { name: 'Fire // Ice', board_type: 'mainboard' },
    { name: 'Fire // Ice', board_type: 'sideboard' },
    { name: "Lim-Dûl's Vault" },
    { name: 'Brand New Card', board_type: 'mainboard' },
    { name: 'Some Idea', board_type: 'maybeboard' },
  ], (key) => data.get(key));
  assert.deepEqual(result, {
    total: 4,
    supported: 1,
    cards: [
      { name: 'Brand New Card', unknown: true, gaps: [] },
      { name: 'Fire // Ice', unknown: false, gaps: [{ kind: 'wrong', text: 'Tap target permanent.', face: 'Ice' }] },
      { name: "Lim-Dûl's Vault", unknown: false, gaps: [{ kind: 'missing', text: 'Look' }] },
    ],
  });
  assert.equal(faceKey(' Lim-DÛL '), 'lim-dûl');
});
