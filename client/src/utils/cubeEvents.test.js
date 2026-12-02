import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  wilson, shrink, deckProfile, suggestFlags, buildRecords, colorWinRates, colorMatchups,
  cardStats, recordBy, playerRatings, keyCardByEvent, topCards, filterEvents, cardAverageByColor,
} from './cubeEvents.js';

const cards = {
  'White Guy': { name: 'White Guy', colors: 'W', type_line: 'Creature — Human' },
  'Blue Spell': { name: 'Blue Spell', colors: 'U', type_line: 'Instant' },
  'Black Spell': { name: 'Black Spell', colors: 'B', type_line: 'Sorcery' },
  'Gold Card': { name: 'Gold Card', colors: 'W, U', type_line: 'Creature — Bird' },
  Ornithopter: { name: 'Ornithopter', colors: '', type_line: 'Artifact Creature — Thopter' },
  Plains: { name: 'Plains', colors: '', type_line: 'Basic Land — Plains' },
  Island: { name: 'Island', colors: '', type_line: 'Basic Land — Island' },
  Swamp: { name: 'Swamp', colors: '', type_line: 'Basic Land — Swamp' },
};

let seatId = 0;
const seat = (player, main, extra = {}) => ({ id: ++seatId, seat: seatId, player, main, side: [], picks: null, built: true, lands_known: true, key_known: true, ...extra });
const match = (round, a, b, wa, wb) => ({ round, seat_a: a.id, seat_b: b?.id ?? null, wins_a: wa, wins_b: wb, draws: 0, reported: true });

const wDeck = () => seat('Ann', [['White Guy', 12], ['Ornithopter', 10], ['Plains', 14]]);
const wuDeck = () => seat('Bo', [['White Guy', 3], ['Blue Spell', 9], ['Ornithopter', 12], ['Island', 14]]);
const bDeck = () => seat('Cy', [['Black Spell', 15], ['Ornithopter', 8], ['Swamp', 15]]);

test('wilson interval brackets the rate and narrows with data', () => {
  const small = wilson(3, 4);
  const big = wilson(300, 400);
  assert.ok(small.low < 0.75 && small.high > 0.75);
  assert.ok(big.high - big.low < small.high - small.low);
  assert.deepEqual(wilson(0, 0), { low: 0, high: 1 });
});

test('shrink pulls small samples towards 50%', () => {
  assert.equal(shrink(0, 0), 0.5);
  assert.ok(shrink(2, 2) < 0.7);
  assert.ok(Math.abs(shrink(80, 100) - 0.8) < 0.03);
});

test('deck profile counts colors at a threshold, lands and the key card', () => {
  const p = deckProfile(wuDeck(), cards, { threshold: 2, keyCard: 'ornithopter' });
  assert.deepEqual(p.colors, ['W', 'U']);
  assert.equal(p.lands, 14);
  assert.equal(p.keyCount, 12);
  assert.ok(Math.abs(p.weights.U - 0.75) < 1e-9);
  assert.deepEqual(deckProfile(wuDeck(), cards, { threshold: 4 }).colors, ['U']);
});

test('suggested flags spot pools, missing lands and missing key cards', () => {
  const pool = [['White Guy', 20], ['Blue Spell', 25]];
  assert.equal(suggestFlags(pool, [], cards).built, false);
  const noLands = [['White Guy', 23]];
  const f = suggestFlags(noLands, [], cards, 'Ornithopter');
  assert.equal(f.built, true);
  assert.equal(f.lands_known, false);
  assert.equal(f.key_known, false);
  assert.deepEqual(suggestFlags(wDeck().main, [], cards, 'Ornithopter'), { built: true, lands_known: true, key_known: true });
});

function sampleEvent() {
  const a = wDeck();
  const b = wuDeck();
  const c = bDeck();
  const d = seat('Di', [['White Guy', 40]], { built: false });
  return {
    id: 1, name: 'Night 1', event_date: '2026-11-01', rounds: 2,
    seats: [a, b, c, d],
    matches: [match(1, a, c, 2, 0), match(1, b, d, 2, 1), match(2, a, b, 2, 1), match(2, c, d, 0, 2)],
  };
}

test('records: trophies, data quality, unbuilt seats keep records but no profile', () => {
  const event = sampleEvent();
  const r = buildRecords([event], cards, { threshold: 2 });
  assert.equal(r.quality.seats, 4);
  assert.equal(r.quality.poolOnly, 1);
  assert.equal(r.matches.length, 4);
  const ann = r.decks.find((d) => d.seat.player === 'Ann');
  assert.equal(ann.trophy, true);
  assert.equal(r.decks.filter((d) => d.trophy).length, 1);
  assert.equal(r.decks.find((d) => d.seat.player === 'Di').profile, null);
});

