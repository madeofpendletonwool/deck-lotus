/**
 * Life counter rules: one game's state, the actions that change it, knock-outs, turn counting,
 * best-of-three matches, undo, and the summary a finished game is logged with. Pure functions
 * with no DOM or storage, shared by the web counter (client/src/components/lifeCounter.js) and
 * mirrored by the Android app, so keep the two in step.
 *
 * Every function takes the time it should treat as "now" (`at`, epoch milliseconds) instead of
 * reading the clock, and randomness is passed in (`rand`), so everything here is testable.
 *
 * ── GAME STATE (version 1) ─────────────────────────────────────────────────────────────────────
 * Plain JSON; the web client keeps it in localStorage as is.
 * {
 *   v: 1,
 *   id: string,                      // this game; sent as client_ref so a retried log can't double up
 *   matchId: string | null,          // best-of-three: shared by every game of the match
 *   gameNumber: number,              // 1-based game within the match (1 outside a match)
 *   config: {
 *     format: 'commander' | 'constructed' | 'brawl' | 'oathbreaker' | '2hg' | 'custom',  // a PRESETS key
 *     startingLife: number,
 *     poisonToLose: number,          // 10; 15 in Two-Headed Giant
 *     commanderDamageToLose: number, // 21; 0 when commander damage isn't tracked
 *     commanderDamageLosesLife: boolean, // commander damage also comes off life (it's damage)
 *     teamSize: number,              // 1; 2 in 2HG, where each player entry is a team sharing a life total
 *     bestOf: 1 | 3,
 *   },
 *   players: [{                      // in turn order clockwise round the table (index = position)
 *     id: string,                    // 'p1'.. stable for the whole match
 *     name: string,
 *     color: string,                 // a PLAYER_COLORS key
 *     art: string | null,            // background image URL (commander art crop)
 *     deck: { id?: number, name: string, colors: string } | null,  // id only for the user's own deck; colors WUBRG letters
 *     me: boolean,                   // the signed-in user (at most one)
 *     partner: boolean,              // two commanders: commander damage counts per commander
 *     life: number,
 *     counters: { poison, energy, experience, rad, tax, tax2, storm, ring },  // ints >= 0
 *                                    // tax/tax2: commander casts from the command zone (tax = 2 × casts)
 *                                    // ring: times the Ring has tempted you
 *     blessing: boolean,             // the city's blessing
 *     cmd: { [sourcePlayerId]: [number, number] },  // commander damage taken from each opponent's
 *                                    // first and second (partner) commander
 *     out: null | { reason: 'life' | 'commander' | 'poison' | 'concede' | 'manual',
 *                   auto: boolean,   // knocked out by the rules (comes back if the numbers do)
 *                   at: number, turn: number, by: string | null },  // by: commander damage source
 *   }],
 *   monarch: playerId | null,
 *   initiative: playerId | null,
 *   dayNight: null | 'day' | 'night',
 *   firstPlayer: playerId | null,    // seat 1; null until someone is picked to start
 *   active: playerId | null,         // whose turn it is
 *   turn: number,                    // the table's turn (round) number: goes up when play passes back
 *                                    // round to the first player; 0 before the first player is picked
 *   startedAt: number, endedAt: number | null,
 *   clock: { mode: 'off' | 'turn' | 'chess', budgetMs: number,  // chess: each player's total time
 *            used: { [playerId]: ms },  // time spent on finished turns
 *            since: number | null,      // when the running turn's time started (null: paused or off)
 *            paused: boolean,
 *            turnStartedAt: number | null },  // when the current turn began (turn timer)
 *   log: [{ t, p, k, d, v, s?, i? }],  // the history, oldest first (see LOG below)
 *   result: null | { winner: playerId | null, draw: boolean, how: string, manual: boolean },
 *                                    // how: an out reason, or for a manual end 'alt-win' | 'concede' | 'time' | 'other' | 'draw'
 *   match: null | { bestOf: 3, games: [{ n: number, id: string, winner: playerId | null }] },  // finished earlier games
 * }
 *
 * LOG entries: t = ms since startedAt, p = player id the change is about, k = kind, d = change,
 * v = value after, s = source player id (commander damage), i = commander index (0 or 1).
 * Kinds: 'life', 'poison', 'energy', 'experience', 'rad', 'tax', 'tax2', 'storm', 'ring' (counters),
 * 'cmd' (commander damage), 'out' (d: reason), 'back' (revived), 'turn' (p: new active player,
 * v: turn number), 'monarch', 'initiative' (p: new holder or null), 'daynight' (d: 'day' | 'night' | null),
 * 'blessing' (v: true/false), 'roll' (d: result, v: sides; 2 = coin, 0 heads 1 tails), 'end' (d: how).
 * Taps on the same counter less than COALESCE_MS apart merge into one entry, so "−1 −1 −1" is "−3".
 *
 * ── TABLE (what the client stores) ─────────────────────────────────────────────────────────────
 * { game: <state>, past: [<snapshot>] }  where a snapshot is the state without its log plus
 * { logLen, logTail } (the log length then and its last four entries as they were), newest last, at most
 * UNDO_LIMIT. dispatch() and undo() work on a table; reduce() on a bare state.
 *
 * ── ACTIONS ───────────────────────────────────────────────────────────────────────────────────
 * Every action has { type, at } (at: epoch ms).
 *   { type: 'life', p, d }                    change a life total
 *   { type: 'counter', p, key, d }            key: poison | energy | experience | rad | tax | tax2 | storm | ring
 *   { type: 'cmd', p, from, i, d }            p took d commander damage from player `from`'s commander i (0/1)
 *   { type: 'monarch' | 'initiative', p }     p becomes the holder (null: nobody)
 *   { type: 'daynight', value }               'day' | 'night' | null
 *   { type: 'blessing', p, on }
 *   { type: 'first', p }                      p goes first: seat 1, their turn, turn 1
 *   { type: 'pass' }                          the active player passes the turn to the next player still in
 *   { type: 'active', p }                     fix whose turn it is without counting a turn
 *   { type: 'ko', p, reason }                 knock out by hand: reason 'concede' | 'manual'
 *   { type: 'revive', p }
 *   { type: 'end', winner, how }              end by hand: winner a player id, or null for a draw;
 *                                             how 'alt-win' | 'concede' | 'time' | 'other' | 'draw'
 *   { type: 'reopen' }                        undo the end of the game (keeps playing)
 *   { type: 'clock', mode?, budgetMs?, op? }  op 'pause' | 'resume'; mode/budget set the clock up
 *   { type: 'player', p, patch }              rename, recolor, change deck/art/partner
 *   { type: 'roll', sides, value }            a die (sides 6, 20…) or coin (sides 2) result, for the history
 *
 * ── GAME SUMMARY (what gets logged) ───────────────────────────────────────────────────────────
 * summarize(state, { format }) returns null until the game has ended and one player is `me`;
 * otherwise exactly the body for POST /api/decks/:deckId/games (deckId = the me player's deck.id):
 * {
 *   result: 'win' | 'loss' | 'draw',
 *   players: number,                 // people at the table (player entries × teamSize)
 *   seat: number | null,             // 1-based turn order, null when no first player was picked
 *   opponents: [{ name, deck, colors }],  // the other entries in seat order (2HG: the other teams)
 *   turns: number | null,            // the turn the game ended on
 *   how: string,                     // e.g. "Won on turn 9. Bob: commander damage (Alice); Cy: poison."
 *   tags: string[],                  // GAME_TAGS ids: 'commander-damage' | 'poison' | 'concede' | 'alt-win' | 'time'
 *   format: string | null,
 *   played_at: string,               // ISO time the game started
 *   source: 'counter',
 *   duration_seconds: number,
 *   life_log: { v: 1, start: number, players: [name], events: [[sec, playerIndex, kind, d, v, sourceIndex?, i?]] },
 *   match_id: string | null,
 *   game_number: number | null,      // null outside a match
 *   client_ref: string,              // state.id
 * }
 */

