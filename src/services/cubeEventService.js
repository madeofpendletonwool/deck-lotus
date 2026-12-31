/**
 * Cube event records: events, the seats at each (player, pool, built deck, data-quality flags)
 * and their matches. Analysis happens in the browser (client/src/utils/cubeEvents.js); this
 * keeps the records and hands them back with the card data the analysis needs.
 *
 * An event can come from a tournament (cubeFeedService.js). Its players and matches are the tournament's then,
 * and only change there; decks, photos, notes, name and date are entered here as always.
 */
import db from '../db/connection.js';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { parseDeckList } from './importService.js';
import { resolveCardNames } from './cardService.js';
import { pairNextRound, roundStatus } from '../../shared/swiss.js';
import { feederOf, stopFeeding } from './cubeFeedService.js';

const KINDS = new Set(['draft', 'sealed', 'other']);
const SOURCES = new Set(['manual', 'bots', 'import']);
const MAX_SEATS = 64;
const MAX_EVENTS = 2000;
const MAX_LIST = 200; // distinct cards in a deck or pool
const MAX_PICKS = 120;

const bad = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });

function ownedCube(deckId, userId) {
  const deck = db.get(`SELECT id, format FROM decks WHERE id = ? AND user_id = ?`, [deckId, userId]);
  if (!deck) throw bad('Deck not found or access denied', 404);
  return deck;
}

function ownedEvent(deckId, userId, eventId) {
  ownedCube(deckId, userId);
  const event = db.get(`SELECT * FROM cube_events WHERE id = ? AND deck_id = ?`, [eventId, deckId]);
  if (!event) throw bad('Event not found', 404);
  return event;
}

/** The same, for a change to its players or matches: not when a tournament looks after those. */
function ownResults(deckId, userId, eventId) {
  const event = ownedEvent(deckId, userId, eventId);
  if (feederOf(eventId)) throw bad('The players and results of this event come from a tournament. Change them there', 409);
  return event;
}

function eventSeat(eventId, seatId) {
  const seat = db.get(`SELECT * FROM cube_event_seats WHERE id = ? AND event_id = ?`, [seatId, eventId]);
  if (!seat) throw bad('Seat not found', 404);
  return seat;
}

const touch = (eventId) => db.run(`UPDATE cube_events SET updated_at = CURRENT_TIMESTAMP WHERE id = ?`, [eventId]);

const text = (value, max) => {
  const s = String(value ?? '').trim();
  return s ? s.slice(0, max) : null;
};
const flag = (value, fallback) => (value === undefined ? fallback : value ? 1 : 0);
const int = (value, min, max, fallback) => {
  const n = parseInt(value, 10);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
};
const isoDate = (value) => {
  const s = String(value ?? '').trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
};
const parseJson = (raw, fallback) => {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
};

/** [[name, qty]] from either [[name, qty]], [{ name, quantity }] or [name]. */
function nameList(list) {
  if (!Array.isArray(list)) return [];
  return list.map((e) => (Array.isArray(e) ? { name: e[0], quantity: e[1] } : typeof e === 'string' ? { name: e, quantity: 1 } : { name: e?.name, quantity: e?.quantity }))
    .filter((e) => e.name);
}

/** Canonical card names for a list, merged by card, plus the names nobody recognised. */
function canonical(entries) {
  if (entries.length > 2000) throw bad('That list is too long');
  const { cards, missing } = resolveCardNames(entries);
  if (cards.length > MAX_LIST) throw bad(`A deck or pool can hold at most ${MAX_LIST} different cards`);
  return { list: cards.map((c) => [c.name, c.quantity]), missing };
}

/**
 * A seat's deck from a request: a pasted list (main deck, then a Sideboard section for the
 * rest of the pool, any format the deck import reads) or main/side name lists.
 */
