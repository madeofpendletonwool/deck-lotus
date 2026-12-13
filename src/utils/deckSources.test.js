import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'fs';
import { parseDeckUrl, deckApiUrl, archidektToDeck, moxfieldToDeck, boardCounts, looksBlocked } from './deckSources.js';

const archidekt = JSON.parse(readFileSync(new URL('./fixtures/decks/archidekt-1585124.json', import.meta.url), 'utf8'));

test('deck URLs are recognised', () => {
  assert.deepEqual(parseDeckUrl('https://archidekt.com/decks/1585124/baby_lasagna'), { site: 'archidekt', id: '1585124', url: 'https://archidekt.com/decks/1585124' });
  assert.equal(parseDeckUrl('https://www.moxfield.com/decks/oEWXWHM5eEGMmopExLWRCA').id, 'oEWXWHM5eEGMmopExLWRCA');
  assert.equal(parseDeckUrl('https://www.mtggoldfish.com/deck/8060579#paper').site, 'mtggoldfish');
  assert.equal(parseDeckUrl('https://tappedout.net/mtg-decks/my-cool-deck/').id, 'my-cool-deck');
  assert.equal(parseDeckUrl('https://example.com/deck/1').site, 'unknown');
  assert.equal(parseDeckUrl('4 Lightning Bolt\n4 Goblin Guide'), null);
  assert.equal(parseDeckUrl('Lightning Bolt'), null);
});

test('API URLs for each site', () => {
  assert.equal(deckApiUrl({ site: 'archidekt', id: '1' }), 'https://archidekt.com/api/decks/1/');
  assert.equal(deckApiUrl({ site: 'moxfield', id: 'abc' }), 'https://api2.moxfield.com/v3/decks/all/abc');
  assert.equal(deckApiUrl({ site: 'tappedout', id: 'x' }), 'https://tappedout.net/mtg-decks/x/?fmt=txt');
});

test('Archidekt: commander, maybeboard, finishes, custom categories as tags (real response)', () => {
  const deck = archidektToDeck(archidekt);
  assert.equal(deck.name, 'Baby Lasagna');
  assert.equal(deck.format, 'commander');
  const by = Object.fromEntries(deck.cards.map((c) => [c.name, c]));
  assert.equal(by['Baba Lysaga, Night Witch'].isCommander, true);
  assert.equal(by['Baba Lysaga, Night Witch'].isFoil, true); // etched
  assert.equal(by['Fabled Passage'].boardType, 'maybeboard');
  assert.equal(by['Animate Dead'].isFoil, true);
  assert.deepEqual(by['Animate Dead'].tags, ['Recursion']);
  assert.equal(by['Starscream, Power Hungry // Starscream, Seeker Leader'].setCode, 'BOT');
  assert.equal(by.Swamp.quantity, 2);
  assert.deepEqual(by.Swamp.tags, []); // type categories are not tags
  assert.deepEqual(boardCounts(deck.cards), { commander: 1, mainboard: 5, sideboard: 0, maybeboard: 1 });
});

test('Archidekt: a Sideboard category is the sideboard, unknown formats are left blank', () => {
  const deck = archidektToDeck({
    name: 'x', deckFormat: 99, categories: [{ name: 'Sideboard', includedInDeck: false }],
    cards: [{ quantity: 2, modifier: 'Normal', categories: ['Sideboard'], card: { collectorNumber: '1', edition: { editioncode: 'neo' }, oracleCard: { name: 'Pithing Needle' } } }],
  });
  assert.equal(deck.format, null);
  assert.equal(deck.cards[0].boardType, 'sideboard');
  assert.equal(deck.cards[0].isSideboard, true);
});

test('Moxfield v3: boards map to Deck Lotus boards', () => {
  const card = (name, set, cn) => ({ name, set, cn, scryfall_id: 'x' });
  const deck = moxfieldToDeck({
    name: 'Mox deck',
    format: 'commander',
    boards: {
      mainboard: { count: 2, cards: { a: { quantity: 2, finish: 'nonFoil', card: card('Sol Ring', 'cmr', '472') } } },
      commanders: { count: 1, cards: { b: { quantity: 1, finish: 'foil', card: card('Atraxa, Grand Unifier', 'one', '196') } } },
      companions: { count: 1, cards: { c: { quantity: 1, finish: 'nonFoil', card: card('Lurrus of the Dream-Den', 'iko', '226') } } },
      sideboard: { count: 0, cards: {} },
      maybeboard: { count: 1, cards: { d: { quantity: 1, finish: 'etched', card: card('Arcane Signet', 'cmr', '297') } } },
      attractions: { count: 1, cards: { e: { quantity: 1, card: card('Balloon Stand', 'unf', '201') } } },
    },
  });
  assert.equal(deck.format, 'commander');
  assert.deepEqual(deck.cards.map((c) => [c.name, c.boardType, c.isCommander, c.isFoil, c.setCode]), [
    ['Sol Ring', 'mainboard', false, false, 'CMR'],
    ['Atraxa, Grand Unifier', 'mainboard', true, true, 'ONE'],
    ['Lurrus of the Dream-Den', 'sideboard', false, false, 'IKO'],
    ['Arcane Signet', 'maybeboard', false, true, 'CMR'],
  ]);
  assert.deepEqual(deck.skippedBoards, ['attractions']);
  assert.equal(moxfieldToDeck({ format: 'notaformat', boards: {} }).format, null);
});

test('Moxfield v2 (CommanderPrecons JSON): top-level boards and commanderPrecons format', () => {
  const deck = moxfieldToDeck({
    name: 'Abzan Armor (Tarkir Dragonstorm Commander Precon Decklist)',
    format: 'commanderPrecons',
    commanders: {
      'Felothar the Steadfast': { quantity: 1, finish: 'foil', isFoil: true, card: { name: 'Felothar the Steadfast', set: 'tdc', cn: '4' } },
    },
    mainboard: {
      'Command Tower': { quantity: 1, finish: 'nonFoil', isFoil: false, card: { name: 'Command Tower', set: 'tdc', cn: '107' } },
      Swamp: { quantity: 6, finish: 'nonFoil', isFoil: false, card: { name: 'Swamp', set: 'tdc', cn: '280' } },
    },
    sideboard: {},
    maybeboard: {},
    attractions: {
      'Balloon Stand': { quantity: 1, card: { name: 'Balloon Stand', set: 'unf', cn: '201' } },
    },
    tokens: [{ name: 'Spirit' }],
  });
  assert.equal(deck.format, 'commander');
  assert.deepEqual(deck.cards.map((c) => [c.name, c.quantity, c.boardType, c.isCommander, c.isFoil, c.setCode, c.collectorNumber]), [
    ['Command Tower', 1, 'mainboard', false, false, 'TDC', '107'],
    ['Swamp', 6, 'mainboard', false, false, 'TDC', '280'],
    ['Felothar the Steadfast', 1, 'mainboard', true, true, 'TDC', '4'],
  ]);
  assert.deepEqual(deck.skippedBoards, ['attractions']);
});

test('bot protection pages are recognised', () => {
  assert.equal(looksBlocked(403, 'text/html; charset=UTF-8', '<title>Just a moment...</title>'), true);
  assert.equal(looksBlocked(403, 'application/json', '{"error":"private"}'), false);
  assert.equal(looksBlocked(200, 'text/html', 'Just a moment'), false);
});
