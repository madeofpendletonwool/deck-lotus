/**
 * Everything that can happen to a tournament, as small named operations. The browser applies one at
 * once and queues it; the server applies it to the latest stored tournament in a transaction, so two
 * people entering results don't undo each other. Both run the code here.
 *
 * op:    { id, type, ...fields }  The id makes a resend harmless (tournamentService.js).
 * actor: { role: 'owner' | 'co' | 'judge' } or { role: 'player', player: <player id> }. The server works
 *        out who is acting; `roles` below says what each role may do. A new role is added to those lists.
 *        'co' is a co-organizer. A judge runs the rounds, but doesn't decide what the tournament is.
 *
 * An operation that no longer makes sense throws an Error with a message for people. Operations say
 * what they were based on (the round, the opponent, the score on screen), because they can arrive
 * late from a device that was offline.
 */
import {
  MAX_PLAYERS, MAX_ROUNDS, RESULTS, SHORT_RESULTS, TOP_CUTS, adjustTimer, cleanTournament, inBracket, matchName,
  pauseTimer, progress, qualifiers, resetTimer, roundsOf, sameScore, scoreOf, setResult, startPlayoff, startRound,
  startTimer, undoRound,
} from './tournament.js';
import {
  TEAM_SIZE, asPlayed, canPlay, canStillReport, changeSeat, cleanTeams, holderOf, isTeam, seatOf, teamName, teamProblem, withoutTeam,
} from './teams.js';

/** Who organizes the tournament, and who may run its rounds. */
export const HOST = ['owner', 'co'];
const STAFF = [...HOST, 'judge'];
const PLAYER = ['player'];

/** Repeatable random numbers, so the same seed and standings give the same pairings everywhere. */
export function seededRandom(seed) {
  let s = Number(seed) >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let x = Math.imul(s ^ (s >>> 15), 1 | s);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

const nameKey = (v) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, 40).toLowerCase();

function inTeams(t) {
  if (!isTeam(t)) throw new Error('Only a team draft has teams');
}
function inSetup(t) {
  if (t.phase !== 'setup') throw new Error('The tournament has already started');
}
function playerOf(t, id) {
  const player = t.players.find((p) => p.id === Number(id));
  if (!player) throw new Error('That player is no longer in the tournament');
  return player;
}
const withPlayer = (t, id, changes) => {
  playerOf(t, id);
  return { ...t, players: t.players.map((p) => (p.id === Number(id) ? { ...p, ...changes } : p)) };
};

/** The match an operation is about. Pairings can be undone and made again, so both players must fit. */
function matchOf(t, round, a, b) {
  const m = t.matches.find((x) => x.round === Number(round) && x.seat_b != null
    && [x.seat_a, x.seat_b].includes(Number(a)) && [x.seat_a, x.seat_b].includes(Number(b)));
  if (!m || Number(a) === Number(b)) throw new Error('That match is not in the pairings any more');
  return m;
}
const isScore = (s) => Array.isArray(s) && s.length === 3 && s.every((n) => Number.isInteger(n) && n >= 0 && n <= 9);
const needsWinner = (t, m, score) => {
  if (score && inBracket(t, m.round) && score[0] === score[1]) throw new Error('This match needs a winner, so it can\'t be a draw');
};

/** The pairings the room was told, as startRound takes them, or null if they can't be used. */
function announcedPairs(t, pairs) {
  if (!Array.isArray(pairs) || !pairs.length) return null;
  const known = new Set(t.players.map((p) => p.id));
  const used = new Set();
  for (const pair of pairs) {
    if (!Array.isArray(pair) || pair.length !== 2 || pair[0] == null) return null;
    for (const id of pair) {
      if (id == null) continue;
      if (!known.has(id) || used.has(id)) return null;
      used.add(id);
    }
  }
  // Someone who came back in the meantime still gets a match, or a bye
  const rest = t.players.filter((p) => !p.dropped && !used.has(p.id)).map((p) => p.id);
  const out = [...pairs];
  while (rest.length) out.push([rest.shift(), rest.shift() ?? null]);
  return out;
}

