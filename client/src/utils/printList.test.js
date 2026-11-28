import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parsePrintLine, parsePrintList, scryfallIdentifier, cardMatchesIdentifier, scryfallIdFromImageUrl,
  normalizeScryfallCard, tokenPartsOf, mergeIntoQueue, expandSlots, queueStats, decklistLines,
  serializeQueue, deserializeQueue, CARD_BACK,
} from './printList.js';

test('reads the usual deck list line shapes', () => {
  assert.deepEqual(
    (({ qty, name, set, number }) => ({ qty, name, set, number }))(parsePrintLine('4x Lightning Bolt (2X2) 117 *F*')),
    { qty: 4, name: 'Lightning Bolt', set: '2x2', number: '117' },
  );
  assert.equal(parsePrintLine('Lightning Bolt [M10]').set, 'm10');
  assert.equal(parsePrintLine('1 Sol Ring').name, 'Sol Ring');
  assert.equal(parsePrintLine('Shark').qty, 1);
  assert.equal(parsePrintLine('Kefka, Court Mage / Kefka, Ruler of Ruin').name, 'Kefka, Court Mage // Kefka, Ruler of Ruin');
});

test('skips headers, comments and blank lines', () => {
  assert.deepEqual(parsePrintList('Deck\n4 Opt\n\n// note\n# note\nSideboard:\n2 Duress\nTokens'), [
    ...parsePrintList('4 Opt'),
    ...parsePrintList('2 Duress'),
  ]);
});

test('understands card backs, sets and searches', () => {
  assert.deepEqual(parsePrintLine('3 back'), { kind: 'back', qty: 3, line: '3 back' });
  assert.equal(parsePrintLine('back').kind, 'back');
  assert.deepEqual(parsePrintLine('set:ELD'), { kind: 'set', code: 'eld', line: 'set:ELD' });
  assert.equal(parsePrintLine('search: t:goblin c:r').query, 't:goblin c:r');
  // A bare code might be a set, but is tried as a card name first
  assert.equal(parsePrintLine('eld').maybeSet, true);
  assert.equal(parsePrintLine('1 eld').maybeSet, false);
  assert.equal(parsePrintLine('Lightning Bolt').maybeSet, false);
});

test('builds the Scryfall identifier that pins the most', () => {
  assert.deepEqual(scryfallIdentifier({ name: 'Bolt', set: '2x2', number: '117' }), { set: '2x2', collector_number: '117' });
  assert.deepEqual(scryfallIdentifier({ name: 'Bolt', set: '2x2' }), { name: 'Bolt', set: '2x2' });
  assert.deepEqual(scryfallIdentifier({ name: 'Bolt' }), { name: 'Bolt' });
  assert.deepEqual(scryfallIdentifier({ scryfallId: 'abc' }), { id: 'abc' });
});

const dfc = {
  id: 'dfc-1',
  name: 'Daybreak Ranger // Nightfall Predator',
  layout: 'transform',
  set: 'isd',
  set_name: 'Innistrad',
  collector_number: '176',
  image_status: 'highres_scan',
  card_faces: [
    { name: 'Daybreak Ranger', type_line: 'Creature — Human Archer', image_uris: { png: 'f.png', large: 'f.jpg', small: 'fs.jpg' } },
    { name: 'Nightfall Predator', type_line: 'Creature — Werewolf', image_uris: { png: 'b.png', large: 'b.jpg', small: 'bs.jpg' } },
  ],
};
const bolt = {
  id: 'bolt-1', name: 'Lightning Bolt', layout: 'normal', set: '2x2', set_name: 'Double Masters 2022', collector_number: '117', type_line: 'Instant',
  image_status: 'highres_scan', image_uris: { png: 'bolt.png', large: 'bolt.jpg', small: 'bolts.jpg' },
  all_parts: [{ id: 'bolt-1', component: 'combo_piece', name: 'Lightning Bolt', type_line: 'Instant' }],
};
const forest = { id: 'forest-1', name: 'Forest', layout: 'normal', set: 'dmu', collector_number: '277', type_line: 'Basic Land — Forest', image_uris: { png: 'forest.png' } };
const split = {
  id: 'split-1', name: 'Expansion // Explosion', layout: 'split', set: 'grn', collector_number: '224',
  image_uris: { png: 'split.png' },
  card_faces: [{ name: 'Expansion', type_line: 'Instant' }, { name: 'Explosion', type_line: 'Instant' }],
};

test('matches returned cards to what was asked for, by any face name', () => {
  assert.ok(cardMatchesIdentifier(dfc, { name: 'daybreak ranger' }));
  assert.ok(cardMatchesIdentifier(dfc, { name: 'Daybreak Ranger // Nightfall Predator' }));
  assert.ok(cardMatchesIdentifier(dfc, { set: 'ISD', collector_number: '176' }));
  assert.ok(!cardMatchesIdentifier(dfc, { name: 'Daybreak Ranger', set: 'soi' }));
  assert.ok(cardMatchesIdentifier(bolt, { id: 'bolt-1' }));
  assert.ok(!cardMatchesIdentifier(bolt, { name: 'Lightning' }));
});

