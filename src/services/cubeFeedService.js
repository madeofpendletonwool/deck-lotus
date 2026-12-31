/**
 * The cube a tournament is played with, and its results in that cube's Events (cubeEventService.js), so
 * nobody types them twice and they count in the cube's win rates.
 *
 * When play starts with one of the owner's own cubes, an ordinary cube event is made with a seat for each
 * player. From then on every change to the tournament brings its players and matches up to date: seats
 * and matches keep their ids, so a result is corrected and never doubled. Only names, who dropped and
 * matches come from here. Decks, photos, notes, the event's own name and its date belong to the cube's side
 * and are never touched.
 *
 * Playoffs and team drafts count too: they are matches between two decks drafted from the cube. A
 * substitute plays on with the deck of whoever left, so they share its seat. What nobody played (a
 * match someone left) stays out, and a match with two scores waits until it's settled.
 */
import db from '../db/connection.js';
import { MAX_CUBES, cleanName, nameKey } from '../../shared/event.js';
import { holderOf, isTeam, podTeams } from '../../shared/teams.js';
import { cleanTournament, inBracket, roundsOf } from '../../shared/tournament.js';

const fail = (statusCode, message) => Object.assign(new Error(message), { statusCode });
const MAX_SEATS = 64; // a cube event's

const rowOf = (id) => db.get(`SELECT t.*, c.deck_id, c.name AS cube_name, c.event_id AS cube_shared, e.name AS event_name FROM tournaments t
  LEFT JOIN tournament_cubes c ON c.id = t.cube_id LEFT JOIN events e ON e.id = t.event_id WHERE t.id = ?`, [id]);

// ---- Which cube -----------------------------------------------------------------------------

/** One of the owner's cubes by deck id, as { name, deckId }. */
function ownCube(userId, deckId) {
  const deck = db.get(`SELECT id, name FROM decks WHERE id = ? AND user_id = ? AND format = 'cube'`, [Number(deckId) || 0, userId]);
  if (!deck) throw fail(404, 'Cube not found');
  return { name: cleanName(deck.name, 80) || 'Cube', deckId: deck.id };
}

/** The event's cube that this is, or a new one on its list. */
export function eventCube(event, { name, deckId = null }) {
  const cubes = db.all(`SELECT * FROM tournament_cubes WHERE event_id = ?`, [event.id]);
  const same = cubes.find((c) => (deckId ? c.deck_id === deckId : !c.deck_id && nameKey(c.name) === nameKey(name)));
  if (same) return same.id;
  if (cubes.length >= MAX_CUBES) throw fail(400, `An event can have ${MAX_CUBES} cubes at most`);
  return Number(db.run(`INSERT INTO tournament_cubes (user_id, event_id, name, deck_id) VALUES (?, ?, ?, ?)`, [event.user_id, event.id, name, deckId]).lastInsertRowid);
}

/** What a cube is that somebody chose, as { name, deckId }: { deckId } of the owner's own, which only the owner may bring, or { name }. */
function newCube(ownerId, cube, owner) {
  if (cube.deckId != null && !owner) throw fail(403, 'Only the owner can use one of their own cubes');
  const chosen = cube.deckId != null ? ownCube(ownerId, cube.deckId) : { name: cleanName(cube.name, 80), deckId: null };
  if (!chosen.name) throw fail(400, 'A cube needs a name');
  return chosen;
}
/** The id on the event's list of a cube somebody chose for it: { id } of one that is there, or anything newCube takes. */
export function chooseCube(event, cube, { owner }) {
  if (cube.id == null) return eventCube(event, newCube(event.user_id, cube, owner));
  const known = db.get(`SELECT id FROM tournament_cubes WHERE id = ? AND event_id = ?`, [Number(cube.id) || 0, event.id]);
  if (!known) throw fail(404, 'That cube is no longer on the list');
  return known.id;
}

/**
 * `cube`: null, { id } from the event's list, { deckId } for one of the owner's own, which only the
 * owner may bring (`owner`), or { name } of any other. The feed goes along with it.
 */
