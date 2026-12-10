import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  nameKey,
  frontKey,
  VariantSplitter,
  compactVariant,
  coverVariants,
  splitCoverage,
  fitsColors,
  addedColors,
  identityColors,
  spellbookFormat,
} from './spellbook.js';

test('nameKey evens out case, accents, quotes and face separators', () => {
  assert.equal(nameKey("Lim-Dûl's Vault"), nameKey("lim-dul's vault"));
  assert.equal(nameKey('Thassa’s Oracle'), "thassa's oracle");
  assert.equal(nameKey('Fire/Ice'), 'fire // ice');
  assert.equal(nameKey('Fire  //  Ice'), 'fire // ice');
  assert.equal(frontKey('Delver of Secrets // Insectile Aberration'), 'delver of secrets');
});

const variant = (id, names, extra = {}) => ({
  id,
  uses: names.map((n) => ({ card: { name: n }, quantity: 1, zoneLocations: ['H'], mustBeCommander: false })),
  produces: [{ feature: { name: 'Win the game' } }],
  requires: [],
  identity: 'UB',
  legalities: { commander: true, modern: false },
  bracketTag: 'R',
  popularity: 10,
  prices: { tcgplayer: '22.15' },
  description: 'Steps "quoted" {braces} and ] brackets',
  ...extra,
});

test('VariantSplitter reads variants split across arbitrary chunks', () => {
  const file = JSON.stringify({
    timestamp: '2026-12-03T00:00:00Z',
    version: '7.4.4',
    variants: [variant('1-2', ["Thassa's Oracle", 'Demonic Consultation']), variant('3-4', ['Kiki-Jiki, Mirror Breaker', 'Pestermite'])],
  }, null, 1);
  for (const size of [1, 3, 7, 50, file.length]) {
    const splitter = new VariantSplitter();
    const out = [];
    for (let i = 0; i < file.length; i += size) out.push(...splitter.push(file.slice(i, i + size)));
    assert.deepEqual(out.map((v) => v.id), ['1-2', '3-4'], `chunk size ${size}`);
    assert.equal(out[0].description, 'Steps "quoted" {braces} and ] brackets');
    assert.equal(splitter.header.version, '7.4.4');
    assert.equal(splitter.state, 'done');
  }
});

test('compactVariant keeps what is matched and shown', () => {
  const v = compactVariant(variant('1-2', ["Thassa's Oracle", 'Demonic Consultation'], {
    requires: [{ template: { name: 'A sac outlet' }, zoneLocations: ['B'] }],
  }));
  assert.equal(v.card_count, 2);
  assert.equal(v.cards[0].key, "thassa's oracle");
  assert.deepEqual(v.legal, ['commander']);
  assert.equal(v.price, 22.15);
  assert.deepEqual(v.produces, ['Win the game']);
  assert.deepEqual(v.details.templates, [{ name: 'A sac outlet', zones: ['B'] }]);
});

const rows = [
  // 1: Oracle + Consultation
  { variant: 1, card_key: "thassa's oracle", quantity: 1, must_be_commander: 0 },
  { variant: 1, card_key: 'demonic consultation', quantity: 1, must_be_commander: 0 },
  // 2: Kiki + Pestermite
  { variant: 2, card_key: 'kiki-jiki, mirror breaker', quantity: 1, must_be_commander: 0 },
  { variant: 2, card_key: 'pestermite', quantity: 1, must_be_commander: 0 },
  // 3: three cards, two in the list
  { variant: 3, card_key: 'a', quantity: 1, must_be_commander: 0 },
  { variant: 3, card_key: 'b', quantity: 1, must_be_commander: 0 },
  { variant: 3, card_key: 'c', quantity: 1, must_be_commander: 0 },
  // 4: needs two copies
  { variant: 4, card_key: 'rats', quantity: 2, must_be_commander: 0 },
  { variant: 4, card_key: 'pestermite', quantity: 1, must_be_commander: 0 },
  // 5: Kiki must be the commander
  { variant: 5, card_key: 'kiki-jiki, mirror breaker', quantity: 1, must_be_commander: 1 },
  { variant: 5, card_key: 'zealous conscripts', quantity: 1, must_be_commander: 0 },
  // 6: one-card combo the list doesn't have
  { variant: 6, card_key: 'solo', quantity: 1, must_be_commander: 0 },
];

test('coverVariants and splitCoverage find included and one-away combos', () => {
  const have = new Map([["thassa's oracle", 1], ['demonic consultation', 1], ['kiki-jiki, mirror breaker', 1], ['a', 1], ['b', 1], ['rats', 1], ['zealous conscripts', 1]]);
  const { included, almost } = splitCoverage(coverVariants(rows, have));
  assert.deepEqual(included.sort(), [1]);
  const byVariant = Object.fromEntries(almost.map((a) => [a.variant, a.missing]));
  assert.equal(byVariant[2], 'pestermite');
  assert.equal(byVariant[3], 'c');
  assert.equal(byVariant[5], 'kiki-jiki, mirror breaker', 'Kiki is in the list but not as commander');
  assert.equal(byVariant[4], undefined, 'missing a copy and a card is two away');
  assert.equal(byVariant[6], undefined, 'a one-card combo the list has nothing of is not one away');

  const asCommander = splitCoverage(coverVariants(rows, have, new Set(['kiki-jiki, mirror breaker'])));
  assert.ok(asCommander.included.includes(5));

  const twoRats = splitCoverage(coverVariants(rows, new Map([['rats', 2], ['pestermite', 1]])));
  assert.ok(twoRats.included.includes(4));
});

test('color identity checks', () => {
  assert.deepEqual(identityColors('UBR'), ['U', 'B', 'R']);
  assert.deepEqual(identityColors('C'), []);
  assert.ok(fitsColors('UB', ['W', 'U', 'B']));
  assert.ok(!fitsColors('UR', ['U', 'B']));
  assert.ok(fitsColors('C', []));
  assert.ok(fitsColors('WUBRG', null));
  assert.deepEqual(addedColors('UR', ['U', 'B']), ['R']);
});

test('format keys map onto Spellbook legality keys', () => {
  assert.equal(spellbookFormat('commander'), 'commander');
  assert.equal(spellbookFormat('standardbrawl'), 'standardBrawl');
  assert.equal(spellbookFormat('paupercommander'), 'pauperCommander');
  assert.equal(spellbookFormat('gladiator'), null);
});