function readDeck(body) {
  let mainEntries = null;
  let sideEntries = null;
  if (typeof body.deckText === 'string') {
    if (body.deckText.length > 100000) throw bad('That list is too long');
    const parsed = parseDeckList(body.deckText);
    mainEntries = parsed.filter((c) => (c.boardType || 'mainboard') === 'mainboard');
    sideEntries = parsed.filter((c) => c.boardType === 'sideboard');
  } else {
    if (body.main !== undefined) mainEntries = nameList(body.main);
    if (body.side !== undefined) sideEntries = nameList(body.side);
  }
  const out = { missing: [] };
  if (mainEntries) {
    const r = canonical(mainEntries);
    out.main = r.list;
    out.missing.push(...r.missing);
  }
  if (sideEntries) {
    const r = canonical(sideEntries);
    out.side = r.list;
    out.missing.push(...r.missing);
  }
  return out;
}

function readPicks(picks) {
  if (picks === undefined) return undefined;
  if (picks === null || picks === '') return null;
  const list = typeof picks === 'string' ? picks.split('\n') : Array.isArray(picks) ? picks : [];
  const names = list.map((p) => String(p).replace(/^\s*\d+[.)]?\s+/, '').trim()).filter(Boolean);
  if (!names.length) return null;
  if (names.length > MAX_PICKS) throw bad(`At most ${MAX_PICKS} picks`);
  const resolved = [];
  for (const name of names) {
    const r = resolveCardNames([{ name, quantity: 1 }]);
    resolved.push(r.cards[0]?.name || name);
  }
  return JSON.stringify(resolved);
}

function seatRow(row) {
  return {
    id: row.id,
    seat: row.seat,
    player: row.player,
    main: parseJson(row.main, []),
    side: parseJson(row.side, []),
    picks: parseJson(row.picks, null),
    built: !!row.built,
    lands_known: !!row.lands_known,
    key_known: !!row.key_known,
    dropped: !!row.dropped,
    notes: row.notes || '',
  };
}

/** Every event for a cube with seats and matches, oldest first, and data for every card named. */
export function listEvents(deckId, userId) {
  ownedCube(deckId, userId);
  const events = db.all(`SELECT * FROM cube_events WHERE deck_id = ? ORDER BY COALESCE(event_date, substr(created_at, 1, 10)), id`, [deckId]);
  const ids = events.map((e) => e.id);
  const seats = ids.length ? db.all(`SELECT * FROM cube_event_seats WHERE event_id IN (${ids.map(() => '?').join(',')}) ORDER BY seat, id`, ids) : [];
  const matches = ids.length ? db.all(`SELECT * FROM cube_event_matches WHERE event_id IN (${ids.map(() => '?').join(',')}) ORDER BY round, id`, ids) : [];
  const photos = ids.length ? db.all(`SELECT id, event_id, seat_id FROM cube_event_photos WHERE event_id IN (${ids.map(() => '?').join(',')}) ORDER BY id`, ids) : [];

  const names = new Set();
  const byEvent = new Map(events.map((e) => [e.id, { ...e, tournament: feederOf(e.id), seats: [], matches: [], photos: [] }]));
  for (const row of seats) {
    const seat = seatRow(row);
    for (const [n] of seat.main) names.add(n);
    for (const [n] of seat.side) names.add(n);
    for (const n of seat.picks || []) names.add(n);
    byEvent.get(row.event_id)?.seats.push(seat);
  }
  for (const m of matches) {
    byEvent.get(m.event_id)?.matches.push({
      id: m.id, round: m.round, seat_a: m.seat_a, seat_b: m.seat_b,
      wins_a: m.wins_a, wins_b: m.wins_b, draws: m.draws, reported: !!m.reported,
    });
  }

  for (const p of photos) byEvent.get(p.event_id)?.photos.push({ id: p.id, seat_id: p.seat_id });

  const cards = {};
  if (names.size) {
    const { cards: found } = resolveCardNames([...names].map((name) => ({ name, quantity: 1 })));
    for (const c of found) {
      cards[c.name] = {
        name: c.name, mana_cost: c.mana_cost, cmc: c.cmc, colors: c.colors, color_identity: c.color_identity,
        type_line: c.type_line, layout: c.layout, image_url: c.image_url, rarity: c.rarity,
      };
    }
  }
  return { events: [...byEvent.values()], cards };
}