export function setCube(tournamentId, cube, { owner }) {
  const row = rowOf(tournamentId);
  let id = null;
  if (cube?.id != null) {
    const known = db.get(`SELECT id FROM tournament_cubes WHERE id = ? AND (id = ? OR event_id = ?)`, [Number(cube.id) || 0, row.cube_id, row.event_id]);
    if (!known) throw fail(404, 'That cube is no longer on the list');
    ({ id } = known);
  } else if (cube) {
    const chosen = newCube(row.user_id, cube, owner);
    if (row.event_id) id = eventCube({ id: row.event_id, user_id: row.user_id }, chosen);
    else id = Number(db.run(`INSERT INTO tournament_cubes (user_id, name, deck_id) VALUES (?, ?, ?)`, [row.user_id, chosen.name, chosen.deckId]).lastInsertRowid);
  }
  if (id === row.cube_id) return;
  const deck = id && db.get(`SELECT deck_id FROM tournament_cubes WHERE id = ?`, [id]).deck_id;
  if (deck !== row.deck_id) letGo(row);
  db.run(`UPDATE tournaments SET cube_id = ? WHERE id = ?`, [id, row.id]);
  if (row.cube_id && !row.cube_shared) db.run(`DELETE FROM tournament_cubes WHERE id = ?`, [row.cube_id]);
}

// ---- The cube's record ----------------------------------------------------------------------

/** Has nobody added anything to this record on the cube's side? */
const untouched = (eventId) => !db.get(`SELECT 1 FROM cube_events WHERE id = ? AND notes IS NOT NULL
  UNION ALL SELECT 1 FROM cube_event_photos WHERE event_id = ?
  UNION ALL SELECT 1 FROM cube_event_seats WHERE event_id = ? AND (COALESCE(main, '[]') <> '[]' OR COALESCE(side, '[]') <> '[]' OR picks IS NOT NULL OR notes IS NOT NULL)`, [eventId, eventId, eventId]);

/** The tournament stops keeping its record up to date. One without anything in it but results goes, unless `keep`. */
export function letGo(row, { keep = false } = {}) {
  db.run(`DELETE FROM tournament_cube_seats WHERE tournament_id = ?`, [row.id]);
  if (row.cube_event_id == null) return;
  db.run(`UPDATE tournaments SET cube_event_id = NULL WHERE id = ?`, [row.id]);
  const played = db.get(`SELECT 1 FROM cube_event_matches WHERE event_id = ? AND reported = 1 AND seat_b IS NOT NULL`, [row.cube_event_id]);
  if (untouched(row.cube_event_id) && !(keep && played)) db.run(`DELETE FROM cube_events WHERE id = ?`, [row.cube_event_id]);
}

/** One for each deck: [{ player: whose it was first, players, name, dropped }], in seat order. */
function decksOf(t) {
  const player = new Map(t.players.map((p) => [p.id, p]));
  if (!isTeam(t)) return t.players.map((p) => ({ player: p.id, players: [p.id], name: p.name, dropped: p.dropped }));
  return podTeams(t).flatMap(([a, b]) => [0, 1, 2].flatMap((seat) => [a, b].map((team) => t.teams[team].seats[seat])))
    .map((held) => ({ player: held[0], players: held, name: [...new Set(held)].map((id) => player.get(id).name).join(' / '), dropped: player.get(holderOf(held)).dropped }));
}

/** The matches as a cube event has them, by player: what was played, and while it's going on what is still to come. */
function matchesOf(t) {
  const gone = new Set(t.players.filter((p) => p.dropped).map((p) => p.id));
  return t.matches.filter((m) => m.reported || (t.phase === 'playing' && !((isTeam(t) || inBracket(t, m.round)) && (gone.has(m.seat_a) || gone.has(m.seat_b)))))
    .map((m) => (m.reported && !m.other ? { ...m, reported: 1 } : { ...m, wins_a: 0, wins_b: 0, draws: 0, reported: 0 }));
}

/** `day`: YYYY-MM-DD where the organizer is, for a new record. */
export function feedCube(tournamentId, day = null) {
  const row = rowOf(tournamentId);
  if (!row?.deck_id || !row.feeds) return;
  try {
    db.transaction(() => feed(row, day));
  } catch (error) {
    // A result has to be stored whatever happens on the cube's side
    console.error('Cube events from a tournament:', error.stack);
  }
}