export const COUNTER_KEYS = ['poison', 'energy', 'experience', 'rad', 'tax', 'tax2', 'storm', 'ring'];
export const COALESCE_MS = 3000;
export const UNDO_LIMIT = 40;
export const MAX_PLAYERS = 8;
export const LOG_LIMIT = 3000;

/** Starting points for a game. `players` is the default player count (panels; teams in 2HG). */
export const PRESETS = {
  commander: { label: 'Commander', startingLife: 40, poisonToLose: 10, commanderDamageToLose: 21, teamSize: 1, players: 4, logFormat: 'commander' },
  constructed: { label: '60-card', startingLife: 20, poisonToLose: 10, commanderDamageToLose: 0, teamSize: 1, players: 2, logFormat: null },
  brawl: { label: 'Brawl', startingLife: 25, poisonToLose: 10, commanderDamageToLose: 0, teamSize: 1, players: 2, logFormat: 'brawl' },
  oathbreaker: { label: 'Oathbreaker', startingLife: 20, poisonToLose: 10, commanderDamageToLose: 0, teamSize: 1, players: 4, logFormat: 'oathbreaker' },
  '2hg': { label: 'Two-Headed Giant', startingLife: 30, poisonToLose: 15, commanderDamageToLose: 0, teamSize: 2, players: 2, logFormat: 'twoheadedgiant' },
  custom: { label: 'Custom', startingLife: 20, poisonToLose: 10, commanderDamageToLose: 0, teamSize: 1, players: 2, logFormat: null },
};

