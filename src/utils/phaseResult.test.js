import test from 'node:test';
import assert from 'node:assert/strict';
import { phaseResultToGame } from './phaseResult.js';

const NOW = Date.parse('2026-12-24T20:00:00Z');
const base = {
  type: 'game.finished', version: 1, id: '0b0f7c3e-1111-4222-8333-444455556666', result: 'loss',
  reasons: ['Conceded'], conceded: true, deck: 'Krenko', format: 'Commander', mode: 'ai', players: 4, seat: 3,
  turns: 9, total_turns: 33, mulligans: 1, started_at: '2026-12-24T19:00:00Z', ended_at: '2026-12-24T19:40:00Z', match: null,
  opponents: [
    { seat: 1, name: null, deck: 'Goblins', commanders: ['Atraxa, Praetors\' Voice'], is_ai: true, ai_difficulty: 'Hard', teammate: false },
    { seat: 2, name: 'x', deck: 'Elves', commanders: [], is_ai: true, ai_difficulty: 'Easy', teammate: false },
    { seat: 4, name: null, deck: null, commanders: [], is_ai: true, ai_difficulty: 'Hard', teammate: false },
  ],
};
const game = (over = {}) => phaseResultToGame({ ...base, ...over }, NOW);

test('a result becomes a play log entry', () => {
  const g = game();
  assert.equal(g.client_ref, `phase_${base.id}`);
  assert.equal(g.digital.source, 'phase');
  assert.deepEqual([g.result, g.players, g.seat, g.turns, g.mulligans, g.format], ['loss', 4, 3, 9, 1, 'Commander']);
  assert.deepEqual(g.tags, ['concede']);
  assert.equal(g.duration_seconds, 2400);
  assert.equal(g.played_at, '2026-12-24T19:40:00.000Z');
  assert.equal(g.digital.vs_ai, true);
  assert.equal(g.digital.ai_difficulty, 'Easy, Hard');
  assert.deepEqual(g.opponents.map((o) => [o.name, o.deck]), [['', "Atraxa, Praetors' Voice"], ['', 'Elves'], ['', '']]);
});

test('one person at the table makes it a game against people, and teammates are left out', () => {
  const [a, b] = base.opponents;
  assert.equal(game({ opponents: [a, { ...b, is_ai: false, name: 'Sam' }] }).digital.vs_ai, false);
  assert.equal(game({ opponents: [{ name: 'Sam', is_ai: null }] }).digital.vs_ai, null);
  assert.equal(game({ opponents: [] }).digital.vs_ai, null);
  const team = game({ opponents: [a, { ...b, name: 'Sam', is_ai: false, teammate: true }] });
  assert.equal(team.opponents.length, 1);
  assert.equal(team.digital.vs_ai, true);
});

test('games of a match are tied together', () => {
  const g = game({ id: 'abcdefgh-2', match: { id: 'abcdefgh', game_number: 2 } });
  assert.deepEqual([g.match_id, g.game_number], ['abcdefgh', 2]);
  assert.equal(game({ match: { id: 'no spaces', game_number: 2 } }).match_id, null);
});

test('nonsense is refused or dropped, never stored', () => {
  for (const over of [{ type: 'x' }, { version: 2 }, { id: 'short' }, { id: "'; DROP TABLE--" }, { result: 'won' }, { players: 1 }, { players: 99 }, { players: '2' }]) {
    assert.throws(() => game(over), (e) => e.statusCode === 422);
  }
  for (const body of [null, [], 'x', 3]) assert.throws(() => phaseResultToGame(body), (e) => e.statusCode === 422);
  const g = game({
    seat: 9, turns: -4, mulligans: 1e9, tags: ['x'], reasons: ['constructor', 'Poison', {}], notes: 'hi', format: { a: 1 },
    opponents: [null, 7, { name: 'a'.repeat(500), deck: 'b'.repeat(500) }, ...Array(50).fill({ name: 'z' })],
  });
  assert.deepEqual([g.seat, g.turns, g.mulligans, g.tags, g.format, g.notes], [null, null, null, ['poison'], '', undefined]);
  assert.equal(g.opponents.length, 3);
  assert.equal(g.opponents[0].name.length, 60);
});

test('a wrong clock never puts a game in the future or gives it a silly length', () => {
  assert.equal(game({ ended_at: '2031-01-01T00:00:00Z' }).played_at, new Date(NOW).toISOString());
  assert.equal(game({ ended_at: 'yesterday' }).played_at, new Date(NOW).toISOString());
  assert.equal(game({ started_at: '2026-12-23T00:00:00Z' }).duration_seconds, null);
  assert.equal(game({ started_at: '2026-12-24T19:50:00Z' }).duration_seconds, null);
});