function feed(row, day) {
  const t = cleanTournament(JSON.parse(row.data));
  let id = row.cube_event_id;
  if (t.phase === 'setup') {
    if (id == null) return;
    if (untouched(id)) letGo(row);
    else db.run(`DELETE FROM cube_event_matches WHERE event_id = ?`, [id]);
    return;
  }
  const decks = decksOf(t);
  if (decks.length > MAX_SEATS) return;
  if (id == null) {
    const name = [row.event_name, t.name || (row.event_name ? 'Draft' : 'Tournament')].filter(Boolean).join(': ').slice(0, 100);
    const date = /^\d{4}-\d{2}-\d{2}$/.test(day ?? '') ? day : row.created_at.slice(0, 10);
    id = Number(db.run(`INSERT INTO cube_events (deck_id, name, event_date) VALUES (?, ?, ?)`, [row.deck_id, name, date]).lastInsertRowid);
    db.run(`UPDATE tournaments SET cube_event_id = ? WHERE id = ?`, [id, row.id]);
  }
  let changed = false;
  // A trophy is for playing every round without a loss, so it has to be the rounds there really were
  const rounds = t.format === 'single' ? 0 : t.phase === 'done' ? Math.max(...t.matches.map((m) => m.round)) : roundsOf(t);
  const write = (sql, params) => { changed = db.run(sql, params).changes > 0 || changed; };

  write(`UPDATE cube_events SET rounds = ? WHERE id = ? AND rounds <> ?`, [rounds, id, rounds]);

  const seats = new Map(db.all(`SELECT l.player_id, s.* FROM tournament_cube_seats l JOIN cube_event_seats s ON s.id = l.seat_id WHERE l.tournament_id = ?`, [row.id]).map((s) => [s.player_id, s]));
  const seatOf = new Map(); // every player -> their seat's id
  for (const [i, d] of decks.entries()) {
    const seat = seats.get(d.player);
    const fields = [i + 1, d.name.slice(0, 60), d.dropped ? 1 : 0];
    let seatId = seat?.id;
    if (!seat) {
      seatId = Number(db.run(`INSERT INTO cube_event_seats (event_id, seat, player, main, side, dropped) VALUES (?, ?, ?, '[]', '[]', ?)`, [id, ...fields]).lastInsertRowid);
      db.run(`INSERT INTO tournament_cube_seats (tournament_id, player_id, seat_id) VALUES (?, ?, ?)`, [row.id, d.player, seatId]);
      changed = true;
    } else if (seat.seat !== fields[0] || seat.player !== fields[1] || seat.dropped !== fields[2]) {
      write(`UPDATE cube_event_seats SET seat = ?, player = ?, dropped = ? WHERE id = ?`, [...fields, seatId]);
    }
    for (const p of d.players) seatOf.set(p, seatId);
  }
  for (const [player, seat] of seats) {
    if (decks.some((d) => d.player === player)) continue;
    db.run(`DELETE FROM tournament_cube_seats WHERE tournament_id = ? AND player_id = ?`, [row.id, player]);
    // A deck somebody typed in stays, even when its player is taken out
    write(`DELETE FROM cube_event_seats WHERE id = ? AND COALESCE(main, '[]') = '[]' AND COALESCE(side, '[]') = '[]' AND picks IS NULL AND notes IS NULL
      AND NOT EXISTS (SELECT 1 FROM cube_event_photos WHERE seat_id = cube_event_seats.id)`, [seat.id]);
  }

  const key = (m) => `${m.round}:${m.seat_a}:${m.seat_b ?? ''}`;
  const stored = new Map(db.all(`SELECT * FROM cube_event_matches WHERE event_id = ?`, [id]).map((m) => [key(m), m]));
  for (const m of matchesOf(t)) {
    const next = { ...m, seat_a: seatOf.get(m.seat_a), seat_b: m.seat_b == null ? null : seatOf.get(m.seat_b) };
    const was = stored.get(key(next));
    stored.delete(key(next));
    const score = [next.wins_a, next.wins_b, next.draws, next.reported];
    if (!was) write(`INSERT INTO cube_event_matches (event_id, round, seat_a, seat_b, wins_a, wins_b, draws, reported) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, [id, next.round, next.seat_a, next.seat_b, ...score]);
    else if (JSON.stringify(score) !== JSON.stringify([was.wins_a, was.wins_b, was.draws, was.reported])) write(`UPDATE cube_event_matches SET wins_a = ?, wins_b = ?, draws = ?, reported = ? WHERE id = ?`, [...score, was.id]);
  }
  for (const m of stored.values()) write(`DELETE FROM cube_event_matches WHERE id = ?`, [m.id]);
  if (changed) db.run(`UPDATE cube_events SET updated_at = CURRENT_TIMESTAMP WHERE id = ?`, [id]);
}

/** The tournament that keeps a cube event up to date, as { id, name, event }, or null. */
export function feederOf(cubeEventId) {
  const row = db.get(`SELECT t.id, t.data ->> 'name' AS name, t.event_id AS event FROM tournaments t WHERE t.cube_event_id = ?`, [cubeEventId]);
  return row ?? null;
}
/** Its record was deleted on the cube's side: don't bring it back with the next result. */
export const stopFeeding = (cubeEventId) => db.run(`UPDATE tournaments SET feeds = 0 WHERE cube_event_id = ?`, [cubeEventId]);