function readEventFields(body, current = {}) {
  const fields = {};
  if (body.name !== undefined || !current.id) {
    fields.name = text(body.name, 100);
    if (!fields.name) throw bad('An event needs a name');
  }
  if (body.event_date !== undefined) fields.event_date = isoDate(body.event_date);
  if (body.kind !== undefined) {
    if (!KINDS.has(body.kind)) throw bad('Unknown event kind');
    fields.kind = body.kind;
  }
  if (body.rounds !== undefined) fields.rounds = int(body.rounds, 0, 20, 3);
  if (body.best_of !== undefined) fields.best_of = int(body.best_of, 1, 7, 3);
  if (body.notes !== undefined) fields.notes = text(body.notes, 4000);
  return fields;
}

function insertSeat(eventId, seatNo, body) {
  const player = text(body.player, 60) || `Seat ${seatNo}`;
  const deck = readDeck(body);
  const info = db.run(
    `INSERT INTO cube_event_seats (event_id, seat, player, main, side, picks, built, lands_known, key_known, dropped, notes)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [eventId, seatNo, player, JSON.stringify(deck.main || []), JSON.stringify(deck.side || []), readPicks(body.picks) ?? null,
      flag(body.built, 1), flag(body.lands_known, 1), flag(body.key_known, 1), flag(body.dropped, 0), text(body.notes, 1000)]
  );
  return { id: Number(info.lastInsertRowid), missing: deck.missing };
}

/**
 * Create an event. `players` (names) makes empty seats in that order; `seats` (full seat records)
 * and `matches` ({ round, a, b, wins_a, wins_b, draws } with a/b as indexes into seats) bring in
 * a whole event at once, for imports and bot drafts.
 */
export function createEvent(deckId, userId, body = {}) {
  ownedCube(deckId, userId);
  const { n } = db.get(`SELECT COUNT(*) as n FROM cube_events WHERE deck_id = ?`, [deckId]);
  if (n >= MAX_EVENTS) throw bad(`A cube keeps at most ${MAX_EVENTS} events`);
  const fields = readEventFields(body);
  const source = SOURCES.has(body.source) ? body.source : 'manual';
  const seats = Array.isArray(body.seats) ? body.seats : (Array.isArray(body.players) ? body.players : []).map((p) => ({ player: p }));
  if (seats.length > MAX_SEATS) throw bad(`At most ${MAX_SEATS} seats`);

  const missing = new Set();
  const eventId = db.transaction(() => {
    const info = db.run(
      `INSERT INTO cube_events (deck_id, name, event_date, kind, source, rounds, best_of, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [deckId, fields.name, fields.event_date ?? new Date().toISOString().slice(0, 10), fields.kind || 'draft', source,
        fields.rounds ?? 3, fields.best_of ?? 3, fields.notes ?? null]
    );
    const id = Number(info.lastInsertRowid);
    const seatIds = seats.map((s, i) => {
      const r = insertSeat(id, i + 1, typeof s === 'string' ? { player: s } : s || {});
      r.missing.forEach((m) => missing.add(m));
      return r.id;
    });
    for (const m of Array.isArray(body.matches) ? body.matches : []) {
      const a = seatIds[m.a];
      const b = m.b == null ? null : seatIds[m.b];
      if (a == null || (m.b != null && b == null) || a === b) continue;
      const bestOf = fields.best_of ?? 3;
      db.run(
        `INSERT INTO cube_event_matches (event_id, round, seat_a, seat_b, wins_a, wins_b, draws, reported) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [id, int(m.round, 1, 20, 1), a, b, int(m.wins_a, 0, bestOf, 0), int(m.wins_b, 0, bestOf, 0), int(m.draws, 0, 5, 0), m.reported === false ? 0 : 1]
      );
    }
    return id;
  });
  return { id: eventId, missing: [...missing] };
}

export function updateEvent(deckId, userId, eventId, body = {}) {
  const event = ownedEvent(deckId, userId, eventId);
  const fields = readEventFields(body, event);
  if (feederOf(eventId)) {
    delete fields.rounds;
    delete fields.best_of;
  }
  const keys = Object.keys(fields);
  if (keys.length) {
    db.run(`UPDATE cube_events SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = CURRENT_TIMESTAMP WHERE id = ?`, [...keys.map((k) => fields[k]), eventId]);
  }
}

export function deleteEvent(deckId, userId, eventId) {
  ownedEvent(deckId, userId, eventId);
  const files = db.all(`SELECT filename FROM cube_event_photos WHERE event_id = ?`, [eventId]);
  stopFeeding(eventId);
  db.run(`DELETE FROM cube_events WHERE id = ?`, [eventId]);
  for (const f of files) removePhotoFile(f.filename);
}

export function addSeat(deckId, userId, eventId, body = {}) {
  ownResults(deckId, userId, eventId);
  const { n, top } = db.get(`SELECT COUNT(*) as n, MAX(seat) as top FROM cube_event_seats WHERE event_id = ?`, [eventId]);
  if (n >= MAX_SEATS) throw bad(`At most ${MAX_SEATS} seats`);
  const r = db.transaction(() => insertSeat(eventId, (top || 0) + 1, body));
  touch(eventId);
  return r;
}

export function updateSeat(deckId, userId, eventId, seatId, body = {}) {
  ownedEvent(deckId, userId, eventId);
  eventSeat(eventId, seatId);
  const fields = {};
  // Whose seat it is and whether they dropped are the tournament's to say. The rest of the form is saved
  if (feederOf(eventId)) body = { ...body, player: undefined, dropped: undefined, seat: undefined };
  if (body.player !== undefined) fields.player = text(body.player, 60) || 'Player';
  const deck = readDeck(body);
  if (deck.main) fields.main = JSON.stringify(deck.main);
  if (deck.side) fields.side = JSON.stringify(deck.side);
  const picks = readPicks(body.picks);
  if (picks !== undefined) fields.picks = picks;
  for (const key of ['built', 'lands_known', 'key_known', 'dropped']) {
    if (body[key] !== undefined) fields[key] = body[key] ? 1 : 0;
  }
  if (body.notes !== undefined) fields.notes = text(body.notes, 1000);
  if (body.seat !== undefined) fields.seat = int(body.seat, 1, MAX_SEATS, 1);
  const keys = Object.keys(fields);
  if (keys.length) {
    db.run(`UPDATE cube_event_seats SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, [...keys.map((k) => fields[k]), seatId]);
    touch(eventId);
  }
  return { missing: deck.missing };
}

export function deleteSeat(deckId, userId, eventId, seatId) {
  ownResults(deckId, userId, eventId);
  eventSeat(eventId, seatId);
  db.run(`DELETE FROM cube_event_seats WHERE id = ?`, [seatId]);
  touch(eventId);
}

function eventState(eventId) {
  const seats = db.all(`SELECT id, seat, player, dropped FROM cube_event_seats WHERE event_id = ?`, [eventId]);
  const matches = db.all(`SELECT * FROM cube_event_matches WHERE event_id = ?`, [eventId]);
  return { seats, matches };
}

/** Pair the next Swiss round. Byes are recorded as a reported 2–0 win. */
export function pairRound(deckId, userId, eventId) {
  const event = ownResults(deckId, userId, eventId);
  const { seats, matches } = eventState(eventId);
  const status = roundStatus(matches);
  if (status.open) throw bad(`Round ${status.current} still has ${status.open} match${status.open === 1 ? '' : 'es'} without a result`);
  if (event.rounds && status.current >= event.rounds) throw bad(`All ${event.rounds} rounds have been played`);
  const pairs = pairNextRound(seats, matches);
  db.transaction(() => {
    for (const p of pairs) {
      db.run(
        `INSERT INTO cube_event_matches (event_id, round, seat_a, seat_b, wins_a, wins_b, draws, reported) VALUES (?, ?, ?, ?, ?, ?, 0, ?)`,
        [eventId, status.next, p.a, p.b, p.b == null ? 2 : 0, 0, p.b == null ? 1 : 0]
      );
    }
  });
  touch(eventId);
  return { round: status.next };
}

/** Take back a round's pairings, as long as none of its results have been entered. */
export function unpairRound(deckId, userId, eventId, round) {
  ownResults(deckId, userId, eventId);
  const { current } = roundStatus(eventState(eventId).matches);
  if (round !== current) throw bad('Only the latest round can be taken back');
  const { n } = db.get(`SELECT COUNT(*) as n FROM cube_event_matches WHERE event_id = ? AND round = ? AND reported = 1 AND seat_b IS NOT NULL`, [eventId, round]);
  if (n) throw bad('Clear the results of that round first');
  db.run(`DELETE FROM cube_event_matches WHERE event_id = ? AND round = ?`, [eventId, round]);
  touch(eventId);
}

function readResult(body, bestOf) {
  const fields = {};
  if (body.wins_a !== undefined) fields.wins_a = int(body.wins_a, 0, bestOf, 0);
  if (body.wins_b !== undefined) fields.wins_b = int(body.wins_b, 0, bestOf, 0);
  if (body.draws !== undefined) fields.draws = int(body.draws, 0, 5, 0);
  if (body.reported !== undefined) fields.reported = body.reported ? 1 : 0;
  return fields;
}

/** Add a match by hand (for records from an event run elsewhere). */
export function addMatch(deckId, userId, eventId, body = {}) {
  const event = ownResults(deckId, userId, eventId);
  const a = eventSeat(eventId, int(body.seat_a, 0, Number.MAX_SAFE_INTEGER, 0));
  const b = body.seat_b == null || body.seat_b === '' ? null : eventSeat(eventId, int(body.seat_b, 0, Number.MAX_SAFE_INTEGER, 0));
  if (b && a.id === b.id) throw bad('A player cannot play themselves');
  const result = readResult(body, event.best_of);
  const info = db.run(
    `INSERT INTO cube_event_matches (event_id, round, seat_a, seat_b, wins_a, wins_b, draws, reported) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [eventId, int(body.round, 1, 20, 1), a.id, b?.id ?? null, b ? result.wins_a ?? 0 : 2, result.wins_b ?? 0, result.draws ?? 0, b ? result.reported ?? 1 : 1]
  );
  touch(eventId);
  return { id: Number(info.lastInsertRowid) };
}

export function updateMatch(deckId, userId, eventId, matchId, body = {}) {
  const event = ownResults(deckId, userId, eventId);
  const match = db.get(`SELECT * FROM cube_event_matches WHERE id = ? AND event_id = ?`, [matchId, eventId]);
  if (!match) throw bad('Match not found', 404);
  const fields = readResult(body, event.best_of);
  // Entering a score reports the match unless told otherwise
  if (fields.reported === undefined && (fields.wins_a !== undefined || fields.wins_b !== undefined || fields.draws !== undefined)) fields.reported = 1;
  const keys = Object.keys(fields);
  if (keys.length) {
    db.run(`UPDATE cube_event_matches SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, [...keys.map((k) => fields[k]), matchId]);
    touch(eventId);
  }
}