/** High-contrast panel colors, used whatever the app theme. */
export const PLAYER_COLORS = {
  red: '#c0392b', blue: '#2471a3', green: '#1e8449', purple: '#7d3c98',
  orange: '#d35400', teal: '#138d75', pink: '#b03a6f', slate: '#566573',
};
export const PLAYER_COLOR_KEYS = Object.keys(PLAYER_COLORS);

const OUT_TAGS = { commander: 'commander-damage', poison: 'poison', concede: 'concede' };
const END_TAGS = { 'alt-win': 'alt-win', concede: 'concede', time: 'time' };
const REASON_TEXT = { life: 'life', commander: 'commander damage', poison: 'poison', concede: 'conceded', manual: 'out' };

const clone = (x) => JSON.parse(JSON.stringify(x));
const blankCounters = () => Object.fromEntries(COUNTER_KEYS.map((k) => [k, 0]));
const int = (n, fallback = 0) => (Number.isFinite(Number(n)) ? Math.trunc(Number(n)) : fallback);

/** A short random id, e.g. for a game or match. */
export function makeId(rand = Math.random) {
  let s = '';
  for (let i = 0; i < 12; i++) s += 'abcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(rand() * 36)];
  return s;
}

/** The config for a preset with overrides (startingLife, players…) applied. */
export function configFor(format = 'commander', overrides = {}) {
  const p = PRESETS[format] || PRESETS.custom;
  return {
    format: PRESETS[format] ? format : 'custom',
    startingLife: Math.max(1, int(overrides.startingLife, p.startingLife)),
    poisonToLose: Math.max(1, int(overrides.poisonToLose, p.poisonToLose)),
    commanderDamageToLose: Math.max(0, int(overrides.commanderDamageToLose, p.commanderDamageToLose)),
    commanderDamageLosesLife: overrides.commanderDamageLosesLife !== false,
    teamSize: Math.max(1, int(overrides.teamSize, p.teamSize)),
    bestOf: Number(overrides.bestOf) === 3 ? 3 : 1,
  };
}

function freshPlayer(p, i, config) {
  return {
    id: p.id || `p${i + 1}`,
    name: String(p.name || '').trim().slice(0, 40) || `Player ${i + 1}`,
    color: PLAYER_COLORS[p.color] ? p.color : PLAYER_COLOR_KEYS[i % PLAYER_COLOR_KEYS.length],
    art: p.art || null,
    deck: p.deck ? { ...(p.deck.id != null ? { id: p.deck.id } : {}), name: String(p.deck.name || ''), colors: String(p.deck.colors || '') } : null,
    me: !!p.me,
    partner: !!p.partner,
    life: config.startingLife,
    counters: blankCounters(),
    blessing: false,
    cmd: {},
    out: null,
  };
}

/**
 * A new game. setup: { config (from configFor), players: [{ name, color, art, deck, me, partner }],
 * clock?: { mode, budgetMs }, matchId?, gameNumber?, match?, firstPlayer? }.
 */
export function newGame(setup, { at, id, rand = Math.random } = {}) {
  const config = setup.config || configFor('commander');
  const list = (setup.players || []).slice(0, MAX_PLAYERS);
  while (list.length < 2) list.push({});
  let meSeen = false;
  const players = list.map((p, i) => {
    const player = freshPlayer(p, i, config);
    if (player.me && meSeen) player.me = false;
    if (player.me) meSeen = true;
    return player;
  });
  const bestOf3 = config.bestOf === 3;
  const state = {
    v: 1,
    id: id || makeId(rand),
    matchId: bestOf3 ? setup.matchId || makeId(rand) : null,
    gameNumber: bestOf3 ? Math.max(1, int(setup.gameNumber, 1)) : 1,
    config,
    players,
    monarch: null,
    initiative: null,
    dayNight: null,
    firstPlayer: null,
    active: null,
    turn: 0,
    startedAt: at,
    endedAt: null,
    clock: { mode: setup.clock?.mode || 'off', budgetMs: Math.max(60000, int(setup.clock?.budgetMs, 25 * 60000)), used: {}, since: null, paused: false, turnStartedAt: null },
    log: [],
    result: null,
    match: bestOf3 ? { bestOf: 3, games: clone(setup.match?.games || []) } : null,
  };
  if (setup.firstPlayer && players.some((p) => p.id === setup.firstPlayer)) return reduce(state, { type: 'first', p: setup.firstPlayer, at });
  return state;
}

// ── Reading the state ──────────────────────────────────────────────────────────────────────

export const playerById = (state, id) => state.players.find((p) => p.id === id) || null;
export const indexOf = (state, id) => state.players.findIndex((p) => p.id === id);
export const alivePlayers = (state) => state.players.filter((p) => !p.out);
export const mePlayer = (state) => state.players.find((p) => p.me) || null;

