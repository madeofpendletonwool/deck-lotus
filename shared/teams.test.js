import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanTournament, hasClock, newTournament, progress, scoreOf, winnerOf } from './tournament.js';
import { applyOp } from './tournamentOps.js';
import { describeChange } from './tournamentLog.js';
import { cleanHistory, historyOf, recordOf } from './tournamentHistory.js';
import {
  fillTeams, isReady, matchesOfPod, playerTable, podRound, podScore, podScores, podSeats, podWinner, seatOf, teamName, teamProblem, teamSummary, teamTable, withoutTeam,
} from './teams.js';

const OWNER = { role: 'owner' };
const as = (player) => ({ role: 'player', player });
const names = (n) => Array.from({ length: n }, (_, i) => `P${i + 1}`);
const run = (t, ...ops) => ops.reduce((acc, op) => applyOp(acc, op, OWNER), t);
const ids = (n) => { let next = n; return () => ++next; };
const setup = (n) => newTournament({ name: 'Night', players: names(n), format: 'team' });
/** Teams in the order of the names: 1 2 3 against 4 5 6, 7 8 9 against 10 11 12. */
const teamed = (n) => { const t = setup(n); return run(t, { type: 'teams', teams: fillTeams(t, t.players.map((p) => p.id), ids(50)) }); };
const started = (pods = 1) => run(teamed(6 * pods), { type: 'round', round: 1 });
const result = (m, score) => ({ type: 'result', round: m.round, a: m.seat_a, b: m.seat_b, score });
const WIN = [2, 0, 0]; const LOSS = [0, 2, 0]; const DRAW = [1, 1, 1];
/** Give the matches to play these scores, in order. */
const play = (t, ...scores) => run(t, ...t.matches.filter((m) => !m.reported).slice(0, scores.length).map((m, i) => result(m, scores[i])));
const all = (score, n = 9) => Array(n).fill(score);

test('the round robin: every number of pods, everybody meets each opponent once', () => {
  for (const pods of [1, 2, 3, 7, 21]) {
    const t = started(pods);
    assert.equal(t.matches.length, 9 * pods);
    for (let pod = 0; pod < pods; pod++) {
      const seats = podSeats(t, pod);
      assert.deepEqual(seats.map((id) => seatOf(t, id).team - 2 * pod), [0, 1, 0, 1, 0, 1], 'teams alternate');
      assert.deepEqual(seats.map((id) => seatOf(t, id).no), [1, 2, 3, 4, 5, 6]);
      const met = new Set(matchesOfPod(t, pod).map((m) => `${m.seat_a}:${m.seat_b}`));
      assert.equal(met.size, 9);
      for (const a of [0, 2, 4]) for (const b of [1, 3, 5]) assert.ok(met.has(`${seats[a]}:${seats[b]}`));
      const first = matchesOfPod(t, pod).filter((m) => m.round === 1).map((m) => Math.abs(seatOf(t, m.seat_a).no - seatOf(t, m.seat_b).no));
      assert.deepEqual(first, [3, 3, 3], 'round 1 is across the table');
    }
    for (const round of [1, 2, 3]) {
      const now = t.matches.filter((m) => m.round === round);
      assert.equal(new Set(now.flatMap((m) => [m.seat_a, m.seat_b])).size, 6 * pods, 'nobody plays twice in a round');
      assert.deepEqual(now.map((m) => m.table), Array.from({ length: 3 * pods }, (_, i) => i + 1));
      assert.deepEqual(now.map((m) => m.seat_a), t.matches.filter((m) => m.round === 1).map((m) => m.seat_a), 'the first team stays at its table');
    }
  }
});

test('who takes a pod: every way nine matches can go, at every moment', () => {
  const finals = {};
  // Each of the nine: not played, a win for either side, or a draw
  for (let code = 0; code < 4 ** 9; code++) {
    const n = [0, 0, 0, 0];
    for (let i = 0, c = code; i < 9; i++, c = Math.floor(c / 4)) n[c % 4]++;
    const [open, a, b, draws] = n;
    const now = podWinner([a, b], open);
    // Decided exactly when every way to go on ends the same
    const ends = new Set();
    for (let x = 0; x <= open; x++) for (let y = 0; x + y <= open; y++) ends.add(a + x > b + y ? 0 : a + x < b + y ? 1 : 'draw');
    assert.equal(now, ends.size === 1 ? [...ends][0] : null, `${a}-${b}, ${draws} draws, ${open} open`);
    if (a >= 5 || b >= 5) assert.equal(now, a >= 5 ? 0 : 1, 'five wins always take it');
    if (!draws && now != null) assert.ok(a >= 5 || b >= 5, 'and without draws nothing else does');
    if (!open) finals[`${Math.max(a, b)}-${Math.min(a, b)}-${draws}`] = now === 'draw' ? 'drawn' : 'won';
  }
  assert.deepEqual(Object.keys(finals).filter((k) => finals[k] === 'drawn').sort(), ['0-0-9', '1-1-7', '2-2-5', '3-3-3', '4-4-1']);
  assert.equal(Object.keys(finals).length, 30);
});

