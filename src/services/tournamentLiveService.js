/**
 * The public tournament page: its link, the names players pick on their phones, and the results they
 * report. The link's token is the only credential for looking. To report, a phone also holds a secret
 * it made up itself, tied to the one name it picked.
 */
import crypto from 'crypto';
import db from '../db/connection.js';
import { cleanTournament, progress } from '../../shared/tournament.js';
import { HOST, accessTo, applyOps, note } from './tournamentService.js';

const fail = (statusCode, message, extra) => Object.assign(new Error(message), { statusCode, ...extra });
const hash = (secret) => crypto.createHash('sha256').update(secret).digest('hex');
/** 128 bits at least, whether it's our token or a phone's secret. */
const isSecret = (v) => typeof v === 'string' && /^[\w-]{22,64}$/.test(v);

// ---- The organizer's side -------------------------------------------------------------------

/** { token: null while the link is off, reporting, picked: [ids of players whose name a phone holds] } */
export function getShare(userId, id) {
  const { row } = accessTo(userId, id, HOST);
  return {
    token: row.share_token,
    reporting: !!row.reporting,
    picked: db.all(`SELECT player_id FROM tournament_seats WHERE tournament_id = ?`, [row.id]).map((s) => s.player_id),
  };
}

/** Any of { on, replace: true, reporting }. A replaced or turned off link stops working at once. */
export function setShare(userId, id, { on, replace, reporting } = {}) {
  const { row, actor } = accessTo(userId, id, HOST);
  let token = row.share_token;
  if (on === false) token = null;
  else if ((on && !token) || (replace && token)) token = crypto.randomBytes(16).toString('base64url');
  db.transaction(() => {
    db.run(`UPDATE tournaments SET share_token = ?, reporting = ?, live_rev = live_rev + 1 WHERE id = ?`,
      [token, (typeof reporting === 'boolean' ? reporting : row.reporting) ? 1 : 0, row.id]);
    if (token !== row.share_token) {
      db.run(`DELETE FROM tournament_seats WHERE tournament_id = ?`, [row.id]);
      note(row.id, actor, !token ? 'Turned off the public link' : row.share_token ? 'Replaced the public link' : 'Turned on the public link');
    }
    if (typeof reporting === 'boolean' && reporting !== !!row.reporting) note(row.id, actor, reporting ? 'Let players report results' : 'Stopped players reporting results');
  });
  return getShare(userId, id);
}

/** Let another phone pick this name. The one that had it can't report any more. */
export function freeName(userId, id, playerId) {
  const { row, actor } = accessTo(userId, id, HOST);
  const name = JSON.parse(row.data).players.find((p) => p.id === playerId)?.name;
  if (dropSeats(row.id, `player_id = ?`, playerId)) note(row.id, actor, `Freed the name ${name}, so another phone can pick it`);
  return getShare(userId, id);
}

// ---- The players' side ----------------------------------------------------------------------

function dropSeats(tournamentId, where, value) {
  const { changes } = db.run(`DELETE FROM tournament_seats WHERE tournament_id = ? AND ${where}`, [tournamentId, value]);
  if (changes) db.run(`UPDATE tournaments SET live_rev = live_rev + 1 WHERE id = ?`, [tournamentId]);
  return changes > 0;
}

export function sharedRow(token) {
  const row = isSecret(token) && db.get(`SELECT * FROM tournaments WHERE share_token = ?`, [token]);
  if (!row) throw fail(404, 'This link is no longer active', { gone: true });
  return row;
}
const seatOf = (row, secret) => (isSecret(secret)
  ? db.get(`SELECT player_id FROM tournament_seats WHERE tournament_id = ? AND device = ?`, [row.id, hash(secret)])?.player_id ?? null
  : null);

/** Does another phone than this one hold the player's name? */
export const heldByAnother = (row, player, secret) => {
  const device = db.get(`SELECT device FROM tournament_seats WHERE tournament_id = ? AND player_id = ?`, [row.id, player])?.device;
  return !!device && !(isSecret(secret) && device === hash(secret));
};

const pages = new Map(); // token -> { v, page }: sixty phones ask for the same thing
const versionOf = (row) => `${row.id}.${row.rev}.${row.live_rev}`;

/** Exactly what the page shows. Nothing here may say who runs the tournament or who anyone's account is. */
function pageOf(row) {
  const v = versionOf(row);
  const kept = pages.get(row.share_token);
  if (kept?.v === v) return kept.page;
  const t = cleanTournament(JSON.parse(row.data));
  const { current, total } = progress(t);
  const page = {
    v, name: t.name, phase: t.phase, round: current, rounds: total, timerMinutes: t.timerMinutes, timer: t.timer, topCut: t.topCut,
    format: t.format, untimed: t.untimed, playoff: t.playoff, teams: t.teams,
    players: t.players.map(({ id, name, dropped, late }) => ({ id, name, dropped, late })),
    matches: t.matches.map(({ round, table, seat_a, seat_b, wins_a, wins_b, draws, reported, by, other }) => (
      { round, table, seat_a, seat_b, wins_a, wins_b, draws, reported, by, other })),
    reporting: !!row.reporting,
    picked: row.reporting ? db.all(`SELECT player_id FROM tournament_seats WHERE tournament_id = ?`, [row.id]).map((s) => s.player_id) : [],
  };
  pages.delete(row.share_token);
  pages.set(row.share_token, { v, page });
  if (pages.size > 50) pages.delete(pages.keys().next().value);
  return page;
}

/**
 * The page for a phone that has version `v` of it: { same: true } when nothing changed. `now` is for
 * the clock, `you` the player whose name this phone holds.
 */
export function readLive(token, { v, secret } = {}) {
  const row = sharedRow(token);
  const rest = { now: Date.now(), you: seatOf(row, secret) };
  return v === versionOf(row) ? { v, same: true, ...rest } : { ...pageOf(row), ...rest };
}

/** Pick a name for this phone, letting go of any other it had. */
export function pickName(token, { secret, player } = {}) {
  const row = sharedRow(token);
  if (!row.reporting) throw fail(403, "Players can't report results in this tournament");
  if (!isSecret(secret)) throw fail(400, 'secret is required');
  const id = Number(player);
  if (!JSON.parse(row.data).players.some((p) => p.id === id)) throw fail(400, 'That player is no longer in the tournament');
  if (heldByAnother(row, id, secret)) throw fail(409, 'Another phone already picked that name');
  if (seatOf(row, secret) !== id) {
    db.transaction(() => {
      dropSeats(row.id, `device = ?`, hash(secret));
      db.run(`INSERT INTO tournament_seats (tournament_id, player_id, device) VALUES (?, ?, ?)`, [row.id, id, hash(secret)]);
      db.run(`UPDATE tournaments SET live_rev = live_rev + 1 WHERE id = ?`, [row.id]);
    });
  }
  return readLive(token, { secret });
}

export function letGoOfName(token, { secret } = {}) {
  const row = sharedRow(token);
  if (isSecret(secret)) dropSeats(row.id, `device = ?`, hash(secret));
  return readLive(token, { secret });
}

/** A result from a player: { id, round, opponent, score: [mine, theirs, draws] }. */
export function reportResult(token, { secret, id, round, opponent, score } = {}) {
  const row = sharedRow(token);
  if (!row.reporting) throw fail(403, "Players can't report results in this tournament");
  const player = seatOf(row, secret);
  if (player == null) throw fail(403, 'Pick your name first');
  const [{ error }] = applyOps(row.id, [{ type: 'report', id, round, opponent, score }], { role: 'player', player });
  if (error) throw fail(409, error);
  return readLive(token, { secret });
}