export function deleteMatch(deckId, userId, eventId, matchId) {
  ownResults(deckId, userId, eventId);
  const info = db.run(`DELETE FROM cube_event_matches WHERE id = ? AND event_id = ?`, [matchId, eventId]);
  if (!info.changes) throw bad('Match not found', 404);
  touch(eventId);
}

// ---- Photos ----

const MAX_PHOTOS = 200; // per event
const MAX_PHOTO_BYTES = 12 * 1024 * 1024;
const PHOTO_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

/** Photos live beside the database, so they share its volume. */
export function photoDir() {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const dbPath = process.env.DATABASE_PATH || path.join(here, '../../data/deck-lotus.db');
  return path.join(path.dirname(dbPath), 'event-photos');
}

function removePhotoFile(filename) {
  try {
    fs.unlinkSync(path.join(photoDir(), path.basename(filename)));
  } catch {
    // Already gone
  }
}

/** What the bytes are, from their first few, whatever the request claimed. */
function sniffImage(buf) {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.length > 12 && buf.subarray(0, 4).toString() === 'RIFF' && buf.subarray(8, 12).toString() === 'WEBP') return 'image/webp';
  return null;
}

// Per user, across all their events
const PHOTO_QUOTA = (Number(process.env.EVENT_PHOTO_QUOTA_MB) || 2048) * 1048576;
function photoBytes(userId) {
  const rows = db.all(
    `SELECT ph.filename FROM cube_event_photos ph JOIN cube_events e ON e.id = ph.event_id JOIN decks d ON d.id = e.deck_id WHERE d.user_id = ?`, [userId]
  );
  return rows.reduce((sum, r) => sum + (fs.statSync(path.join(photoDir(), path.basename(r.filename)), { throwIfNoEntry: false })?.size || 0), 0);
}