/** 1-based turn order position, or null before a first player is picked. */
export function seatOf(state, id) {
  if (!state.firstPlayer) return null;
  const n = state.players.length;
  const i = indexOf(state, id);
  if (i < 0) return null;
  return ((i - indexOf(state, state.firstPlayer) + n) % n) + 1;
}

/** Why a player has lost by the numbers, or null. Commander damage first, then poison, then life. */
export function lossReason(player, config) {
  if (config.commanderDamageToLose > 0) {
    for (const [from, dmg] of Object.entries(player.cmd || {})) {
      if ((dmg || []).some((x) => x >= config.commanderDamageToLose)) return { reason: 'commander', by: from };
    }
  }
  if (player.counters.poison >= config.poisonToLose) return { reason: 'poison', by: null };
  if (player.life <= 0) return { reason: 'life', by: null };
  return null;
}

/** Commander damage a player has taken from one source commander. */
export const commanderDamage = (player, fromId, i = 0) => player.cmd?.[fromId]?.[i] || 0;

/** The most commander damage this player has taken from any one commander. */
export function worstCommanderDamage(player) {
  let worst = 0;
  for (const dmg of Object.values(player.cmd || {})) for (const x of dmg || []) worst = Math.max(worst, x || 0);
  return worst;
}

/** Each player's clock: { used, remaining (chess) } in ms, counting the running turn. */
export function clockTimes(state, at) {
  const c = state.clock;
  const out = {};
  for (const p of state.players) {
    let used = c.used[p.id] || 0;
    if (c.since != null && p.id === state.active) used += Math.max(0, at - c.since);
    out[p.id] = { used, remaining: c.mode === 'chess' ? c.budgetMs - used : null };
  }
  return out;
}

/** How long the current turn has run, in ms (paused time excluded only for chess). */
export function turnElapsed(state, at) {
  if (state.clock.turnStartedAt == null) return 0;
  return Math.max(0, (state.endedAt ?? at) - state.clock.turnStartedAt);
}

/** Seconds from the start to the end (or to `at` while playing). */
export function durationSeconds(state, at) {
  return Math.max(0, Math.round(((state.endedAt ?? at) - state.startedAt) / 1000));
}

/** Game wins per player id in the match so far, counting this game if it has ended. */
export function matchScore(state) {
  const wins = Object.fromEntries(state.players.map((p) => [p.id, 0]));
  const games = [...(state.match?.games || [])];
  if (state.result && !games.some((g) => g.id === state.id)) games.push({ id: state.id, winner: state.result.winner });
  for (const g of games) if (g.winner && wins[g.winner] != null) wins[g.winner]++;
  const need = Math.ceil((state.config.bestOf || 1) / 2);
  const winner = Object.keys(wins).find((id) => wins[id] >= need) || null;
  // Best of three ends at two wins, or after three games whatever happened
  const over = !!winner || games.length >= (state.config.bestOf || 1);
  return { wins, games: games.length, winner, over, need };
}

// ── Changing the state ────────────────────────────────────────────────────────────────────

function addLog(state, entry, at) {
  const t = Math.max(0, at - state.startedAt);
  // Merge with a recent entry for the same thing (commander damage logs a life entry after it,
  // so look a few entries back)
  if (typeof entry.d === 'number') {
    for (let j = state.log.length - 1; j >= Math.max(0, state.log.length - 4); j--) {
      const e = state.log[j];
      if (t - e.t >= COALESCE_MS) break;
      if (e.k === entry.k && e.p === entry.p && (e.s ?? null) === (entry.s ?? null) && (e.i ?? null) === (entry.i ?? null) && typeof e.d === 'number') {
        e.d += entry.d;
        e.v = entry.v;
        e.t = t;
        if (e.d === 0) state.log.splice(j, 1);
        return;
      }
    }
  }
  state.log.push({ t, ...entry });
  if (state.log.length > LOG_LIMIT) state.log.splice(0, state.log.length - LOG_LIMIT);
}

/** The next player still in after `fromId`, round the table. */
function nextAlive(state, fromId) {
  const n = state.players.length;
  const start = Math.max(0, indexOf(state, fromId));
  for (let step = 1; step <= n; step++) {
    const p = state.players[(start + step) % n];
    if (!p.out) return p;
  }
  return null;
}

/** Knock out whoever the numbers say is out, bring back auto knock-outs the numbers no longer
 *  support, and end (or reopen) the game when one player is left. Mutates. */
