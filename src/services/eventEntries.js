/**
 * What ties a draft to its event: which person on the event's list each of its players is. The names go
 * together: a player in a draft is always called what the event calls them, and a name is one person.
 *
 * While a draft is in an event, the phones and accounts of its players are kept with the event
 * (scopeOf), so a phone picks its name once and an account is linked once.
 */
import db from '../db/connection.js';
import { MAX_PEOPLE, nameKey } from '../../shared/event.js';

export const bumpEvent = (id) => db.run(`UPDATE events SET rev = rev + 1, updated_at = datetime('now') WHERE id = ?`, [id]);

/** { [player id]: person id } for a draft. */
export const whoOf = (tournamentId) => Object.fromEntries(db.all(`SELECT player_id, person_id FROM event_entries WHERE tournament_id = ?`, [tournamentId]).map((e) => [e.player_id, e.person_id]));

/**
 * Where the phones and accounts of this tournament's players are: { key, table, id }, a column and a row, and
 * `there` and `here` to turn a player id into the one used there and back (null if there is none).
 */
export function scopeOf(row) {
  if (!row.event_id) return { key: 'tournament_id', table: 'tournaments', id: row.id, there: (p) => p, here: (p) => p };
  return {
    key: 'event_id', table: 'events', id: row.event_id,
    there: (player) => db.get(`SELECT person_id FROM event_entries WHERE tournament_id = ? AND player_id = ?`, [row.id, player])?.person_id ?? null,
    here: (person) => db.get(`SELECT player_id FROM event_entries WHERE tournament_id = ? AND person_id = ?`, [row.id, person])?.player_id ?? null,
  };
}

const peopleAt = (eventId) => db.all(`SELECT id, name, gone FROM event_players WHERE event_id = ?`, [eventId]);

export function addPerson(eventId, name) {
  if (db.get(`SELECT COUNT(*) AS n FROM event_players WHERE event_id = ?`, [eventId]).n >= MAX_PEOPLE) throw Object.assign(new Error(`An event can have ${MAX_PEOPLE} players at most`), { statusCode: 400 });
  return Number(db.run(`INSERT INTO event_players (event_id, name) VALUES (?, ?)`, [eventId, name]).lastInsertRowid);
}

/** Refuse a change that gives a player in this draft the name of somebody else at the event. */
export function checkNames(row, before, after) {
  const names = new Map(before.players.map((p) => [p.id, p.name]));
  const renamed = after.players.filter((p) => names.has(p.id) && nameKey(names.get(p.id)) !== nameKey(p.name));
  if (!renamed.length) return;
  const { there } = scopeOf(row);
  for (const p of renamed) {
    const other = peopleAt(row.event_id).find((x) => nameKey(x.name) === nameKey(p.name));
    if (other && other.id !== there(p.id)) throw new Error(`Someone else at this event is called ${other.name}`);
  }
}

/**
 * Bring the event's list up to date with a draft that is about to be stored, and return the draft with the
 * event's names. Someone new in the draft is the person with that name, or a new one. `save(id, data)`
 * stores another draft, for a new name.
 */
export function syncEntries(row, data, save) {
  const entries = new Map(db.all(`SELECT e.player_id, e.person_id, p.name FROM event_entries e JOIN event_players p ON p.id = e.person_id WHERE e.tournament_id = ?`, [row.id]).map((e) => [e.player_id, e]));
  let changed = false;
  for (const player of entries.keys()) {
    if (data.players.some((p) => p.id === player)) continue;
    db.run(`DELETE FROM event_entries WHERE tournament_id = ? AND player_id = ?`, [row.id, player]);
    changed = true;
  }
  const renamed = data.players.filter((p) => entries.has(p.id) && entries.get(p.id).name !== p.name);
  for (const p of renamed) renamePerson(entries.get(p.id).person_id, p.name, save, row.id);
  const added = data.players.filter((p) => !entries.has(p.id));
  const names = new Map();
  if (added.length) {
    const people = peopleAt(row.event_id);
    for (const p of added) {
      const known = people.find((x) => nameKey(x.name) === nameKey(p.name));
      if (known?.gone) db.run(`UPDATE event_players SET gone = 0 WHERE id = ?`, [known.id]);
      if (known) names.set(p.id, known.name);
      db.run(`INSERT INTO event_entries (tournament_id, player_id, person_id) VALUES (?, ?, ?)`, [row.id, p.id, known?.id ?? addPerson(row.event_id, p.name)]);
    }
  }
  if (changed || renamed.length || added.length) bumpEvent(row.event_id);
  return names.size ? { ...data, players: data.players.map((p) => (names.has(p.id) ? { ...p, name: names.get(p.id) } : p)) } : data;
}

/** A person's new name, on the list and in every draft they're in but `except`. */
export function renamePerson(personId, name, save, except = null) {
  db.run(`UPDATE event_players SET name = ? WHERE id = ?`, [name, personId]);
  for (const e of db.all(`SELECT e.player_id, t.id, t.data FROM event_entries e JOIN tournaments t ON t.id = e.tournament_id WHERE e.person_id = ?`, [personId])) {
    if (e.id === except) continue;
    const data = JSON.parse(e.data);
    save(e.id, { ...data, players: data.players.map((p) => (p.id === e.player_id ? { ...p, name } : p)) });
  }
}