export function addPhoto(deckId, userId, eventId, seatId, buffer) {
  ownedEvent(deckId, userId, eventId);
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw bad('Send a JPEG, PNG or WebP image');
  if (buffer.length > MAX_PHOTO_BYTES) throw bad('That photo is too large (12 MB at most)');
  const mime = sniffImage(buffer);
  if (!mime) throw bad('Send a JPEG, PNG or WebP image');
  if (seatId != null) eventSeat(eventId, seatId);
  const { n } = db.get(`SELECT COUNT(*) as n FROM cube_event_photos WHERE event_id = ?`, [eventId]);
  if (n >= MAX_PHOTOS) throw bad(`An event keeps at most ${MAX_PHOTOS} photos`);
  if (photoBytes(userId) + buffer.length > PHOTO_QUOTA) throw bad(`Your event photos have reached this server's limit (${Math.round(PHOTO_QUOTA / 1048576)} MB). Delete some first.`);
  const dir = photoDir();
  fs.mkdirSync(dir, { recursive: true });
  const filename = `${eventId}-${crypto.randomUUID()}.${PHOTO_TYPES[mime]}`;
  fs.writeFileSync(path.join(dir, filename), buffer);
  try {
    const info = db.run(`INSERT INTO cube_event_photos (event_id, seat_id, filename, mime) VALUES (?, ?, ?, ?)`, [eventId, seatId ?? null, filename, mime]);
    touch(eventId);
    return { id: Number(info.lastInsertRowid), seat_id: seatId ?? null };
  } catch (err) {
    removePhotoFile(filename);
    throw err;
  }
}