function settle(state, at) {
  for (const p of state.players) {
    const loss = lossReason(p, state.config);
    if (!p.out && loss) {
      p.out = { reason: loss.reason, auto: true, at, turn: state.turn, by: loss.by };
      addLog(state, { p: p.id, k: 'out', d: loss.reason, v: null }, at);
    } else if (p.out?.auto && !loss) {
      p.out = null;
      addLog(state, { p: p.id, k: 'back', d: null, v: null }, at);
    }
  }
  const alive = alivePlayers(state);
  if (!state.result && alive.length <= 1) {
    const lastOut = [...state.players].filter((p) => p.out).sort((a, b) => b.out.at - a.out.at)[0];
    state.result = { winner: alive[0]?.id ?? null, draw: alive.length === 0, how: lastOut?.out.reason || 'other', manual: false };
    endClock(state, at);
    state.endedAt = at;
  } else if (state.result && !state.result.manual && alive.length > 1) {
    state.result = null;
    state.endedAt = null;
    resumeClock(state, at);
  }
  // A player who leaves the game takes the monarchy and initiative with them (simplified:
  // nobody holds it until someone takes it; rule 800.4 has more detail)
  for (const flag of ['monarch', 'initiative']) {
    if (state[flag] && playerById(state, state[flag])?.out) state[flag] = null;
  }
}

function endClock(state, at) {
  const c = state.clock;
  if (c.since != null && state.active) c.used[state.active] = (c.used[state.active] || 0) + Math.max(0, at - c.since);
  c.since = null;
}
function resumeClock(state, at) {
  if (state.clock.mode !== 'off' && state.active && !state.clock.paused) state.clock.since = at;
}

/**
 * Apply one action to a game state. Returns a new state, or the same object when nothing changed;
 * the old one is never touched. Numbers can still change after the game ends: a change that
 * brings a knocked-out player back (life above 0 again) reopens a game that ended by itself.
 */
