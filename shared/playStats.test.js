import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recordOf, deckPlayStats, leaderboard, playgroup, versionVerdict, parOf, ordinal, groupBy, parseTime, gameLength, matchRecord, durationLabel, gamesOfKind, digitalOpponent } from './playStats.js';

const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} ≈ ${b}`);

const game = (over) => ({
  deck_id: 1, version_id: null, played_at: '2026-11-01 20:00:00', format: 'commander', result: 'win', players: 4,
  seat: 1, opponents: [], mulligans: null, turns: null, tags: [], mvp_cards: [], weak_cards: [], ...over,
});

test('par is the chance of winning by luck', () => {
  assert.equal(parOf(2), 0.5);
  assert.equal(parOf(4), 0.25);
  assert.equal(parOf(undefined), 0.5);
  const r = recordOf([game({ players: 4 }), game({ players: 2, result: 'loss' })]);
  close(r.par, (0.25 + 0.5) / 2);
  assert.equal(r.rate, 0.5);
});

test('deck stats match a hand count', () => {
  const versions = [{ id: 20, name: 'New', created_at: '2026-11-10' }, { id: 10, name: 'Old', created_at: '2026-10-01' }];
  const games = [
    // Old version: 1 win in 4 (4-player pods)
    game({ version_id: 10, result: 'win', seat: 1, mulligans: 0, turns: 9, tags: ['combo'], mvp_cards: ['Sol Ring'],
      opponents: [{ name: 'Ana', deck: 'Atraxa, Praetors\' Voice', colors: 'WUBG' }, { name: 'Ben', deck: 'Krenko, Mob Boss', colors: 'R' }] }),
    game({ version_id: 10, result: 'loss', seat: 2, mulligans: 1, turns: 7, tags: ['combat'], weak_cards: ['Cultivate'],
      opponents: [{ name: 'Ana', deck: 'atraxa, praetors\' voice', colors: 'WUBG' }] }),
    game({ version_id: 10, result: 'loss', seat: 3, mulligans: 0, opponents: [{ name: 'Ben', deck: 'Krenko, Mob Boss', colors: 'R' }] }),
    game({ version_id: 10, result: 'loss', seat: 4, mulligans: 2 }),
    // New version: 2 wins, 1 draw in 3
    game({ version_id: 20, result: 'win', seat: 1, mulligans: 0, turns: 11, mvp_cards: ['Sol Ring', 'Rhystic Study'], opponents: [{ name: 'ana', deck: 'Atraxa, Praetors\' Voice', colors: 'WUBG' }] }),
    game({ version_id: 20, result: 'win', seat: 2, mulligans: 1, mvp_cards: ['sol ring'] }),
    game({ version_id: 20, result: 'draw', seat: 1, players: 2 }),
    // Not tied to a saved version
    game({ version_id: null, result: 'loss', seat: null, players: 2 }),
  ];
  const s = deckPlayStats(games, versions);
  assert.equal(s.games, 8);
  // 3 wins + 0.5 draw out of 8
  close(s.overall.rate, 3.5 / 8);
  assert.equal(s.overall.wins, 3);
  assert.equal(s.overall.losses, 4);
  assert.equal(s.overall.draws, 1);
  // par: six 4-player games (0.25) and two 2-player games (0.5)
  close(s.overall.par, (6 * 0.25 + 2 * 0.5) / 8);

  // Versions newest first, unsaved last
  assert.deepEqual(s.byVersion.map((v) => [v.label, v.games]), [['New', 3], ['Old', 4], ['No saved version', 1]]);
  close(s.byVersion[0].rate, 2.5 / 3);
  close(s.byVersion[1].rate, 1 / 4);
  assert.equal(s.verdict.direction, 'better');
  assert.equal(s.verdict.thin, true);

  // Turn order: seat 1 went 2 wins and a draw in 3
  const seat1 = s.bySeat.find((r) => r.key === 1);
  assert.equal(seat1.games, 3);
  close(seat1.rate, 2.5 / 3);
  assert.equal(s.bySeat[0].label, '1st');
  assert.deepEqual(s.byPlayers.map((r) => [r.key, r.games]), [[2, 2], [4, 6]]);

  // Opponent decks match case-insensitively; a game counts once per opponent deck
  const atraxa = s.byOpponent.find((r) => r.label.startsWith('Atraxa'));
  assert.equal(atraxa.games, 3);
  close(atraxa.rate, 2 / 3);
  const krenko = s.byOpponent.find((r) => r.label.startsWith('Krenko'));
  assert.equal(krenko.games, 2);
  close(krenko.rate, 1 / 2);
  // Colors: a game counts once per color across opponents
  assert.equal(s.byColor.find((r) => r.key === 'R').games, 2);
  assert.equal(s.byColor.find((r) => r.key === 'W').games, 3);
  assert.deepEqual(s.byColor.map((r) => r.key), ['W', 'U', 'B', 'R', 'G']);

  // Mulligans: the count is known in 6 games, and 3 of them had one
  assert.equal(s.mulligan.known, 6);
  assert.equal(s.mulligan.mulliganed, 3);
  close(s.mulligan.rate, 0.5);
  close(s.mulligan.after.rate, 1 / 3); // 1 win (new version, mull 1) out of 3
  close(s.mulligan.without.rate, 2 / 3); // 2 wins of 3

  // MVP tally de-duplicates names case-insensitively
  assert.deepEqual(s.mvp[0], { name: 'Sol Ring', count: 3, wins: 3 });
  assert.equal(s.weak[0].name, 'Cultivate');
  close(s.turns.win, 10);
  assert.equal(s.turns.loss, 7);
  assert.deepEqual(s.winTags, [{ tag: 'combo', count: 1 }]);
  assert.deepEqual(s.lossTags, [{ tag: 'combat', count: 1 }]);
});

test('version verdict needs two versions with games, and calls a lean a lean', () => {
  assert.equal(versionVerdict([]), null);
  const v = (id, wins, losses) => ({ id, games: wins + losses, ...recordOf([...Array(wins)].map(() => game({ players: 2 })).concat([...Array(losses)].map(() => game({ players: 2, result: 'loss' })))) });
  const lean = versionVerdict([v(2, 6, 4), v(1, 5, 5)]);
  assert.equal(lean.direction, 'better');
  assert.equal(lean.clear, false);
  const clear = versionVerdict([v(2, 28, 2), v(1, 5, 25)]);
  assert.equal(clear.clear, true);
});

test('leaderboard flags decks not played in 60 days', () => {
  const now = new Date('2026-12-03T12:00:00Z');
  const decks = [{ id: 1, name: 'Fresh' }, { id: 2, name: 'Dusty' }, { id: 3, name: 'Never' }];
  const games = [
    game({ deck_id: 1, played_at: '2026-12-01 10:00:00' }),
    game({ deck_id: 1, played_at: '2026-11-20 10:00:00', result: 'loss' }),
    game({ deck_id: 2, played_at: '2026-09-01 10:00:00' }),
  ];
  const rows = leaderboard(decks, games, { now });
  const [fresh, dusty, never] = rows;
  assert.equal(fresh.games, 2);
  assert.equal(fresh.rate, 0.5);
  assert.equal(fresh.daysSince, 2);
  assert.equal(fresh.dusty, false);
  assert.equal(dusty.dusty, true);
  assert.equal(dusty.daysSince, 93);
  assert.equal(never.unlogged, true);
  assert.equal(never.dusty, false);
});

test('playgroup counts each person once per game, with the decks they brought', () => {
  const games = [
    game({ result: 'win', played_at: '2026-11-01 20:00:00', opponents: [{ name: 'Ana', deck: 'Atraxa' }, { name: 'Ben', deck: 'Krenko' }] }),
    game({ result: 'loss', played_at: '2026-11-08 20:00:00', opponents: [{ name: 'ana', deck: 'Atraxa' }, { name: 'Ana', deck: 'Atraxa' }] }),
    game({ result: 'loss', played_at: '2026-11-15 20:00:00', opponents: [{ name: 'Ana', deck: 'Yuriko' }] }),
  ];
  const [ana, ben] = playgroup(games);
  assert.equal(ana.name, 'Ana');
  assert.equal(ana.games, 3);
  close(ana.rate, 1 / 3);
  assert.deepEqual(ana.decks.map((d) => [d.name, d.count]), [['Atraxa', 2], ['Yuriko', 1]]);
  assert.equal(ana.lastMet.toISOString(), '2026-11-15T20:00:00.000Z');
  assert.equal(ben.games, 1);
});

test('helpers', () => {
  assert.deepEqual([1, 2, 3, 4, 11, 12, 21, 22].map(ordinal), ['1st', '2nd', '3rd', '4th', '11th', '12th', '21st', '22nd']);
  assert.equal(parseTime('2026-11-01').toISOString(), '2026-11-01T00:00:00.000Z');
  assert.equal(parseTime('garbage'), null);
  const rows = groupBy([game({ format: 'a' }), game({ format: 'a' }), game({ format: null })], (g) => g.format);
  assert.deepEqual(rows.map((r) => [r.key, r.games]), [['a', 2]]);
});

test('game length and best-of-three matches from counter games', () => {
  const games = [
    game({ result: 'win', duration_seconds: 1800, source: 'counter', match_id: 'm1', game_number: 1 }),
    game({ result: 'loss', duration_seconds: 2400, source: 'counter', match_id: 'm1', game_number: 2 }),
    game({ result: 'win', duration_seconds: 1200, source: 'counter', match_id: 'm1', game_number: 3 }),
    game({ result: 'loss', source: 'counter', match_id: 'm2', game_number: 1 }),
    game({ result: 'loss', match_id: 'm2', game_number: 2 }),
    game({ result: 'win', match_id: 'm3' }),
    game({ result: 'draw', duration_seconds: 0 }),
  ];
  const len = gameLength(games);
  assert.equal(len.games, 3);
  assert.equal(len.avg, 1800);
  assert.equal(len.win, 1500);
  assert.equal(len.loss, 2400);
  assert.deepEqual(matchRecord(games), { matches: 3, won: 1, lost: 1, unfinished: 1, games: 6 });
  assert.equal(durationLabel(1800), '30 min');
  assert.equal(durationLabel(3900), '1 h 5 min');
  assert.equal(durationLabel(null), '–');
  assert.equal(durationLabel(7), '<1 min');
  const s = deckPlayStats(games);
  assert.equal(s.fromCounter, 4);
  assert.equal(s.length.avg, 1800);
  assert.equal(s.matches.won, 1);
  assert.equal(gameLength([]).avg, null);
});

test('digital games stay out of the paper record unless asked for', () => {
  const paper = game({ result: 'win' });
  const counter = game({ result: 'win', source: 'counter' });
  const ai = game({ result: 'loss', source: 'phase', vs_ai: true, ai_difficulty: 'Hard' });
  const people = game({ result: 'loss', source: 'phase', vs_ai: false });
  const unknown = game({ result: 'draw', source: 'phase', vs_ai: null });
  const all = [paper, counter, ai, people, unknown];
  assert.deepEqual(gamesOfKind(all), [paper, counter]);
  assert.deepEqual(gamesOfKind(all, 'digital'), [ai, people, unknown]);
  assert.equal(gamesOfKind(all, 'all').length, 5);
  assert.deepEqual(all.map(digitalOpponent), ['', '', 'AI, Hard', 'Online', '']);
  assert.deepEqual(deckPlayStats(all).byDigital.map((r) => [r.key, r.games]), [['AI, Hard', 1], ['Online', 1]]);
});
