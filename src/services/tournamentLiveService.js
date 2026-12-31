/**
 * The public page of a tournament, or of an event with all its drafts: its link, the names players pick
 * on their phones, and the results they report. The link's token is the only credential for looking. To
 * report, a phone also holds a secret it made up itself, tied to the one name it picked.
 *
 * A draft that had a link of its own before it came into an event keeps it. Its phones are the event's from
 * then on, so a name picked on either page counts on both.
 */
import crypto from 'crypto';
import db from '../db/connection.js';
import { cleanTournament, progress } from '../../shared/tournament.js';
import { HOST, accessTo, applyOps, note } from './tournamentService.js';
import { scopeOf, whoOf } from './eventEntries.js';
import { eventAccess } from './eventService.js';
import { addOwnName, voteFromPhone } from './cubeVoteService.js';
import { hasVotes, ownVotes, publicVotes } from './cubeVotes.js';

const fail = (statusCode, message, extra) => Object.assign(new Error(message), { statusCode, ...extra });
const hash = (secret) => crypto.createHash('sha256').update(secret).digest('hex');
/** 128 bits at least, whether it's our token or a phone's secret. */
const isSecret = (v) => typeof v === 'string' && /^[\w-]{22,64}$/.test(v);

const eventScope = (row) => ({
  key: 'event_id', table: 'events', id: row.id, here: (person) => person,
  there: (person) => db.get(`SELECT id FROM event_players WHERE event_id = ? AND id = ?`, [row.id, person])?.id ?? null,
});
/** Players whose name a phone holds, by their ids on this page. */
const pickedIn = (scope) => [...new Set(db.all(`SELECT player_id FROM tournament_seats WHERE ${scope.key} = ?`, [scope.id]).map((s) => scope.here(s.player_id)))].filter((p) => p != null);

// ---- The organizer's side -------------------------------------------------------------------

/** The same for a tournament and for an event. `key`: the column of what's written down about it. */
function sharing({ table, key, access, scope, nameOf }) {
  /** { token: null while the link is off, reporting, names: can phones pick one, picked: [ids of players whose name a phone holds] } */
  function getShare(userId, id) {
    const { row } = access(userId, id, HOST);
    return { token: row.share_token, reporting: !!row.reporting, names: takesNames(table === 'events' ? 'event' : 'tournament', row), picked: pickedIn(scope(row)) };
  }

  /** Any of { on, replace: true, reporting }. A replaced or turned off link stops working at once. */
  function setShare(userId, id, { on, replace, reporting } = {}) {
    const { row, actor } = access(userId, id, HOST);
    let token = row.share_token;
    if (on && !token && row.event_id) throw fail(409, "This is a draft in an event. Share the event's page instead");
    if (on === false) token = null;
    else if ((on && !token) || (replace && token)) token = crypto.randomBytes(16).toString('base64url');
    db.transaction(() => {
      db.run(`UPDATE ${table} SET share_token = ?, reporting = ?, live_rev = live_rev + 1 WHERE id = ?`,
        [token, (typeof reporting === 'boolean' ? reporting : row.reporting) ? 1 : 0, row.id]);
      if (token !== row.share_token) {
        db.run(`DELETE FROM tournament_seats WHERE ${key} = ?`, [row.id]);
        note(row.id, actor, !token ? 'Turned off the public link' : row.share_token ? 'Replaced the public link' : 'Turned on the public link', null, key);
      }
      if (typeof reporting === 'boolean' && reporting !== !!row.reporting) note(row.id, actor, reporting ? 'Let players report results' : 'Stopped players reporting results', null, key);
    });
    return getShare(userId, id);
  }

  /** Let another phone pick this name. The one that had it can't report any more. */
  function freeName(userId, id, playerId) {
    const { row, actor } = access(userId, id, HOST);
    if (dropSeats(scope(row), 'player_id', scope(row).there(playerId))) note(row.id, actor, `Freed the name ${nameOf(row, playerId)}, so another phone can pick it`, null, key);
    return getShare(userId, id);
  }
  return { getShare, setShare, freeName };
}

export const tournamentShare = sharing({
  table: 'tournaments', key: 'tournament_id', access: accessTo, scope: scopeOf, nameOf: (row, id) => JSON.parse(row.data).players.find((p) => p.id === id)?.name,
});
export const eventShare = sharing({
  table: 'events', key: 'event_id', access: eventAccess, scope: eventScope, nameOf: (row, id) => db.get(`SELECT name FROM event_players WHERE event_id = ? AND id = ?`, [row.id, id])?.name,
});

// ---- The players' side ----------------------------------------------------------------------

function dropSeats(scope, column, value) {
  const { changes } = db.run(`DELETE FROM tournament_seats WHERE ${scope.key} = ? AND ${column} = ?`, [scope.id, value]);
  if (changes) db.run(`UPDATE ${scope.table} SET live_rev = live_rev + 1 WHERE id = ?`, [scope.id]);
  return changes > 0;
}