export function reduce(prev, action) {
  const at = action.at ?? Date.now();
  const state = clone(prev);
  const player = action.p != null ? playerById(state, action.p) : null;
  const d = int(action.d);
  switch (action.type) {
    case 'life': {
      if (!player || !d) return prev;
      player.life += d;
      addLog(state, { p: player.id, k: 'life', d, v: player.life }, at);
      break;
    }
    case 'counter': {
      if (!player || !COUNTER_KEYS.includes(action.key) || !d) return prev;
      const before = player.counters[action.key] || 0;
      const after = Math.max(0, before + d);
      if (after === before) return prev;
      player.counters[action.key] = after;
      addLog(state, { p: player.id, k: action.key, d: after - before, v: after }, at);
      break;
    }
    case 'cmd': {
      const from = playerById(state, action.from);
      const i = action.i === 1 ? 1 : 0;
      if (!player || !from || from.id === player.id || !d) return prev;
      const dmg = player.cmd[from.id] || [0, 0];
      const after = Math.max(0, (dmg[i] || 0) + d);
      const change = after - (dmg[i] || 0);
      if (!change) return prev;
      dmg[i] = after;
      player.cmd[from.id] = dmg;
      addLog(state, { p: player.id, k: 'cmd', d: change, v: after, s: from.id, i }, at);
      if (state.config.commanderDamageLosesLife) {
        player.life -= change;
        addLog(state, { p: player.id, k: 'life', d: -change, v: player.life }, at);
      }
      break;
    }
    case 'monarch':
    case 'initiative': {
      const holder = action.p == null ? null : player;
      if (action.p != null && (!holder || holder.out)) return prev;
      if (state[action.type] === (holder?.id ?? null)) return prev;
      state[action.type] = holder?.id ?? null;
      addLog(state, { p: holder?.id ?? null, k: action.type, d: null, v: null }, at);
      break;
    }
    case 'daynight': {
      const value = ['day', 'night'].includes(action.value) ? action.value : null;
      if (state.dayNight === value) return prev;
      state.dayNight = value;
      addLog(state, { p: null, k: 'daynight', d: value, v: null }, at);
      break;
    }
    case 'blessing': {
      if (!player || player.blessing === !!action.on) return prev;
      player.blessing = !!action.on;
      addLog(state, { p: player.id, k: 'blessing', d: null, v: player.blessing }, at);
      break;
    }
    case 'first': {
      if (!player || player.out) return prev;
      endClock(state, at);
      state.firstPlayer = player.id;
      state.active = player.id;
      state.turn = 1;
      state.clock.turnStartedAt = at;
      resumeClock(state, at);
      addLog(state, { p: player.id, k: 'turn', d: null, v: 1 }, at);
      break;
    }
    case 'pass': {
      if (state.result) return prev;
      if (!state.firstPlayer) {
        // Nobody was picked to start: whoever passes first was first
        const first = state.players.find((p) => !p.out);
        state.firstPlayer = first.id;
        state.active = first.id;
        state.turn = 1;
      }
      const current = state.active || state.firstPlayer;
      const next = nextAlive(state, current);
      if (!next) return prev;
      const n = state.players.length;
      const firstIdx = indexOf(state, state.firstPlayer);
      const pos = (id) => (indexOf(state, id) - firstIdx + n) % n;
      if (pos(next.id) <= pos(current)) state.turn += 1;
      endClock(state, at);
      state.active = next.id;
      state.clock.turnStartedAt = at;
      resumeClock(state, at);
      // Storm counts spells this turn
      for (const p of state.players) p.counters.storm = 0;
      addLog(state, { p: next.id, k: 'turn', d: null, v: state.turn }, at);
      break;
    }
    case 'active': {
      if (!player || player.out || state.active === player.id) return prev;
      if (!state.firstPlayer) {
        state.firstPlayer = player.id;
        state.turn = 1;
      }
      endClock(state, at);
      state.active = player.id;
      state.clock.turnStartedAt = at;
      resumeClock(state, at);
      break;
    }
    case 'ko': {
      if (!player || player.out) return prev;
      const reason = action.reason === 'concede' ? 'concede' : 'manual';
      player.out = { reason, auto: false, at, turn: state.turn, by: null };
      addLog(state, { p: player.id, k: 'out', d: reason, v: null }, at);
      if (state.active === player.id && !state.result) {
        const next = nextAlive(state, player.id);
        if (next && next.id !== player.id) {
          endClock(state, at);
          state.active = next.id;
          state.clock.turnStartedAt = at;
          resumeClock(state, at);
        }
      }
      break;
    }
    case 'revive': {
      if (!player || !player.out) return prev;
      player.out = null;
      // Numbers that would knock them straight out again are put back in range
      if (player.life <= 0) player.life = 1;
      if (player.counters.poison >= state.config.poisonToLose) player.counters.poison = state.config.poisonToLose - 1;
      if (state.config.commanderDamageToLose > 0) {
        for (const dmg of Object.values(player.cmd)) for (let i = 0; i < dmg.length; i++) dmg[i] = Math.min(dmg[i], state.config.commanderDamageToLose - 1);
      }
      addLog(state, { p: player.id, k: 'back', d: null, v: null }, at);
      if (state.result) {
        state.result = null;
        state.endedAt = null;
        resumeClock(state, at);
      }
      break;
    }
    case 'end': {
      if (state.result) return prev;
      const winner = action.winner ? playerById(state, action.winner) : null;
      const how = winner ? (['alt-win', 'concede', 'time', 'other'].includes(action.how) ? action.how : 'other') : 'draw';
      state.result = { winner: winner?.id ?? null, draw: !winner, how, manual: true };
      endClock(state, at);
      state.endedAt = at;
      addLog(state, { p: winner?.id ?? null, k: 'end', d: how, v: null }, at);
      return state;
    }
    case 'reopen': {
      if (!state.result) return prev;
      state.result = null;
      state.endedAt = null;
      // Auto knock-outs still stand; if they'd end it again, the last one comes back
      if (alivePlayers(state).length <= 1) {
        const last = state.players.filter((p) => p.out).sort((a, b) => b.out.at - a.out.at)[0];
        if (last) return reduce(state, { type: 'revive', p: last.id, at });
      }
      resumeClock(state, at);
      return state;
    }
    case 'clock': {
      const c = state.clock;
      if (action.mode && ['off', 'turn', 'chess'].includes(action.mode)) {
        endClock(state, at);
        c.mode = action.mode;
        c.paused = false;
        if (action.budgetMs) c.budgetMs = Math.max(60000, int(action.budgetMs));
        if (c.mode !== 'off' && !state.result) resumeClock(state, at);
      }
      if (action.op === 'pause' && c.since != null) {
        endClock(state, at);
        c.paused = true;
      } else if (action.op === 'resume' && c.paused) {
        c.paused = false;
        if (!state.result) resumeClock(state, at);
      }
      return state;
    }
    case 'player': {
      if (!player || !action.patch) return prev;
      const patch = action.patch;
      if (patch.name !== undefined) player.name = String(patch.name || '').trim().slice(0, 40) || player.name;
      if (patch.color && PLAYER_COLORS[patch.color]) player.color = patch.color;
      if (patch.art !== undefined) player.art = patch.art || null;
      if (patch.deck !== undefined) player.deck = patch.deck ? { ...(patch.deck.id != null ? { id: patch.deck.id } : {}), name: String(patch.deck.name || ''), colors: String(patch.deck.colors || '') } : null;
      if (patch.partner !== undefined) player.partner = !!patch.partner;
      if (patch.me !== undefined) {
        for (const p of state.players) p.me = false;
        player.me = !!patch.me;
      }
      return state;
    }
    case 'roll': {
      addLog(state, { p: null, k: 'roll', d: int(action.value), v: int(action.sides) }, at);
      return state;
    }
    default:
      return prev;
  }
  settle(state, at);
  return state;
}

// ── Undo ──────────────────────────────────────────────────────────────────────────────────

/** A table around a fresh game. */
export const newTable = (game) => ({ game, past: [] });

function snapshot(game) {
  const { log, ...rest } = game;
  return { ...clone(rest), logLen: log.length, logTail: clone(log.slice(-4)) };
}