/** Seeds the room was told, or that the organizer chose. Null if they can't be used. */
function namedSeeds(t, seeds) {
  if (!Array.isArray(seeds) || seeds.length < 2 || new Set(seeds).size !== seeds.length) return null;
  return seeds.every((id) => t.players.some((p) => p.id === id)) ? seeds : null;
}

/** Teams the room was told, or null if they can't be used. */
function namedTeams(t, teams) {
  const named = Array.isArray(teams) ? cleanTeams(teams, new Set(t.players.map((p) => p.id)), false) : [];
  return canPlay(named) ? named : null;
}
const nameOf = (t, id) => t.players.find((p) => p.id === id)?.name ?? 'someone';
/** Someone who has a place in a team right now, for what can only be done while it's being played. */
function playingFor(t, id) {
  const player = playerOf(t, id);
  if (t.phase === 'done') throw new Error('The tournament is finished. Reopen it first');
  const at = seatOf(t, player.id);
  if (!at) throw new Error(`${player.name} isn't in a team`);
  if (!at.holds) throw new Error(`${nameOf(t, holderOf(t.teams[at.team].seats[at.seat]))} already took ${player.name}'s place`);
  return { player, ...at };
}

/** Put a late player into the current round, against someone who had a bye in it. */
function playTheBye(t, player, { round, player: rival }) {
  const m = t.matches.find((x) => x.round === Number(round) && x.seat_b == null && x.seat_a === Number(rival));
  if (!m || Number(round) !== progress(t).current || playerOf(t, rival).dropped) {
    throw new Error(`${t.players.find((p) => p.id === Number(rival))?.name ?? 'That player'} doesn't have a bye any more, so ${player.name} wasn't added`);
  }
  const tables = t.matches.filter((x) => x.round === m.round).map((x) => x.table ?? 0);
  const match = { ...m, table: Math.max(...tables) + 1, seat_b: player.id, wins_a: 0, reported: false };
  return { ...t, matches: t.matches.map((x) => (x === m ? match : x)) };
}