test('color win rates: deck mode, weighted mode and mirrors left out', () => {
  const r = buildRecords([sampleEvent()], cards, { threshold: 2 });
  const plain = colorWinRates(r);
  // White: Ann 2-0, Bo 1-1 => 3 of 4
  assert.equal(plain.W.n, 4);
  assert.equal(plain.W.score, 3);
  assert.equal(plain.B.rate, 0);
  const noMirror = colorWinRates(r, { excludeMirrors: true });
  // Ann vs Bo shares white: out of white; Bo vs Di has no known colors: out entirely
  assert.equal(noMirror.W.n, 1);
  assert.equal(noMirror.U.n, 1);
  assert.equal(noMirror.U.score, 0);
  const weighted = colorWinRates(r, { mode: 'weighted' });
  assert.ok(weighted.W.n < plain.W.n);
  assert.ok(Math.abs(weighted.U.n - 1.5) < 1e-9);
});

test('matchups, groupings, card stats and top lists', () => {
  const event = sampleEvent();
  const r = buildRecords([event], cards, { threshold: 2, keyCard: 'Ornithopter' });
  const grid = colorMatchups(r);
  assert.equal(grid.W.B.n, 1);
  assert.equal(grid.W.B.rate, 1);
  assert.equal(grid.B.W.rate, 0);
  assert.equal(grid.W.W.n, 0);

  const byColors = recordBy(r, (d) => d.profile.nColors);
  assert.deepEqual(byColors.map((g) => g.key), [1, 2]);
  const byKey = recordBy(r, (d) => (d.seat.key_known ? d.profile.keyCount : null));
  assert.equal(byKey.length, 3);

  const rows = cardStats(r);
  const white = rows.find((x) => x.name === 'White Guy');
  assert.equal(white.decks, 2);
  assert.equal(white.trophies.length, 1);
  assert.equal(white.n, 4);
  assert.equal(rows.find((x) => x.name === 'Black Spell').rate, 0);
  assert.equal(topCards(rows, { minDecks: 2, count: 1 })[0].name, 'White Guy');
  assert.equal(topCards(rows, { minDecks: 1, count: 1, worst: true })[0].name, 'Black Spell');

  assert.ok(rows.some((x) => x.name === 'Plains'));
  assert.ok(!cardStats(r, { cards }).some((x) => x.name === 'Plains'));
  const avg = cardAverageByColor(rows, cards);
  assert.ok(avg.W > 0.5);
  assert.equal(avg.R, null);
});

test('sideboard rate and pick positions', () => {
  const s = seat('Ed', [['White Guy', 1], ['Plains', 16]], { side: [['Blue Spell', 1]], picks: ['White Guy', 'Blue Spell'] });
  const s2 = seat('Fa', [['Blue Spell', 1]], { picks: ['Blue Spell'] });
  const r = buildRecords([{ id: 2, rounds: 0, seats: [s, s2], matches: [] }], cards);
  const rows = cardStats(r);
  const blue = rows.find((x) => x.name === 'Blue Spell');
  assert.equal(blue.mainRate, 0.5);
  assert.equal(blue.avgPick, 1.5);
  assert.equal(blue.firstPicks, 1);
});

test('player ratings follow results across events', () => {
  const e1 = sampleEvent();
  const ratings = playerRatings([e1]);
  assert.equal(ratings[0].name, 'Ann');
  assert.ok(ratings[0].rating > 1500);
  assert.equal(ratings[0].trophies, 1);
  assert.equal(ratings.at(-1).name, 'Cy');
});

test('key card per event is complete only when every seat is readable', () => {
  const event = sampleEvent();
  const r = buildRecords([event], cards);
  const [row] = keyCardByEvent(r, 'Ornithopter');
  assert.equal(row.complete, false);
  assert.equal(row.main, 30);
  assert.equal(row.zeroSide, 3);
});

test('event filter by date and selection', () => {
  const events = [{ id: 1, event_date: '2026-01-01' }, { id: 2, event_date: '2026-06-01' }];
  assert.deepEqual(filterEvents(events, { since: '2026-03-01' }).map((e) => e.id), [2]);
  assert.deepEqual(filterEvents(events, { ids: new Set([1]) }).map((e) => e.id), [1]);
});