/** The key an action merges on: taps on the same counter close together share one undo step. */
function mergeKey(action) {
  if (['life', 'counter', 'cmd'].includes(action.type)) return `${action.type}:${action.p}:${action.key || ''}:${action.from || ''}:${action.i || 0}`;
  return null;
}

/** Apply an action to a table, keeping what came before for undo. */
export function dispatch(table, action) {
  const at = action.at ?? Date.now();
  const game = reduce(table.game, { ...action, at });
  if (game === table.game) return table;
  const key = mergeKey(action);
  const merge = key && table.lastKey === key && at - (table.lastAt || 0) < COALESCE_MS && table.past.length;
  const past = merge ? table.past : [...table.past, snapshot(table.game)].slice(-UNDO_LIMIT);
  return { game, past, lastKey: key, lastAt: at };
}

/** Step back one change (a burst of taps counts as one). */
export function undo(table) {
  if (!table.past.length) return table;
  const snap = table.past[table.past.length - 1];
  const { logLen, logTail, ...rest } = snap;
  // Recent entries can have been merged into since, so they come back from the snapshot
  const log = [...table.game.log.slice(0, logLen - logTail.length), ...logTail].map(clone);
  return { game: { ...clone(rest), log }, past: table.past.slice(0, -1), lastKey: null, lastAt: 0 };
}

export const canUndo = (table) => table.past.length > 0;

// ── Table tools ───────────────────────────────────────────────────────────────────────────

/** A random player still in the game. */
export function randomPlayer(state, rand = Math.random) {
  const alive = alivePlayers(state);
  return alive.length ? alive[Math.floor(rand() * alive.length)] : null;
}

/** A die roll, 1..sides. */
export const rollDie = (sides, rand = Math.random) => 1 + Math.floor(rand() * Math.max(2, sides));
/** 'heads' or 'tails'. */
export const flipCoin = (rand = Math.random) => (rand() < 0.5 ? 'heads' : 'tails');

/**
 * Seat layout on a phone lying flat: grid cells in player order (clockwise round the table) with
 * the rotation that turns each panel to face its player (0 bottom edge, 90 left, 180 top, 270 right).
 * Portrait has two columns with players down the sides; landscape is the same table turned a
 * quarter. { rows, cols, cells: [{ row, col, rowSpan, colSpan, rotate }] } (0-based).
 */
export function seatLayout(count, { landscape = false, rotate = true } = {}) {
  const n = Math.max(2, Math.min(MAX_PLAYERS, count | 0));
  const cell = (row, col, rowSpan, colSpan, rot) => ({ row, col, rowSpan, colSpan, rotate: rot });
  const left = (rows, from) => Array.from({ length: rows }, (_, k) => cell(from + rows - 1 - k, 0, 1, 1, 90)); // bottom to top
  const right = (rows, from) => Array.from({ length: rows }, (_, k) => cell(from + k, 1, 1, 1, 270)); // top to bottom
  let rows;
  let cells;
  if (n === 2) {
    rows = 2;
    cells = [cell(1, 0, 1, 2, 0), cell(0, 0, 1, 2, 180)];
  } else if (n % 2 === 0) {
    rows = n / 2;
    cells = [...left(rows, 0), ...right(rows, 0)];
  } else {
    const side = (n - 1) / 2;
    rows = side + 1;
    cells = [...left(side, 1), cell(0, 0, 1, 2, 180), ...right(side, 1)];
  }
  let layout = { rows, cols: 2, cells };
  if (landscape) {
    // Turn the table a quarter clockwise: the left side becomes the top
    layout = {
      rows: 2,
      cols: rows,
      cells: cells.map((c) => ({ row: c.col, col: rows - c.row - c.rowSpan, rowSpan: c.colSpan, colSpan: c.rowSpan, rotate: (c.rotate + 90) % 360 })),
    };
  }
  if (!rotate) layout.cells = layout.cells.map((c) => ({ ...c, rotate: 0 }));
  return layout;
}

// ── Next game of a match ──────────────────────────────────────────────────────────────────

/**
 * The next game of a best-of-three: same players and decks, fresh numbers, the finished game in
 * the match record. In a duel the loser of the last game chooses to play first (the usual choice).
 */
export function nextGame(state, { at, id, rand = Math.random } = {}) {
  const games = [...(state.match?.games || [])];
  if (state.result && !games.some((g) => g.id === state.id)) games.push({ n: state.gameNumber, id: state.id, winner: state.result.winner });
  const loser = state.players.length === 2 && state.result?.winner ? state.players.find((p) => p.id !== state.result.winner) : null;
  return newGame({
    config: state.config,
    players: state.players.map(({ id: pid, name, color, art, deck, me, partner }) => ({ id: pid, name, color, art, deck, me, partner })),
    clock: { mode: state.clock.mode, budgetMs: state.clock.budgetMs },
    matchId: state.matchId,
    gameNumber: state.gameNumber + 1,
    match: { games },
    firstPlayer: loser?.id || null,
  }, { at, id, rand });
}