test('the same through results: the score, the end and the summary', () => {
  let t = play(started(), ...all(WIN, 4));
  assert.deepEqual([podScore(t, 0).wins, podScore(t, 0).winner, progress(t).current], [[4, 0], null, 2]);
  t = play(t, WIN);
  assert.deepEqual([podScore(t, 0).winner, podScore(t, 0).left, progress(t).canFinish], [0, 4, false], 'decided, and played on');
  assert.throws(() => run(t, { type: 'finish', round: 2 }), /still need a result/);
  t = play(t, ...all(LOSS, 4));
  assert.deepEqual([podScore(t, 0).wins, progress(t).canFinish], [[5, 4], true]);
  t = run(t, { type: 'finish', round: 3 });
  assert.deepEqual(teamSummary(t), { winner: 'Team A', stage: 'Drawn 5-4' });
  assert.equal(winnerOf(t), null);
  // A correction after the pod was decided turns it around
  const last = run(t, { type: 'reopen' });
  const turned = run(last, result(last.matches[0], LOSS));
  assert.equal(podScore(turned, 0).winner, 1);
  assert.equal(describeChange(last, turned, result(last.matches[0], LOSS), OWNER), 'Round 1, P1 against P5: 0-2 instead of 2-0. Team B takes the pod, 5-4');
  const level = play(started(), ...all(WIN, 4), ...all(LOSS, 4), DRAW);
  assert.deepEqual([podScore(level, 0).drawn, podScore(level, 0).winner, teamSummary(run(level, { type: 'finish', round: 3 }))], [true, null, { winner: null, stage: 'Drawn 4-4' }]);
  assert.deepEqual(teamTable(level).map((r) => [r.rank, r.result, r.podWon]), [[1, 'draw', 0.5], [1, 'draw', 0.5]]);
});