function eventPhoto(eventId, photoId) {
  const photo = db.get(`SELECT * FROM cube_event_photos WHERE id = ? AND event_id = ?`, [photoId, eventId]);
  if (!photo) throw bad('Photo not found', 404);
  return photo;
}

export function getPhotoFile(deckId, userId, eventId, photoId) {
  ownedEvent(deckId, userId, eventId);
  const photo = eventPhoto(eventId, photoId);
  return { file: path.join(photoDir(), path.basename(photo.filename)), mime: photo.mime };
}

/** Move a photo to another seat, or to nobody (null). */
export function assignPhoto(deckId, userId, eventId, photoId, seatId) {
  ownedEvent(deckId, userId, eventId);
  eventPhoto(eventId, photoId);
  if (seatId != null) eventSeat(eventId, seatId);
  db.run(`UPDATE cube_event_photos SET seat_id = ? WHERE id = ?`, [seatId ?? null, photoId]);
}

export function deletePhoto(deckId, userId, eventId, photoId) {
  ownedEvent(deckId, userId, eventId);
  const photo = eventPhoto(eventId, photoId);
  db.run(`DELETE FROM cube_event_photos WHERE id = ?`, [photoId]);
  removePhotoFile(photo.filename);
}

/** Delete image files no row points at (left behind when a cube or account was deleted). */
export function prunePhotoFiles() {
  const dir = photoDir();
  if (!fs.existsSync(dir)) return 0;
  const known = new Set(db.all(`SELECT filename FROM cube_event_photos`).map((r) => r.filename));
  let removed = 0;
  for (const name of fs.readdirSync(dir)) {
    if (known.has(name)) continue;
    removePhotoFile(name);
    removed++;
  }
  return removed;
}

// ---- Backups ----

/** Events, seats and matches for a set of decks, as a backup carries them. */
export function eventsForBackup(deckIds) {
  if (!deckIds.length) return { cube_events: [], cube_event_seats: [], cube_event_matches: [] };
  // One JSON parameter, not one per id: SQLite allows 32,766 parameters
  const inJson = 'IN (SELECT value FROM json_each(?))';
  const events = db.all(`SELECT * FROM cube_events WHERE deck_id ${inJson} ORDER BY id`, [JSON.stringify(deckIds)]);
  const eventIds = events.map((e) => e.id);
  return {
    cube_events: events,
    cube_event_seats: eventIds.length ? db.all(`SELECT * FROM cube_event_seats WHERE event_id ${inJson} ORDER BY id`, [JSON.stringify(eventIds)]) : [],
    cube_event_matches: eventIds.length ? db.all(`SELECT * FROM cube_event_matches WHERE event_id ${inJson} ORDER BY id`, [JSON.stringify(eventIds)]) : [],
  };
}