/** The same table again from the start: a rematch outside a match, or a new match. */
export function rematch(state, { at, id, rand = Math.random } = {}) {
  return newGame({
    config: state.config,
    players: state.players.map(({ id: pid, name, color, art, deck, me, partner }) => ({ id: pid, name, color, art, deck, me, partner })),
    clock: { mode: state.clock.mode, budgetMs: state.clock.budgetMs },
  }, { at, id, rand });
}

// ── The summary a game is logged with ─────────────────────────────────────────────────────

/** The compact timeline stored with a logged game (see the header for its shape). */
export function lifeLog(state) {
  const idx = new Map(state.players.map((p, i) => [p.id, i]));
  const events = state.log.map((e) => {
    const row = [Math.round(e.t / 1000), e.p == null ? -1 : idx.get(e.p) ?? -1, e.k, e.d ?? null, e.v ?? null];
    if (e.s != null) row.push(idx.get(e.s) ?? -1, e.i ?? 0);
    return row;
  });
  return { v: 1, start: state.config.startingLife, players: state.players.map((p) => p.name), events };
}

function whoOut(state, p) {
  const by = p.out.by ? playerById(state, p.out.by) : null;
  if (p.out.reason === 'commander') return `${p.name}: commander damage${by ? ` (${by.name}${by.deck?.name ? `, ${by.deck.name}` : ''})` : ''}`;
  if (p.out.reason === 'concede') return `${p.name} conceded`;
  return `${p.name}: ${REASON_TEXT[p.out.reason] || 'out'}`;
}

/**
 * What to log for the signed-in player (see the header). `format` overrides the preset's format
 * (the web client passes the deck's own format). Null until the game ends or without a `me`.
 */
export function summarize(state, { format } = {}) {
  const me = mePlayer(state);
  if (!state.result || !me) return null;
  const r = state.result;
  const result = r.draw || !r.winner ? 'draw' : r.winner === me.id ? 'win' : 'loss';
  const n = state.players.length;
  const meIdx = indexOf(state, me.id);
  const order = state.firstPlayer
    ? Array.from({ length: n }, (_, k) => state.players[(indexOf(state, state.firstPlayer) + k) % n])
    : state.players.map((_, k) => state.players[(meIdx + k) % n]);
  const opponents = order.filter((p) => p.id !== me.id).map((p) => ({ name: p.name, deck: p.deck?.name || '', colors: p.deck?.colors || '' }));

  const turns = state.turn > 0 ? state.turn : null;
  const tags = new Set();
  const outs = state.players.filter((p) => p.out).sort((a, b) => a.out.at - b.out.at);
  const parts = [];
  const winner = r.winner ? playerById(state, r.winner) : null;
  const when = turns ? ` on turn ${turns}` : '';
  if (result === 'win') {
    parts.push(`Won${when}${r.manual && r.how === 'alt-win' ? ' with an alternate win' : ''}.`);
    for (const p of outs) if (OUT_TAGS[p.out.reason]) tags.add(OUT_TAGS[p.out.reason]);
  } else if (result === 'loss') {
    if (me.out) {
      parts.push(me.out.reason === 'concede' ? `Conceded${when}.` : `Lost${when} to ${REASON_TEXT[me.out.reason] || 'the table'}.`);
      if (OUT_TAGS[me.out.reason]) tags.add(OUT_TAGS[me.out.reason]);
    } else {
      parts.push(`Lost${when}${r.manual && r.how === 'alt-win' ? ' to an alternate win' : ''}.`);
    }
    if (winner) parts.push(`${winner.name}${winner.deck?.name ? ` (${winner.deck.name})` : ''} won.`);
  } else {
    parts.push(`Draw${when}.`);
  }
  if (r.manual && END_TAGS[r.how]) tags.add(END_TAGS[r.how]);
  const others = outs.filter((p) => p.id !== me.id).map((p) => whoOut(state, p));
  if (others.length) parts.push(`${others.join('; ')}.`);

  const preset = PRESETS[state.config.format];
  return {
    result,
    players: n * (state.config.teamSize || 1),
    seat: seatOf(state, me.id),
    opponents,
    turns,
    how: parts.join(' ').slice(0, 500),
    tags: [...tags],
    format: format ?? preset?.logFormat ?? null,
    played_at: new Date(state.startedAt).toISOString(),
    source: 'counter',
    duration_seconds: durationSeconds(state, state.endedAt ?? state.startedAt),
    life_log: lifeLog(state),
    match_id: state.matchId || null,
    game_number: state.matchId ? state.gameNumber : null,
    client_ref: state.id,
  };
}