test('what keeps a team draft from starting', () => {
  const says = (t, pattern) => {
    assert.match(teamProblem(t), pattern);
    assert.throws(() => run(t, { type: 'round', round: 1 }), (e) => e.message === teamProblem(t));
  };
  says(setup(0), /Add 6 more players/);
  says(setup(5), /Add 1 more player\./);
  says(setup(6), /^6 players aren't in a team yet\. Put everybody in a team\.$/);
  says(teamed(7), /^P7 isn't in a team yet\. A pod is six players, so add 5 more or remove 1\.$/);
  says(teamed(8), /^P7 and P8 aren't in a team yet/);
  let t = run(teamed(6), { type: 'seat', player: 6, team: null });
  says(t, /^P6 isn't in a team yet\. Put everybody/);
  t = run(teamed(6), { type: 'add', players: [{ id: 7, name: 'P7' }] }, { type: 'remove', player: 6 }, { type: 'seat', player: 7, team: 99 });
  says(t, /^Team B has only two players\. Every team needs three\. Move someone/);
  t = teamed(9);
  t = run(t, { type: 'teams', teams: [...t.teams, { id: 90, name: '', seats: [[7], [8], [9]] }] });
  says(t, /^Team C has no team to play against\. A pod is six players, so add 3 more or remove 3\.$/);
  assert.equal(teamProblem(teamed(12)), null);
});

test('arranging teams', () => {
  let t = setup(8);
  const teams = fillTeams(t, [8, 7, 6, 5, 4, 3, 2, 1], ids(50));
  assert.deepEqual(teams.map((x) => x.seats.flat()), [[8, 7, 6], [5, 4, 3]], 'only whole pods');
  t = run(t, { type: 'teams', teams });
  assert.deepEqual(withoutTeam(t).map((p) => p.id), [1, 2]);
  const [A, B] = t.teams.map((x) => x.id);
  assert.throws(() => run(t, { type: 'seat', player: 1, team: A }), /Team A is full/);
  t = run(t, { type: 'seat', player: 1, swap: 8 });
  assert.deepEqual([t.teams[0].seats, withoutTeam(t).map((p) => p.id)], [[[1], [7], [6]], [2, 8]]);
  t = run(t, { type: 'seat', player: 1, swap: 3 });
  assert.deepEqual(t.teams.map((x) => x.seats.flat()), [[3, 7, 6], [5, 4, 1]]);
  t = run(t, { type: 'seat', player: 3, team: null }, { type: 'seat', player: 5, team: A }, { type: 'seat', player: 5, team: A });
  assert.deepEqual(t.teams.map((x) => x.seats.flat()), [[7, 6, 5], [4, 1]]);
  // Two places free in teams that are there, and nothing half made
  assert.deepEqual(fillTeams(t, withoutTeam(t).map((p) => p.id), ids(60)).map((x) => x.seats.flat()), [[7, 6, 5], [4, 1, 2]]);
  t = run(t, { type: 'team', team: B, name: ' Red  Dragons ' });
  assert.equal(teamName(t, 1), 'Red Dragons');
  assert.throws(() => run(t, { type: 'team', team: A, name: 'red dragons' }), /Another team/);
  assert.equal(run(t, { type: 'team', team: B, name: '' }).teams[1].name, 'Team B');
  // A name stays with its team when the order changes
  assert.deepEqual(run(t, { type: 'teams', teams: [...t.teams].reverse() }).teams.map((x) => x.name), ['Red Dragons', 'Team A']);
  // An empty team goes, and somebody swapping with a player who has moved is told
  t = run(t, { type: 'seat', player: 4, team: null }, { type: 'remove', player: 1 });
  assert.equal(t.teams.length, 1);
  assert.throws(() => run(t, { type: 'seat', player: 2, swap: 4 }), /P4 isn't in a team any more/);
  assert.equal(run(t, { type: 'settings', format: 'swiss' }).teams, null);
  assert.throws(() => run(newTournament({ players: names(6) }), { type: 'teams', teams }), /Only a team draft/);
});

test('late players, playoffs and more rounds are not for team drafts', () => {
  const t = started();
  const no = (op, pattern, from = t) => assert.throws(() => run(from, op), pattern, op.type);
  no({ type: 'add', players: [{ name: 'Zed' }] }, /can't take late players/);
  no({ type: 'playoff', round: 1, size: 2 }, /has no playoff/);
  no({ type: 'round', round: 2 }, /all its rounds from the start/);
  no({ type: 'round', round: 4, extra: true }, /all its rounds from the start/);
  no({ type: 'round', round: 1 }, /already started/);
  no({ type: 'settings', topCut: 4 }, /no playoff/);
  no({ type: 'settings', topCut: 4 }, /no playoff/, setup(6));
  no({ type: 'settings', rounds: 5 }, /same three rounds/, setup(6));
  no({ type: 'settings', acrossTable: true }, /same three rounds/, setup(6));
  no({ type: 'seat', player: 1, team: null }, /already started/);
  no({ type: 'teams', teams: [] }, /already started/);
  const swiss = run(newTournament({ players: names(6), topCut: 8, rounds: 5 }), { type: 'settings', format: 'team' });
  assert.deepEqual([swiss.topCut, swiss.rounds, swiss.acrossTable], [0, null, null]);
});

test('pods move on by themselves, and the clock follows the last one', () => {
  let t = started(2);
  assert.equal(hasClock(t), false);
  t = run(t, { type: 'settings', untimed: false }, { type: 'clock', action: 'start', round: 1 });
  assert.ok(hasClock(t) && t.timer.round === 1);
  t = run(t, ...matchesOfPod(t, 0).filter((m) => m.round < 3).map((m) => result(m, WIN)));
  assert.deepEqual([podRound(t, 0), podRound(t, 1), progress(t).current], [3, 1, 1]);
  assert.ok(t.timer.endsAt);
  const slow = matchesOfPod(t, 1);
  assert.ok(isReady(t, slow[0]) && !isReady(t, slow[3]));
  // Two are done with their first match, and meet in round 2 while the others play on
  const [m, n] = slow;
  t = run(t, result(m, WIN), result(n, WIN));
  assert.deepEqual(matchesOfPod(t, 1).filter((x) => isReady(t, x)).map((x) => [x.round, x.seat_a, x.seat_b]), [[1, 9, 10], [2, 7, 12]]);
  t = run(t, result(slow[2], LOSS));
  assert.deepEqual([progress(t).current, t.timer], [2, { endsAt: null, leftMs: null, round: null }], 'round 2 starts with a fresh clock');
});

test('a substitute takes the matches that are left, and results stay with who played them', () => {
  const [w, x, y] = [WIN, LOSS, WIN];
  let t = play(started(), w, x, y);
  const zed = { type: 'sub', player: 1, by: { id: 77, name: 'Zed' } };
  const after = run(t, zed);
  assert.deepEqual(after.matches.map((m) => m.seat_a), [1, 2, 3, 77, 2, 3, 77, 2, 3]);
  assert.deepEqual([after.teams[0].seats[0], podScore(after, 0).wins, scoreOf(after.matches[0])], [[1, 77], [2, 1], WIN]);
  assert.equal(describeChange(t, after, zed, OWNER), "Zed took P1's place in Team A");
  for (const [op, pattern] of [
    [zed, /Zed already took P1's place/], [{ ...zed, player: 2 }, /Already playing: Zed/], [{ ...zed, player: 2, by: { name: ' p4 ' } }, /Already playing: P4/],
    [{ ...zed, player: 4, by: { id: 1 } }, /P1 already played for Team A/], [{ ...zed, player: 2, by: { name: ' ' } }, /needs a name/], [{ type: 'drop', player: 1, dropped: true }, /Zed already took/],
  ]) assert.throws(() => run(after, op), pattern);
  // Taken back before Zed played: as it was, without Zed
  const undone = run(after, { type: 'sub', player: 77, by: { id: 1 } });
  assert.deepEqual(undone, t);
  // After Zed played, both keep what is theirs
  t = play(after, WIN, WIN, WIN);
  const back = run(t, { type: 'sub', player: 77, by: { id: 1 } });
  assert.deepEqual(back.matches.filter((m) => m.table === 1).map((m) => m.seat_a), [1, 77, 1]);
  assert.equal(describeChange(t, back, { type: 'sub', player: 77 }, OWNER), 'P1 is back in Team A, in place of Zed');
  const done = play(back, ...all(LOSS, 3));
  const row = (id) => { const r = playerTable(done).find((p) => p.id === id); return [r.wins, r.losses, r.holds, r.replacedBy]; };
  assert.deepEqual([row(1), row(77)], [[1, 1, true, null], [1, 0, false, 'P1']]);
  assert.deepEqual(playerTable(done).reduce((s, r) => s + r.wins, 0), 9);
  assert.throws(() => run(done, { type: 'sub', player: 2, by: { name: 'Late' } }), /no matches left/);
  // Each person's history holds their own matches, and the team's result
  const over = run(done, { type: 'finish', round: 3 });
  assert.deepEqual(historyOf(over, 77).matches.map((m) => [m.stage, m.opponent, m.result]), [['Round 2', done.players.find((p) => p.id === done.matches[3].seat_b).name, 'win']]);
  assert.deepEqual(historyOf(over, 77).team, { name: 'Team A', against: 'Team B', score: [5, 4], result: 'win' });
  assert.deepEqual([historyOf(over, 1).matches.length, historyOf(over, 4).team.result, historyOf(over, 4).team.score], [2, 'loss', [4, 5]]);
  const copy = historyOf(over, 4);
  assert.deepEqual(cleanHistory(JSON.parse(JSON.stringify(copy))), copy);
  assert.deepEqual(cleanHistory({ ...copy, team: { name: 7, score: 'x', result: 'maybe' } }).team, { name: '7', against: null, score: null, result: null });
  assert.equal(cleanHistory({ ...copy, team: 'x' }).team, null);
});

test('leaving without a substitute gives the rest to the opponents, until they are back', () => {
  let t = play(started(), WIN, WIN, WIN);
  const left = run(t, { type: 'drop', player: 1, dropped: true });
  assert.deepEqual([podScore(left, 0).wins, podScore(left, 0).left, scoreOf(left.matches[0])], [[3, 2], 4, WIN]);
  assert.deepEqual(historyOf(left, 1).matches.map((m) => m.result), ['win', 'left', 'left']);
  const rival = left.matches[3].seat_b;
  assert.deepEqual(historyOf(left, rival).matches.map((m) => m.result), ['loss', 'walkover', null]);
  assert.equal(recordOf(historyOf(left, rival).matches).win, 0, 'nobody played it');
  assert.throws(() => applyOp(left, { type: 'report', round: 2, opponent: 1, score: WIN }, as(rival)), /dropped out/);
  assert.deepEqual(run(left, { type: 'drop', player: 1, dropped: false }), t);
  // Both gone: a match nobody wins
  const both = run(left, { type: 'drop', player: rival, dropped: true });
  assert.deepEqual([podScore(both, 0).draws, podScore(both, 0).wins], [1, [4, 1]]);
  assert.ok(playerTable(both).every((r) => r.draws === 0));
  // A substitute is found after all, plays, and the opponents lose what they were given
  const saved = run(left, { type: 'sub', player: 1, by: { name: 'Zed' } });
  assert.deepEqual([podScore(saved, 0).wins, podScore(saved, 0).left], [[3, 0], 6]);
  // and taken back, it is as before: nobody is playing for them
  assert.deepEqual(run(saved, { type: 'sub', player: saved.players.at(-1).id, by: { id: 1 } }), left);
  // A result of its own counts instead, whoever left
  assert.deepEqual(podScore(run(left, result(left.matches[3], WIN)), 0).wins, [4, 1]);
  // Someone leaving can decide a pod
  t = play(t, WIN);
  const op = { type: 'drop', player: t.matches[5].seat_b, dropped: true };
  assert.match(describeChange(t, run(t, op), op, OWNER), /left without a substitute\. Team A takes the pod, \d-0$/);
  t = run(play(left, ...all(WIN, 6)), { type: 'finish', round: 3 });
  assert.throws(() => run(t, { type: 'drop', player: 1, dropped: false }), /Reopen it first/);
});

test('a result that arrives after the substitution belongs to who played it', () => {
  const t = run(started(), { type: 'sub', player: 1, by: { id: 77, name: 'Zed' } });
  const rival = t.matches[0].seat_b;
  const byStaff = run(t, { type: 'result', round: 1, a: rival, b: 1, score: LOSS, was: null, saw: null });
  assert.deepEqual([byStaff.matches[0].seat_a, scoreOf(byStaff.matches[0]), byStaff.matches[3].seat_a], [1, WIN, 77]);
  assert.equal(describeChange(t, byStaff, { type: 'result', round: 1, a: rival, b: 1 }, OWNER), 'Round 1, P1 against P5: 2-0');
  const byPhone = applyOp(t, { type: 'report', round: 1, opponent: rival, score: WIN }, as(1));
  assert.deepEqual([byPhone.matches[0].seat_a, byPhone.matches[0].by], [1, 'a']);
  // But not once Zed has played it
  const played = run(t, result(t.matches[0], LOSS));
  assert.throws(() => run(played, { type: 'result', round: 1, a: 1, b: rival, score: WIN }), /not in the pairings/);
  assert.throws(() => run(t, { type: 'result', round: 1, a: 1, b: 4, score: WIN }), /not in the pairings/);
});

test('players report their own matches; a contradiction keeps the pod open', () => {
  let t = play(started(), ...all(WIN, 4));
  const m = t.matches[4];
  const says = (player, x, score) => { t = applyOp(t, { type: 'report', round: x.round, opponent: x.seat_a === player ? x.seat_b : x.seat_a, score }, as(player)); };
  says(m.seat_a, m, WIN);
  assert.equal(podScore(t, 0).winner, 0);
  says(m.seat_b, m, WIN);
  assert.deepEqual([podScore(t, 0).winner, podScore(t, 0).disputed, progress(t).canFinish], [null, 1, false]);
  assert.equal(teamSummary(t).stage, 'Team A 4, Team B 0');
  // They play on meanwhile, and nobody can go back on a report after their next match
  const next = t.matches.find((x) => x.round === 3 && x.seat_a === m.seat_a);
  assert.ok(isReady(t, next) || t.matches.some((x) => x.round === 2 && !x.reported));
  says(m.seat_a, next, WIN);
  assert.throws(() => says(m.seat_a, m, LOSS), /Round 2 is over/);
  says(m.seat_b, m, LOSS);
  assert.equal(t.matches[4].by, 'both');
  assert.throws(() => says(1, m, WIN), /not in the pairings/);
  assert.throws(() => says(m.seat_a, { ...m, round: 7 }, WIN), /not in the pairings/);
});

test('starting: teams the room was told stand, and it can be taken back', () => {
  const t = teamed(6);
  // Another device added someone and moved a player since
  const now = run(t, { type: 'add', players: [{ id: 9, name: 'New' }] }, { type: 'seat', player: 1, swap: 4 });
  assert.throws(() => run(now, { type: 'round', round: 1 }), /New isn't in a team/);
  const told = run(now, { type: 'round', round: 1, teams: t.teams });
  assert.deepEqual([told.teams, told.matches], [t.teams, run(t, { type: 'round', round: 1 }).matches]);
  assert.deepEqual(withoutTeam(told).map((p) => p.name), ['New']);
  assert.throws(() => run(told, { type: 'drop', player: 9, dropped: true }), /isn't in a team/);
  assert.equal(run(told, { type: 'sub', player: 2, by: { name: 'new' } }).teams[0].seats[1].at(-1), 9);
  assert.equal(applyOp(told, { type: 'remove', player: 9 }, { role: 'judge' }).players.length, 6);
  assert.throws(() => run(told, { type: 'remove', player: 1 }), /already started/);
  assert.throws(() => run(now, { type: 'round', round: 1, teams: [{ id: 1, seats: [[1], [2]] }] }), /isn't in a team/);
  const back = run(told, { type: 'undo', round: 1 });
  assert.deepEqual([back.phase, back.matches, back.teams], ['setup', [], t.teams]);
  assert.throws(() => run(play(told, WIN), { type: 'undo', round: 1 }), /results already/);
});

test('whatever is stored comes out playable', () => {
  const t = run(play(started(2), WIN, LOSS, DRAW), { type: 'sub', player: 1, by: { id: 77, name: 'Zed' } });
  assert.deepEqual(cleanTournament(JSON.parse(JSON.stringify(t))), t);
  assert.deepEqual(cleanTournament({ ...t, matches: [] }).matches.length, 18, 'missing matches are there again');
  const junk = cleanTournament({ ...t, matches: [...t.matches, { round: 1, seat_a: 1, seat_b: 7, reported: true, wins_a: 2 }, { round: 9, seat_a: 1, seat_b: 4, reported: true }] });
  assert.deepEqual(junk, t);
  for (const teams of [undefined, 'x', [], [{ id: 1 }], t.teams.slice(0, 1), [...t.teams, t.teams[0]].slice(1), [{ id: 1, seats: [[1], [1], [1]] }, { id: 2, seats: [[1], [4], [5]] }], [null, { id: 'x', seats: [[1]] }]]) {
    const c = cleanTournament({ ...t, teams });
    assert.ok(c.phase === 'setup' ? !c.matches.length : c.teams.length % 2 === 0 && c.matches.length === 4.5 * c.teams.length, JSON.stringify(teams));
    assert.equal(new Set(c.teams.flatMap((x) => x.seats.flat())).size, c.teams.flatMap((x) => x.seats.flat()).length, 'nobody twice');
  }
  assert.equal(cleanTournament({ format: 'swiss', teams: t.teams }).teams, null);
  const again = newTournament({ players: ['X', 'Y', 'Z'], format: 'team', teams: [{ name: 'Reds', players: ['Y', 'X'] }] });
  assert.deepEqual(again.teams, [{ id: 1, name: 'Reds', seats: [[2], [1]] }]);
});

test('standings over several pods: pods, then match wins, then game wins', () => {
  let t = started(3);
  const scores = [[...all([2, 1, 0], 5), ...all(LOSS, 4)], [...all(WIN, 5), ...all(LOSS, 4)], [...all(WIN, 4), ...all(LOSS, 4), DRAW]];
  t = run(t, ...scores.flatMap((s, pod) => matchesOfPod(t, pod).map((m, i) => result(m, s[i]))));
  assert.deepEqual(teamTable(t).map((r) => [teamName(t, r.team), r.result, r.wins]), [['Team C', 'win', 5], ['Team A', 'win', 5], ['Team E', 'draw', 4], ['Team F', 'draw', 4], ['Team B', 'loss', 4], ['Team D', 'loss', 4]]);
  assert.deepEqual(teamTable(t).map((r) => r.rank), [1, 2, 3, 3, 5, 6]);
  assert.deepEqual(podScores(t).map((s) => s.winner), [0, 2, null]);
  t = run(t, { type: 'finish', round: 3 });
  assert.deepEqual(teamSummary(t), { winner: null, stage: 'Pod winners: Team A, Team C' });
});