/**
 * Restore events for decks that came back from a backup. Decks that already have events of
 * their own (restored over themselves) keep them. Returns how many events were restored, and notes
 * the new ids of events and seats in `ids`: { events, seats }.
 */
export function restoreEvents(data, deckIdMap, errors = [], ids = { events: new Map(), seats: new Map() }) {
  const events = Array.isArray(data?.cube_events) ? data.cube_events : [];
  if (!events.length) return 0;
  const hasEvents = db.prepare('SELECT 1 FROM cube_events WHERE deck_id = ? LIMIT 1');
  const skip = new Set([...deckIdMap.keys()].filter((id) => hasEvents.get(deckIdMap.get(id))));
  const seatsByEvent = new Map();
  for (const s of data.cube_event_seats || []) {
    if (!seatsByEvent.has(s.event_id)) seatsByEvent.set(s.event_id, []);
    seatsByEvent.get(s.event_id).push(s);
  }
  const matchesByEvent = new Map();
  for (const m of data.cube_event_matches || []) {
    if (!matchesByEvent.has(m.event_id)) matchesByEvent.set(m.event_id, []);
    matchesByEvent.get(m.event_id).push(m);
  }
  const jsonList = (v) => {
    const parsed = typeof v === 'string' ? parseJson(v, null) : v;
    return Array.isArray(parsed) ? JSON.stringify(parsed) : null;
  };
  let restored = 0;
  for (const e of events) {
    if (!deckIdMap.has(e.deck_id) || skip.has(e.deck_id)) continue;
    try {
      db.transaction(() => {
        const info = db.run(
          `INSERT INTO cube_events (deck_id, name, event_date, kind, source, rounds, best_of, notes, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, CURRENT_TIMESTAMP), COALESCE(?, CURRENT_TIMESTAMP))`,
          [deckIdMap.get(e.deck_id), text(e.name, 100) || 'Event', isoDate(e.event_date), KINDS.has(e.kind) ? e.kind : 'draft',
            SOURCES.has(e.source) ? e.source : 'manual', int(e.rounds, 0, 20, 3), int(e.best_of, 1, 7, 3), text(e.notes, 4000),
            e.created_at ?? null, e.updated_at ?? null]
        );
        const eventId = Number(info.lastInsertRowid);
        const seatMap = new Map();
        for (const s of seatsByEvent.get(e.id) || []) {
          const si = db.run(
            `INSERT INTO cube_event_seats (event_id, seat, player, main, side, picks, built, lands_known, key_known, dropped, notes)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [eventId, int(s.seat, 1, MAX_SEATS, 1), text(s.player, 60) || 'Player', jsonList(s.main) || '[]', jsonList(s.side) || '[]',
              jsonList(s.picks), s.built ? 1 : 0, s.lands_known ? 1 : 0, s.key_known ? 1 : 0, s.dropped ? 1 : 0, text(s.notes, 1000)]
          );
          seatMap.set(s.id, Number(si.lastInsertRowid));
        }
        for (const m of matchesByEvent.get(e.id) || []) {
          const a = seatMap.get(m.seat_a);
          const b = m.seat_b == null ? null : seatMap.get(m.seat_b);
          if (a == null || (m.seat_b != null && b == null)) continue;
          db.run(
            `INSERT INTO cube_event_matches (event_id, round, seat_a, seat_b, wins_a, wins_b, draws, reported) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [eventId, int(m.round, 1, 20, 1), a, b, int(m.wins_a, 0, 7, 0), int(m.wins_b, 0, 7, 0), int(m.draws, 0, 5, 0), m.reported ? 1 : 0]
          );
        }
        ids.events.set(e.id, eventId);
        for (const [was, now] of seatMap) ids.seats.set(was, now);
      });
      restored++;
    } catch (err) {
      errors.push(`Cube event: ${err.message}`);
    }
  }
  return restored;
}