export const OPS = {
  // ---- Players ----
  /**
   * { players: [{ id, name }], losses, bye: { round, player } }: names already playing are left out.
   * Once play has started they join the next round, or this one against a player who has a `bye`.
   * `losses`: false when the rounds they missed don't count against them.
   */
  add: {
    roles: STAFF,
    apply(t, { players: added, losses = true, bye }) {
      const setup = t.phase === 'setup';
      if (t.phase === 'done') throw new Error('The tournament is finished. Reopen it to add someone');
      if (t.playoff) throw new Error('The bracket has started, so nobody can be added any more');
      if (isTeam(t) && !setup) throw new Error("A team draft can't take late players. When someone leaves, put the new player in as their substitute");
      const late = setup ? null : { from: progress(t).current + (bye ? 0 : 1), losses: !!losses };
      const players = [...t.players];
      const names = new Set(players.map((p) => nameKey(p.name)));
      for (const p of added) {
        if (!nameKey(p.name) || names.has(nameKey(p.name)) || players.length >= MAX_PLAYERS) continue;
        names.add(nameKey(p.name));
        const free = Number.isInteger(p.id) && p.id > 0 && !players.some((x) => x.id === p.id);
        players.push({ id: free ? p.id : Math.max(0, ...players.map((x) => x.id)) + 1, name: p.name, dropped: false, late });
      }
      const next = { ...t, players };
      return bye && !setup && players.length > t.players.length ? playTheBye(next, players[t.players.length], bye) : next;
    },
  },
  /** { player }: before play (not for a judge), or someone who came too late to be in a match or a team. */
  remove: {
    roles: STAFF,
    apply(t, { player }, { role }) {
      const found = t.players.find((p) => p.id === Number(player));
      if (!found) return t;
      const spare = isTeam(t) && t.phase === 'playing' && withoutTeam(t).includes(found);
      if (role === 'judge' && !found.late && !spare) throw new Error('Only the organizer can remove a player who was there from the start');
      if (!spare && (!found.late || t.playoff || t.matches.some((m) => [m.seat_a, m.seat_b].includes(found.id)))) inSetup(t);
      return { ...t, players: t.players.filter((p) => p.id !== Number(player)) };
    },
  },
  /** { players: [id, ...] }: the seating order. Anyone it doesn't mention goes last. */
  order: {
    roles: HOST,
    apply(t, { players }) {
      inSetup(t);
      const at = new Map(players.map((id, i) => [id, i]));
      return { ...t, players: [...t.players].sort((x, y) => (at.get(x.id) ?? Infinity) - (at.get(y.id) ?? Infinity) || 0) };
    },
  },
  /** { player, name } */
  rename: {
    roles: HOST,
    apply(t, { player, name }) {
      if (!nameKey(name)) throw new Error('A player needs a name');
      if (t.players.some((p) => p.id !== Number(player) && nameKey(p.name) === nameKey(name))) throw new Error(`Already playing: ${name}`);
      return withPlayer(t, player, { name });
    },
  },
  /** Any of { name, timerMinutes, topCut, untimed }, and before play { format, rounds, acrossTable, round1Bye, maxPodSize, inPod }. */
  settings: {
    roles: HOST,
    apply(t, op) {
      if ('rounds' in op || 'acrossTable' in op || 'round1Bye' in op || 'maxPodSize' in op || 'inPod' in op || 'format' in op) inSetup(t);
      if ((op.format ?? t.format) === 'team') {
        if (op.topCut) throw new Error('A team draft has no playoff');
        if (op.rounds || op.acrossTable != null) throw new Error('A team draft always has the same three rounds');
      }
      const next = { ...t };
      for (const field of ['name', 'timerMinutes', 'topCut', 'untimed', 'format', 'rounds', 'acrossTable', 'round1Bye', 'maxPodSize', 'inPod']) if (field in op) next[field] = op[field];
      return next;
    },
  },

  // ---- Teams, in a team draft (teams.js) ----
  /** { teams: [{ id, name, seats: [[player]] }] }: all of them, in order: the first two meet. Anyone left out is in no team. */
  teams: {
    roles: HOST,
    apply(t, { teams }) {
      inTeams(t);
      inSetup(t);
      if (!Array.isArray(teams)) throw new Error('teams is required: a list of teams');
      return { ...t, teams };
    },
  },
  /** { player, team, swap }: into the team with this id, which is new if there is none, or out of theirs with null. `swap`: change places with that player. */
  seat: {
    roles: HOST,
    apply(t, { player, team, swap }) {
      inTeams(t);
      inSetup(t);
      const { id, name } = playerOf(t, player);
      const put = (teams) => ({ ...t, teams });
      if (swap != null) {
        const rival = playerOf(t, swap);
        if (!seatOf(t, rival.id)) throw new Error(`${rival.name} isn't in a team any more`);
        const turn = (p) => (p === id ? rival.id : p === rival.id ? id : p);
        return put(t.teams.map((x) => ({ ...x, seats: x.seats.map((s) => s.map(turn)) })));
      }
      const target = t.teams.find((x) => x.id === Number(team));
      if (target?.seats.some((s) => s.includes(id))) return t;
      if (target?.seats.length >= TEAM_SIZE) throw new Error(`${teamName(t, t.teams.indexOf(target))} is full, so ${name} wasn't moved`);
      const without = t.teams.map((x) => ({ ...x, seats: x.seats.filter((s) => !s.includes(id)) }));
      if (team == null) return put(without);
      if (!target) return put([...without, { id: Number(team), name: '', seats: [[id]] }]);
      return put(without.map((x) => (x.id === target.id ? { ...x, seats: [...x.seats, [id]] } : x)));
    },
  },
  /** { team, name }: '' for a letter again. */
  team: {
    roles: HOST,
    apply(t, { team, name }) {
      inTeams(t);
      const index = t.teams.findIndex((x) => x.id === Number(team));
      if (index < 0) throw new Error('That team is no longer in the tournament');
      if (nameKey(name) && t.teams.some((_, i) => i !== index && nameKey(teamName(t, i)) === nameKey(name))) throw new Error(`Another team is called ${name}`);
      return { ...t, teams: t.teams.map((x, i) => (i === index ? { ...x, name: String(name ?? '') } : x)) };
    },
  },
  /**
   * { player, by: { id, name } }: someone else takes over their seat and the matches they haven't
   * played. `by` can be a new name, or someone who held the seat before and is back.
   */
  sub: {
    roles: STAFF,
    apply(t, { player, by }) {
      inTeams(t);
      if (t.phase === 'setup') throw new Error('The tournament has not started yet');
      const { player: out, team } = playingFor(t, player);
      const known = nameKey(by?.name) ? t.players.find((p) => nameKey(p.name) === nameKey(by.name)) : t.players.find((p) => p.id === Number(by?.id));
      if (!known && !nameKey(by?.name)) throw new Error('A substitute needs a name');
      const at = known && seatOf(t, known.id);
      if (at?.holds) throw new Error(`Already playing: ${known.name}`);
      if (at && at.team !== team) throw new Error(`${known.name} already played for ${teamName(t, at.team)}`);
      if (!t.matches.some((m) => !m.reported && [m.seat_a, m.seat_b].includes(out.id))) throw new Error(`${out.name} has no matches left to play`);
      if (known) return changeSeat(t, out.id, known.id);
      if (t.players.length >= MAX_PLAYERS) throw new Error(`${MAX_PLAYERS} players is the limit`);
      const free = Number.isInteger(by.id) && by.id > 0 && !t.players.some((p) => p.id === by.id);
      const id = free ? by.id : Math.max(...t.players.map((p) => p.id)) + 1;
      return changeSeat({ ...t, players: [...t.players, { id, name: by.name, dropped: false }] }, out.id, id);
    },
  },

  // ---- Rounds ----
  /**
   * { round: the one to start, seed, extra: one more than planned, pairs: those already announced }.
   * Starting a round that has started does nothing but say so. For single elimination, round 1 is the
   * whole bracket, with `seeds` instead of `pairs`: its other matches appear by themselves. For a team
   * draft it is all three rounds, with `teams`.
   */
  round: {
    roles: STAFF,
    apply(t, { round, seed, extra, pairs, seeds, teams }) {
      const { current, total } = progress(t);
      if (t.phase === 'done') throw new Error('The tournament is finished');
      if (t.format !== 'single' && inBracket(t, Number(round))) throw new Error('The playoff has started');
      if (isTeam(t) && Number(round) > 1) throw new Error('A team draft has all its rounds from the start');
      if (Number(round) <= current) throw new Error(`Round ${Number(round)} was already started`);
      if (Number(round) !== current + 1) throw new Error(`Round ${current + 1} comes next`);
      if (isTeam(t)) {
        const named = namedTeams(t, teams);
        const problem = named ? null : teamProblem(t);
        if (problem) throw new Error(problem);
        // Its matches come from the teams, in cleanTournament
        return { ...t, phase: 'playing', teams: named ?? t.teams, players: t.players.map((p) => ({ ...p, dropped: false })), matches: [], timer: null };
      }
      if (t.format === 'single') {
        const named = namedSeeds(t, seeds) ?? [];
        return startPlayoff(t, [...named, ...t.players.filter((p) => !p.dropped && !named.includes(p.id)).map((p) => p.id)]);
      }
      if (current && current >= total && !extra) throw new Error('All the rounds have been played');
      const from = extra ? { ...t, rounds: Math.min(MAX_ROUNDS, Math.max(roundsOf(t), current) + 1) } : t;
      return startRound(from, seed == null ? Math.random : seededRandom(seed), announcedPairs(t, pairs));
    },
  },
  /**
   * { round: the last Swiss one, size: 2 | 4 | 8 | 16, untimed, seeds }. The best `size` players play on
   * in a bracket. `seeds` are the ones already announced, or picked by the organizer to break a tie.
   */
  playoff: {
    roles: STAFF,
    apply(t, { round, size, untimed, seeds }) {
      if (isTeam(t)) throw new Error('A team draft has no playoff');
      if (t.playoff && JSON.stringify(seeds) === JSON.stringify(t.playoff.seeds)) return t;
      if (t.playoff) throw new Error('The playoff was already started');
      if (t.phase === 'done') throw new Error('The tournament is finished');
      if (t.phase !== 'playing') throw new Error('The tournament is not being played');
      const p = progress(t);
      if (Number(round) !== p.current) throw new Error(`Round ${p.current} has started since`);
      const cut = Number(size);
      if (!cut || !TOP_CUTS.includes(cut)) throw new Error('A playoff can have 2, 4, 8 or 16 players');
      const named = namedSeeds(t, seeds);
      if (!named && !p.canFinish) throw new Error('Some matches still need a result');
      const list = (named ?? qualifiers(t, cut).map((r) => r.id)).slice(0, cut);
      return startPlayoff({ ...t, topCut: cut, untimed: untimed == null ? t.untimed : !!untimed }, list);
    },
  },
  /** { round: the one to take back }. The bracket's first round takes back the whole bracket, and round 1 a team draft. */
  undo: {
    roles: STAFF,
    apply(t, { round }) {
      if (t.phase === 'playing' && t.playoff && Number(round) === t.playoff.from) return undoRound(t);
      if (t.playoff && t.format !== 'single') throw new Error('The playoff has started since');
      if (t.phase !== 'playing' || Number(round) !== progress(t).current) throw new Error(`Round ${Number(round)} is not the current round any more`);
      return undoRound(t);
    },
  },
  /** { round: the last one played } */
  finish: {
    roles: HOST,
    apply(t, { round }) {
      if (t.phase === 'done') return t;
      const p = progress(t);
      if (round != null && Number(round) !== p.current) throw new Error(t.playoff ? 'The bracket has moved on since' : `Round ${p.current} has started since`);
      if (!p.canFinish) throw new Error('Some matches still need a result');
      return { ...t, phase: 'done', timer: { endsAt: null, leftMs: null } };
    },
  },
  reopen: {
    roles: HOST,
    apply: (t) => (t.phase === 'done' ? { ...t, phase: 'playing' } : t),
  },

  // ---- During a round ----
  /**
   * { round, a, b, score: [a's wins, b's wins, draws] or null to clear, was, saw }. `was` is the score
   * and `saw` the second, disputed one on the screen of whoever entered this. A score they couldn't
   * have seen is kept beside theirs, and the match is flagged. A bracket match can't end in a draw.
   */
  result: {
    roles: STAFF,
    apply(before, { round, a, b, score, was, saw }) {
      if (before.phase !== 'playing') throw new Error('The tournament is not being played');
      const t = score == null ? before : asPlayed(before, round, a, b);
      const m = matchOf(t, round, a, b);
      if (score != null && !isScore(score)) throw new Error("That score doesn't make sense");
      needsWinner(t, m, score);
      const turn = (s) => (s && m.seat_a !== Number(a) ? [s[1], s[0], s[2]] : s ?? null);
      const next = turn(score);
      const now = scoreOf(m);
      const unseen = [
        was !== undefined && now && !sameScore(now, turn(was)) && { score: now, by: m.by },
        was !== undefined && m.other && !sameScore(m.other.score, turn(saw)) && m.other,
      ].find((x) => x && !sameScore(x.score, next)) || null;
      if (!next && unseen) throw new Error('Someone entered another score since');
      return setResult(t, m.round, m.seat_a, next, 'staff', unseen);
    },
  },
  /**
   * { round, opponent, score: [my wins, theirs, draws] } from a player, about their own match in the
   * current round, or in the bracket until the match after it has a result. In a team draft it can be any
   * of theirs, but a score that's there only changes until they have a later one. The first report counts.
   * A different one from the opponent flags the match.
   */
  report: {
    roles: PLAYER,
    apply(before, { round, opponent, score }, { player }) {
      const { current } = progress(before);
      if (before.phase !== 'playing') throw new Error('The tournament is not being played right now');
      const t = asPlayed(before, round, player, opponent);
      const over = isTeam(t) ? !canStillReport(t, Number(round), player) : Number(round) !== current && !inBracket(t, Number(round));
      if (over) throw new Error(`Round ${Number(round)} is over. Tell the organizer`);
      const m = matchOf(t, round, player, opponent);
      if (![...RESULTS, ...SHORT_RESULTS].some((s) => isScore(score) && sameScore(s, score))) throw new Error("That score doesn't make sense");
      needsWinner(t, m, score);
      if ((inBracket(t, m.round) || (isTeam(t) && !m.reported)) && [m.seat_a, m.seat_b].some((id) => playerOf(t, id).dropped)) throw new Error('One of you dropped out. Tell the organizer if that is wrong');
      const side = m.seat_a === player ? 'a' : 'b';
      const mine = side === 'a' ? score : [score[1], score[0], score[2]];
      const now = scoreOf(m);
      const set = (value, by, other = null) => setResult(t, m.round, m.seat_a, value, by, other);
      if (!now) return set(mine, side);
      if (m.by === 'staff' || m.by === 'both') {
        if (sameScore(now, mine)) return t;
        throw new Error(m.by === 'staff' ? 'The organizer entered this result. Tell them if it is wrong' : 'You both agreed on a result. Tell the organizer if it is wrong');
      }
      if (m.by === side) {
        if (!m.other) return set(mine, side);
        return sameScore(m.other.score, mine) ? set(mine, 'both') : set(mine, side, m.other);
      }
      return sameScore(now, mine) ? set(now, 'both') : set(now, m.by, { score: mine, by: side });
    },
  },
  /** { player, dropped }. In a team draft, the opponents win what they haven't played, unless there's a substitute (`sub`). */
  drop: {
    roles: STAFF,
    apply(t, { player, dropped }) {
      if (isTeam(t) && t.phase !== 'setup') playingFor(t, player);
      return withPlayer(t, player, { dropped: !!dropped });
    },
  },
  /** { action: 'start' | 'pause' | 'reset' | 'adjust', ms, round, at: when it was tapped, server time } */
  clock: {
    roles: STAFF,
    apply(t, op, actor, now) {
      const next = setClock(t, op, now);
      return inBracket(t) || isTeam(t) ? { ...next, timer: { ...next.timer, round: progress(t).current } } : next;
    },
  },
};

