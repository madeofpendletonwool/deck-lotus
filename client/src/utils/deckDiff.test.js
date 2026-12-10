import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groupSessions, diffLists, listShape } from './deckDiff.js';

const card = (name, over = {}) => ({ name, quantity: 1, board_type: 'mainboard', type_line: 'Instant', cmc: 2, mana_cost: '{1}{U}', colors: 'U', price: 1, ...over });
const island = (q) => card('Island', { quantity: q, type_line: 'Basic Land — Island', cmc: 0, mana_cost: '', colors: '', price: 0.1 });
const mountain = (q) => card('Mountain', { quantity: q, type_line: 'Basic Land — Mountain', cmc: 0, mana_cost: '', colors: '', price: 0.1 });

test('changes group into sessions by gaps, netting adds and cuts', () => {
  const changes = [
    { id: 1, action: 'add', card_name: 'Opt', quantity: 4, board_type: 'mainboard', created_at: '2026-11-01 10:00:00' },
    { id: 2, action: 'add', card_name: 'Shock', quantity: 2, board_type: 'mainboard', created_at: '2026-11-01 10:20:00' },
    { id: 3, action: 'remove', card_name: 'Shock', quantity: 2, board_type: 'mainboard', created_at: '2026-11-01 10:40:00' },
    { id: 4, action: 'remove', card_name: 'Opt', quantity: 1, board_type: 'mainboard', created_at: '2026-11-01 11:30:00' },
    // Next day: a new session
    { id: 5, action: 'add', card_name: 'Duress', quantity: 2, board_type: 'sideboard', created_at: '2026-11-02 09:00:00' },
  ];
  const sessions = groupSessions(changes);
  assert.equal(sessions.length, 2);
  const [newest, first] = sessions;
  assert.equal(newest.firstId, 5);
  assert.deepEqual(newest.net.map((r) => [r.name, r.board, r.delta]), [['Duress', 'sideboard', 2]]);
  // Shock came and went; Opt is +4 −1
  assert.equal(first.count, 4);
  assert.deepEqual(first.net.map((r) => [r.name, r.delta]), [['Opt', 3]]);
  assert.equal(first.added, 3);
  assert.equal(first.removed, 0);
  assert.equal(first.lastId, 4);
  // A tighter gap splits the first sitting
  assert.equal(groupSessions(changes, { gapMinutes: 30 }).length, 3);
});

test('list shape counts curve, colors, lands and price', () => {
  const s = listShape([card('Opt', { quantity: 4, cmc: 1 }), card('Bolt', { quantity: 2, cmc: 1, colors: 'R', price: 2 }), island(10), card('Side', { board_type: 'sideboard' })]);
  assert.equal(s.count, 16);
  assert.equal(s.lands, 10);
  assert.equal(s.curve['1'], 6);
  assert.equal(s.colors.U, 4);
  assert.equal(s.colors.R, 2);
  assert.ok(Math.abs(s.price - (4 + 4 + 1)) < 1e-9);
});

test('diff lists adds and cuts by type, with curve, price and mana base changes', () => {
  const before = [card('Opt', { quantity: 4, cmc: 1 }), card('Counterspell', { quantity: 4, mana_cost: '{U}{U}' }), island(16), card('Negate', { board_type: 'sideboard', quantity: 2 })];
  const after = [
    card('Opt', { quantity: 2, cmc: 1 }),
    card('Counterspell', { quantity: 4, mana_cost: '{U}{U}' }),
    card('Lightning Bolt', { quantity: 4, cmc: 1, mana_cost: '{R}', colors: 'R', type_line: 'Instant', price: 1.5 }),
    card('Goblin Guide', { quantity: 2, cmc: 1, mana_cost: '{R}', colors: 'R', type_line: 'Creature — Goblin Scout', price: 3 }),
    island(10), mountain(6),
    card('Negate', { board_type: 'sideboard', quantity: 3 }),
  ];
  const d = diffLists(before, after);
  assert.equal(d.added, 12); // 4 Bolt + 2 Guide + 6 Mountain
  assert.equal(d.cut, 8); // 2 Opt + 6 Island
  assert.deepEqual(d.byType.map((g) => g.type), ['Creature', 'Instant', 'Land']);
  const instants = d.byType.find((g) => g.type === 'Instant');
  assert.deepEqual(instants.adds.map((r) => [r.name, r.quantity]), [['Lightning Bolt', 4]]);
  assert.deepEqual(instants.cuts.map((r) => [r.name, r.quantity]), [['Opt', 2]]);
  assert.deepEqual(d.sideboard.adds.map((r) => [r.name, r.quantity]), [['Negate', 1]]);
  assert.equal(d.from.curve['1'], 4);
  assert.equal(d.to.curve['1'], 8);
  assert.equal(d.to.colors.R, 6);
  // Price: +4×1.5 +2×3 +6×0.1 +1 Negate; −2×1 −6×0.1
  assert.ok(Math.abs(d.priceAdded - (6 + 6 + 0.6 + 1)) < 1e-9);
  assert.ok(Math.abs(d.priceCut - (2 + 0.6)) < 1e-9);
  // Mana: blue sources drop from 16 to 10, red goes from 0 to 6
  const blue = d.mana.colors.find((c) => c.color === 'U');
  const red = d.mana.colors.find((c) => c.color === 'R');
  assert.deepEqual([blue.from, blue.to], [16, 10]);
  assert.deepEqual([red.from, red.to], [0, 6]);
  assert.deepEqual(d.mana.lands, { from: 16, to: 16 });
  assert.equal(d.same, false);
  assert.equal(diffLists(before, before).same, true);
});

test('commander changes and case-insensitive names', () => {
  const d = diffLists(
    [card('Atraxa', { is_commander: 1, type_line: 'Legendary Creature' })],
    [card('atraxa', { is_commander: 0, type_line: 'Legendary Creature' }), card('Tymna', { is_commander: 1, type_line: 'Legendary Creature' })],
    { manaBase: false },
  );
  assert.deepEqual(d.adds.map((r) => r.name), ['Tymna']);
  assert.deepEqual(d.cuts, []);
  assert.deepEqual(d.commanders, { from: ['Atraxa'], to: ['Tymna'] });
});
