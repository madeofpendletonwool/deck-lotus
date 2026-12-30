/**
 * Everything that can happen to a tournament, as small named operations. The browser applies one at
 * once and queues it; the server applies it to the latest stored tournament in a transaction, so two
 * people entering results don't undo each other. Both run the code here.
 *
 * op:    { id, type, ...fields }  The id makes a resend harmless (tournamentService.js).
 * actor: { role: 'owner' } or { role: 'player', player: <player id> }. The server works out who is
 *        acting; `roles` below says what each role may do. A new role is added to those lists.
 *
 * An operation that no longer makes sense throws an Error with a message for people. Operations say
 * what they were based on (the round, the opponent, the score on screen), because they can arrive
 * late from a device that was offline.
 */
import {
  MAX_PLAYERS, MAX_ROUNDS, RESULTS, SHORT_RESULTS, adjustTimer, cleanTournament, pauseTimer, progress, resetTimer,
  roundsOf, sameScore, scoreOf, setResult, startRound, startTimer, undoRound,
} from './tournament.js';

const HOST = ['owner'];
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

export const OPS = {
  // ---- Before play ----
  /** { players: [{ id, name }] }: names already playing are left out. */
  add: {
    roles: HOST,
    apply(t, { players: added }) {
      inSetup(t);
      const players = [...t.players];
      const names = new Set(players.map((p) => nameKey(p.name)));
      for (const p of added) {
        if (!nameKey(p.name) || names.has(nameKey(p.name)) || players.length >= MAX_PLAYERS) continue;
        names.add(nameKey(p.name));
        const free = Number.isInteger(p.id) && p.id > 0 && !players.some((x) => x.id === p.id);
        players.push({ id: free ? p.id : Math.max(0, ...players.map((x) => x.id)) + 1, name: p.name, dropped: false });
      }
      return { ...t, players };
    },
  },
  /** { player } */
  remove: {
    roles: HOST,
    apply(t, { player }) {
      inSetup(t);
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
  /** Any of { name, timerMinutes, topCut }, and before play { rounds, acrossTable }. */
  settings: {
    roles: HOST,
    apply(t, op) {
      if ('rounds' in op || 'acrossTable' in op) inSetup(t);
      const next = { ...t };
      for (const field of ['name', 'timerMinutes', 'topCut', 'rounds', 'acrossTable']) if (field in op) next[field] = op[field];
      return next;
    },
  },

  // ---- Rounds ----
  /**
   * { round: the one to start, seed, extra: one more than planned, pairs: those already announced }.
   * Starting a round that has started does nothing but say so.
   */
  round: {
    roles: HOST,
    apply(t, { round, seed, extra, pairs }) {
      const { current, total } = progress(t);
      if (t.phase === 'done') throw new Error('The tournament is finished');
      if (Number(round) <= current) throw new Error(`Round ${Number(round)} was already started`);
      if (Number(round) !== current + 1) throw new Error(`Round ${current + 1} comes next`);
      if (current && current >= total && !extra) throw new Error('All the rounds have been played');
      const from = extra ? { ...t, rounds: Math.min(MAX_ROUNDS, Math.max(roundsOf(t), current) + 1) } : t;
      return startRound(from, seed == null ? Math.random : seededRandom(seed), announcedPairs(t, pairs));
    },
  },
  /** { round: the one to take back } */
  undo: {
    roles: HOST,
    apply(t, { round }) {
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
      if (round != null && Number(round) !== p.current) throw new Error(`Round ${p.current} has started since`);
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
   * have seen is kept beside theirs, and the match is flagged.
   */
  result: {
    roles: HOST,
    apply(t, { round, a, b, score, was, saw }) {
      if (t.phase !== 'playing') throw new Error('The tournament is not being played');
      const m = matchOf(t, round, a, b);
      if (score != null && !isScore(score)) throw new Error("That score doesn't make sense");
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
   * current round. The first report counts. A different one from the opponent flags the match.
   */
  report: {
    roles: PLAYER,
    apply(t, { round, opponent, score }, { player }) {
      const { current } = progress(t);
      if (t.phase !== 'playing') throw new Error('The tournament is not being played right now');
      if (Number(round) !== current) throw new Error(`Round ${Number(round)} is over. Tell the organizer`);
      const m = matchOf(t, round, player, opponent);
      if (![...RESULTS, ...SHORT_RESULTS].some((s) => isScore(score) && sameScore(s, score))) throw new Error("That score doesn't make sense");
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
  /** { player, dropped } */
  drop: {
    roles: HOST,
    apply: (t, { player, dropped }) => withPlayer(t, player, { dropped: !!dropped }),
  },
  /** { action: 'start' | 'pause' | 'reset' | 'adjust', ms, round, at: when it was tapped, server time } */
  clock: {
    roles: HOST,
    apply(t, { action, ms, round, at }, actor, now) {
      if (t.phase !== 'playing' || (round != null && Number(round) !== progress(t).current)) return t;
      const when = Number.isFinite(at) ? Math.min(now, Math.max(at, now - 12 * 3600000)) : now;
      const running = t.timer.endsAt != null;
      if (action === 'start') return running ? t : startTimer(t, when);
      if (action === 'pause') return running ? pauseTimer(t, when) : t;
      if (action === 'reset') return resetTimer(t);
      if (action === 'adjust' && Number.isFinite(ms)) return adjustTimer(t, ms, when);
      throw new Error("The clock can't do that");
    },
  },
};

export const mayDo = (actor, type) => Object.hasOwn(OPS, type) && OPS[type].roles.includes(actor?.role);

/** The tournament after `op`, or an Error saying why not. */
export function applyOp(t, op, actor, now = Date.now()) {
  if (!mayDo(actor, op?.type)) throw new Error("You can't do that in this tournament");
  return cleanTournament(OPS[op.type].apply(t, op, actor, now));
}