test('finds the Scryfall id in an image URL', () => {
  assert.equal(
    scryfallIdFromImageUrl('https://cards.scryfall.io/normal/front/6/d/6da045f8-6278-4c84-9d39-025adf0789c1.jpg?123'),
    '6da045f8-6278-4c84-9d39-025adf0789c1',
  );
  assert.equal(scryfallIdFromImageUrl(null), null);
});

test('a double-faced card keeps both face images; a split card is one image', () => {
  const card = normalizeScryfallCard(dfc);
  assert.deepEqual(card.faces.map((f) => f.png), ['f.png', 'b.png']);
  assert.equal(card.typeLine, 'Creature — Human Archer // Creature — Werewolf');
  assert.equal(normalizeScryfallCard(split).faces.length, 1);
  assert.equal(normalizeScryfallCard(forest).isBasic, true);
  assert.equal(normalizeScryfallCard(bolt).isBasic, false);
});

test('tokens and emblems come from all_parts, never the card itself', () => {
  const card = {
    id: 'c1',
    all_parts: [
      { id: 'c1', component: 'combo_piece', type_line: 'Legendary Planeswalker' },
      { id: 't1', component: 'token', type_line: 'Token Creature — Goblin' },
      { id: 'e1', component: 'combo_piece', type_line: 'Emblem — Chandra' },
      { id: 'o1', component: 'combo_piece', type_line: 'Creature — Human' },
    ],
  };
  assert.deepEqual(tokenPartsOf(card).map((p) => p.id), ['t1', 'e1']);
});

const entry = (card, qty, faces = 'both') => ({ card: normalizeScryfallCard(card), qty, faces });

test('adding the same printing again adds copies', () => {
  const q = mergeIntoQueue([], [entry(bolt, 2)]);
  const q2 = mergeIntoQueue(q, [entry(bolt, 3), entry(forest, 1)]);
  assert.equal(q2.length, 2);
  assert.equal(q2[0].qty, 5);
  assert.equal(q.length, 1, 'the old queue is left alone');
  assert.equal(q[0].qty, 2);
});

test('single-sided printing gives a double-faced card two slots, face then back', () => {
  const slots = expandSlots([entry(dfc, 1), entry(bolt, 2)], { duplex: false, quality: 'png' });
  assert.deepEqual(slots.map((s) => s.front.url), ['f.png', 'b.png', 'bolt.png', 'bolt.png']);
  assert.ok(slots.every((s) => s.back === null));
});

test('duplex puts the second face behind the first, and the card back behind the rest', () => {
  const slots = expandSlots([entry(dfc, 1), entry(bolt, 1)], { duplex: true, backMode: 'cardback', quality: 'large' });
  assert.deepEqual(slots.map((s) => [s.front.url, s.back?.url]), [
    ['f.jpg', 'b.jpg'],
    ['bolt.jpg', CARD_BACK.faces[0].large],
  ]);
  const blank = expandSlots([entry(bolt, 1)], { duplex: true, backMode: 'blank' });
  assert.equal(blank[0].back, null);
  const custom = { ...CARD_BACK, kind: 'custom', faces: [{ name: 'Mine', png: 'data:mine' }] };
  assert.equal(expandSlots([entry(bolt, 1)], { duplex: true, backMode: 'custom' }, { custom })[0].back.url, 'data:mine');
});

test('one face of a double-faced card can be printed on its own', () => {
  const front = expandSlots([entry(dfc, 1, 'front')], { duplex: false });
  assert.deepEqual(front.map((s) => s.front.url), ['f.png']);
  const back = expandSlots([entry(dfc, 1, 'back')], { duplex: true, backMode: 'cardback' });
  assert.equal(back[0].front.url, 'b.png');
  assert.equal(back[0].back.kind, 'back');
});

test('skip basic lands leaves them out of the sheets, the stats and the decklist', () => {
  const queue = [entry(forest, 10), entry(bolt, 4)];
  const settings = { skipBasics: true, duplex: false };
  assert.equal(expandSlots(queue, settings).length, 4);
  assert.deepEqual(queueStats(queue, settings), { copies: 4, skipped: 10, lowRes: 0, twoSided: 0 });
  assert.deepEqual(decklistLines(queue, settings), ['4 Lightning Bolt (2X2) 117']);
});

test('custom images are not saved, everything else round-trips', () => {
  const custom = { uid: 'c', qty: 1, card: { ...CARD_BACK, kind: 'custom', faces: [{ png: 'data:x' }] } };
  const queue = [{ uid: 'a', ...entry(bolt, 2) }, custom];
  const saved = JSON.parse(JSON.stringify(serializeQueue(queue)));
  assert.equal(saved.length, 1);
  assert.deepEqual(deserializeQueue(saved)[0].card, queue[0].card);
  assert.deepEqual(deserializeQueue([{ qty: 1 }, null, { qty: 0, card: { faces: [{}] } }]), []);
});