/** What a public link is for: { kind: 'tournament' | 'event', row }. */
export function sharedRow(token) {
  const secret = isSecret(token);
  const row = secret && db.get(`SELECT t.*, e.live_rev AS event_live FROM tournaments t LEFT JOIN events e ON e.id = t.event_id WHERE t.share_token = ?`, [token]);
  if (row) return { kind: 'tournament', row, scope: scopeOf(row) };
  const event = secret && db.get(`SELECT * FROM events WHERE share_token = ?`, [token]);
  if (event) return { kind: 'event', row: event, scope: eventScope(event) };
  throw fail(404, 'This link is no longer active', { gone: true });
}

/** The player whose name this phone holds, by their id where the phones are kept. */
const seatOf = (scope, secret) => (isSecret(secret)
  ? db.get(`SELECT player_id FROM tournament_seats WHERE ${scope.key} = ? AND device = ?`, [scope.id, hash(secret)])?.player_id ?? null
  : null);

/** Does another phone than this one hold the player's name? `player` is an id where the phones are kept. */
export const heldByAnother = (scope, player, secret) => seatOf(scope, secret) !== player
  && !!db.get(`SELECT 1 FROM tournament_seats WHERE ${scope.key} = ? AND player_id = ?`, [scope.id, player]);

/** Keeps the last `max` answers of `make`: sixty phones ask for the same thing. */
function remember(max, make) {
  const kept = new Map(); // key -> { v, value }
  return (key, v, ...args) => {
    if (kept.get(key)?.v === v) return kept.get(key).value;
    const value = make(...args);
    kept.delete(key);
    kept.set(key, { v, value });
    if (kept.size > max) kept.delete(kept.keys().next().value);
    return value;
  };
}

/** Exactly what the page shows of a tournament. Nothing here may say who runs it or who anyone's account is. */
function shown(row) {
  const t = cleanTournament(JSON.parse(row.data));
  const { current, total } = progress(t);
  return {
    name: t.name, phase: t.phase, round: current, rounds: total, timerMinutes: t.timerMinutes, timer: t.timer, topCut: t.topCut,
    format: t.format, untimed: t.untimed, playoff: t.playoff, teams: t.teams,
    players: t.players.map(({ id, name, dropped, late }) => ({ id, name, dropped, late })),
    matches: t.matches.map(({ round, table, seat_a, seat_b, wins_a, wins_b, draws, reported, by, other }) => (
      { round, table, seat_a, seat_b, wins_a, wins_b, draws, reported, by, other })),
  };
}

const versionOf = (row) => `${row.id}.${row.rev}.${row.live_rev}${row.event_id ? `.${row.event_live}` : ''}`;
const pageOf = remember(50, (row, scope) => ({ v: versionOf(row), ...shown(row), reporting: !!row.reporting, picked: row.reporting ? pickedIn(scope) : [] }));

/** An event's version: its own, and every draft's. A phone that has all but one draft only gets that one. */
const eventVersion = (row, drafts) => [`e${row.id}.${row.rev}.${row.live_rev}`, ...drafts.map((d) => `${d.id}.${d.rev}`)].join('~');
/** Phones hold names to report results, and to vote on cubes. */
const takesNames = (kind, row) => !!row.reporting || (kind === 'event' && hasVotes(row.id));
const headOf = remember(50, (row, v) => ({
  v, event: true, name: row.name, reporting: !!row.reporting, names: takesNames('event', row), picked: takesNames('event', row) ? pickedIn(eventScope(row)) : [],
  votes: publicVotes(row.id),
  people: db.all(`SELECT id, name, gone FROM event_players WHERE event_id = ? ORDER BY id`, [row.id]).map((p) => ({ ...p, gone: !!p.gone })),
}));
/** A draft on the event's page. `who`: which person each player is. */
const draftOf = remember(400, (id) => ({ ...shown(db.get(`SELECT data FROM tournaments WHERE id = ?`, [id])), who: whoOf(id) }));

function eventPage(row, scope, v, rest) {
  const drafts = db.all(`SELECT t.id, t.rev, t.counts, s.starts_at AS startsAt, c.name AS cube FROM tournaments t
    LEFT JOIN event_slots s ON s.id = t.slot_id LEFT JOIN tournament_cubes c ON c.id = t.cube_id WHERE t.event_id = ? ORDER BY t.id`, [row.id]);
  const now = eventVersion(row, drafts);
  if (v === now) return { v, same: true, ...rest };
  const has = new Set(String(v ?? '').split('~'));
  return {
    ...headOf(row.id, now, row, now), ...rest,
    drafts: drafts.map(({ rev, ...d }) => ({ ...d, counts: !!d.counts, ...(has.has(`${d.id}.${rev}`) ? { same: true } : draftOf(d.id, rev, d.id)) })),
  };
}