function setClock(t, { action, ms, round, at }, now) {
  if (t.phase !== 'playing' || (round != null && Number(round) !== progress(t).current)) return t;
  const when = Number.isFinite(at) ? Math.min(now, Math.max(at, now - 12 * 3600000)) : now;
  const running = t.timer.endsAt != null;
  if (action === 'start') return running ? t : startTimer(t, when);
  if (action === 'pause') return running ? pauseTimer(t, when) : t;
  if (action === 'reset') return resetTimer(t);
  if (action === 'adjust' && Number.isFinite(ms)) return adjustTimer(t, ms, when);
  throw new Error("The clock can't do that");
}

export const mayDo = (actor, type) => Object.hasOwn(OPS, type) && OPS[type].roles.includes(actor?.role);

/**
 * In the bracket, a change to one match can put someone else in the next. When that one already has a
 * result, it isn't thrown away unless the operation says so with `redo: true`.
 */
function keepLaterResults(before, after, op, actor) {
  if (!before.playoff || !after.playoff || (op.redo === true && actor.role !== 'player')) return;
  const lost = before.matches.find((m) => inBracket(before, m.round) && m.seat_b != null && m.reported
    && !after.matches.some((x) => x.round === m.round && x.seat_a === m.seat_a && x.seat_b === m.seat_b));
  if (!lost) return;
  if (actor.role === 'player') throw new Error('The next match already has a result. Tell the organizer');
  const name = matchName(before, lost.round);
  const who = [lost.seat_a, lost.seat_b].map((id) => playerOf(before, id).name).join(' against ');
  throw Object.assign(new Error(`${/^R/.test(name) ? `The ${name} match` : `The ${name.toLowerCase()}`} ${who} already has a result`), { redo: true });
}

/** The tournament after `op`, or an Error saying why not. An error with `redo` goes away with op.redo. */
export function applyOp(t, op, actor, now = Date.now()) {
  if (!mayDo(actor, op?.type)) throw new Error(actor?.role === 'judge' ? "Judges can't do that. Ask the organizer" : "You can't do that in this tournament");
  const next = cleanTournament(OPS[op.type].apply(t, op, actor, now));
  keepLaterResults(t, next, op, actor);
  // Each round of the bracket or a team draft starts with a fresh clock
  if (next.timer.round != null && progress(next).current > next.timer.round) return cleanTournament(resetTimer(next));
  return next;
}