/**
 * The page for a phone that has version `v` of it: { same: true } when nothing changed. `now` is for
 * the clock, `you` the player whose name this phone holds. An event's drafts are { same: true } where the
 * phone has them already.
 */
export function readLive(token, { v, secret } = {}) {
  const { kind, row, scope } = sharedRow(token);
  const mine = seatOf(scope, secret);
  const rest = { now: Date.now(), you: mine == null ? null : scope.here(mine) };
  // What this phone's player ranked is only ever told to that phone, and beside the version, which is the same for all
  if (kind === 'event') return eventPage(row, scope, v, { ...rest, mine: mine == null ? {} : ownVotes(row.id, mine) });
  return v === versionOf(row) ? { v, same: true, ...rest } : { ...pageOf(token, versionOf(row), row, scope), ...rest };
}

/** Pick a name for this phone, letting go of any other it had. */
export function pickName(token, { secret, player, v } = {}) {
  const { kind, row, scope } = sharedRow(token);
  if (!takesNames(kind, row)) throw fail(403, `Players can't report results in this ${kind}`);
  if (!isSecret(secret)) throw fail(400, 'secret is required');
  const id = Number(player);
  const known = kind === 'event' || JSON.parse(row.data).players.some((p) => p.id === id);
  const theirs = known ? scope.there(id) : null;
  if (theirs == null) throw fail(400, `That player is no longer in the ${kind}`);
  if (heldByAnother(scope, theirs, secret)) throw fail(409, 'Another phone already picked that name');
  if (seatOf(scope, secret) !== theirs) {
    db.transaction(() => {
      dropSeats(scope, 'device', hash(secret));
      db.run(`INSERT INTO tournament_seats (${scope.key}, player_id, device) VALUES (?, ?, ?)`, [scope.id, theirs, hash(secret)]);
      db.run(`UPDATE ${scope.table} SET live_rev = live_rev + 1 WHERE id = ?`, [scope.id]);
    });
  }
  return readLive(token, { secret, v });
}

export function letGoOfName(token, { secret, v } = {}) {
  const { scope } = sharedRow(token);
  if (isSecret(secret)) dropSeats(scope, 'device', hash(secret));
  return readLive(token, { secret, v });
}

/** A result from a player: { id, round, opponent, score: [mine, theirs, draws] }, and on an event's page the `draft`. */
export function reportResult(token, { secret, id, draft, round, opponent, score, v } = {}) {
  const { kind, row, scope } = sharedRow(token);
  if (!row.reporting) throw fail(403, `Players can't report results in this ${kind}`);
  const mine = seatOf(scope, secret);
  if (mine == null) throw fail(403, 'Pick your name first');
  const played = kind === 'event' ? db.get(`SELECT id, event_id FROM tournaments WHERE id = ? AND event_id = ?`, [Number(draft) || 0, row.id]) : row;
  if (!played) throw fail(409, 'That draft is no longer in the event');
  const player = scopeOf(played).here(mine);
  if (player == null) throw fail(kind === 'event' ? 409 : 403, "You're not in that draft");
  const [{ error }] = applyOps(played.id, [{ type: 'report', id, round, opponent, score }], { role: 'player', player });
  if (error) throw fail(409, error);
  return readLive(token, { secret, v });
}

// ---- Cube votes, on an event's page ----

function votingAt(token, secret) {
  const { kind, row, scope } = sharedRow(token);
  if (kind !== 'event') throw fail(404, 'There is no cube vote here');
  return { row, mine: seatOf(scope, secret) };
}
/** Which cubes this phone's player wants to play: { op, playing, ranks: [ids, best first], avoids: [ids] }. */
export function voteOnCubes(token, { secret, vote, op, playing, ranks, avoids, v } = {}) {
  const { row, mine } = votingAt(token, secret);
  if (mine == null) throw fail(403, 'Pick your name first');
  db.transaction(() => voteFromPhone(row.id, vote, mine, { op, playing, ranks, avoids }));
  return readLive(token, { secret, v });
}
/** Someone who isn't on the list yet: { name }. They're on it from now on, and this phone goes by that name. */
export function joinByName(token, { secret, name, v } = {}) {
  const { row, mine } = votingAt(token, secret);
  if (!isSecret(secret)) throw fail(400, 'secret is required');
  if (mine != null) throw fail(409, 'This phone has a name already');
  db.transaction(() => {
    db.run(`INSERT INTO tournament_seats (event_id, player_id, device) VALUES (?, ?, ?)`, [row.id, addOwnName(row.id, name), hash(secret)]);
    db.run(`UPDATE events SET live_rev = live_rev + 1 WHERE id = ?`, [row.id]);
  });
  return readLive(token, { secret, v });
}
