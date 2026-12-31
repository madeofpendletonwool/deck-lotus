/**
 * Events: several drafts, one after another or at once, with one list of players, one public link and the
 * same helpers. Every draft is an ordinary tournament (tournamentService.js) with an event_id, so its
 * operations, its standings and working offline are what they always were. This looks after what the
 * drafts share. The rules (overall standings, the schedule, whose name is whose) are in shared/event.js.
 *
 * Helpers and players' accounts: tournamentPeopleService.js. The public page: tournamentLiveService.js.
 */
import crypto from 'crypto';
import db from '../db/connection.js';
import { MAX_DRAFTS, cleanName, matchProblem, nameKey, stillPlaying } from '../../shared/event.js';
import { cleanTournament, newTournament } from '../../shared/tournament.js';
import { holderOf, isTeam } from '../../shared/teams.js';
import { HOST, MINE, OWNER, accessTo, applyOps, attach, attachedTo, createTournament, dropTournament, full, key, note, store, tokenOf } from './tournamentService.js';
import { addPerson, bumpEvent, renamePerson, whoOf } from './eventEntries.js';
import { eventCube, feedCube, letGo, setCube } from './cubeFeedService.js';
import { keepHistory } from './tournamentHistoryService.js';
import { shownVotes, votesVersion } from './cubeVoteService.js';
import { forgetVotes, mergeVotes, restoreVotes, slotOfVote, votedApart, votesForBackup } from './cubeVotes.js';

const fail = (statusCode, message) => Object.assign(new Error(message), { statusCode });

/**
 * The event and who this user is in it. The one place that decides who may open or change it. Someone who
 * only helps with one of its drafts isn't in it.
 */
export function eventAccess(userId, id, roles = null) {
  const row = db.get(`SELECT e.*, o.username AS owner, CASE WHEN e.user_id = $user THEN 'owner' ELSE p.role END AS role
    FROM events e JOIN users o ON o.id = e.user_id
    LEFT JOIN tournament_people p ON p.event_id = e.id AND p.user_id = $user AND p.state = 'on' AND p.role IN ('co', 'judge')
    WHERE e.id = $id AND (e.user_id = $user OR p.id IS NOT NULL)`, { user: userId, id: Number.isInteger(id) ? id : 0 });
  if (!row) throw fail(404, 'Event not found');
  if (roles && !roles.includes(row.role)) throw fail(403, `Only the ${roles.length > 1 ? 'organizer' : 'owner of this event'} can do that`);
  const name = db.get(`SELECT username FROM users WHERE id = ?`, [userId]).username;
  return { row, actor: { role: row.role, userId, name } };
}
const noteEvent = (row, actor, text) => note(row.id, actor, text, null, 'event_id');

const draftsOf = (userId, eventId) => db.all(`${MINE} AND t.event_id = $event ORDER BY t.id`, { user: userId, event: eventId });
/** A draft of this event, for someone who may be there. */
function draftIn(userId, eventId, id, roles) {
  const { row, actor } = accessTo(userId, id, roles);
  if (row.event_id !== eventId) throw fail(404, 'That draft is not in this event');
  return { row, actor };
}

// ---- Reading --------------------------------------------------------------------------------

/** Your own and those you help with, newest first. `on`: names of the drafts being played, `next`: when one starts. */
export function listEvents(userId) {
  return db.all(`SELECT e.id, e.name, e.created_at, e.share_token IS NOT NULL AS shared, CASE WHEN e.user_id = $user THEN 'owner' ELSE p.role END AS role, o.username AS owner,
      (SELECT COUNT(*) FROM event_players WHERE event_id = e.id) AS players
    FROM events e JOIN users o ON o.id = e.user_id
    LEFT JOIN tournament_people p ON p.event_id = e.id AND p.user_id = $user AND p.state = 'on' AND p.role IN ('co', 'judge')
    WHERE e.user_id = $user OR p.id IS NOT NULL ORDER BY e.created_at DESC, e.id DESC`, { user: userId })
    .map(({ owner, ...e }) => {
      const drafts = db.all(`SELECT t.data ->> 'name' AS name, t.data ->> 'phase' AS phase, s.starts_at FROM tournaments t LEFT JOIN event_slots s ON s.id = t.slot_id WHERE t.event_id = ? ORDER BY t.id`, [e.id]);
      return {
        ...e, shared: !!e.shared, ...(e.role !== 'owner' && { owner }), drafts: drafts.length, done: drafts.filter((d) => d.phase === 'done').length,
        on: drafts.filter((d) => d.phase === 'playing').map((d) => d.name),
        next: Math.min(...drafts.filter((d) => d.phase === 'setup' && d.starts_at).map((d) => d.starts_at), Infinity),
      };
    }).map((e) => ({ ...e, next: Number.isFinite(e.next) ? e.next : null }));
}

/**
 * All of it: { id, v, name, role, players: the list, cubes, drafts, votes: see cubeVoteService.js }. Each draft is what GET /tournaments/:id
 * says, with `who` its players are, when it starts and whether it counts. { same: true } when `v` still is
 * the version.
 */
export function getEvent(userId, id, { v } = {}) {
  const { row } = eventAccess(userId, id);
  const revs = db.all(`SELECT id, rev, live_rev FROM tournaments WHERE event_id = ? ORDER BY id`, [row.id]).map((t) => `${t.id}.${t.rev}.${t.live_rev}`);
  const now = [`${row.rev}.${row.live_rev}.${row.role}`, ...revs, ...votesVersion(row.id)].join('~');
  if (v === now) return { v, same: true, now: Date.now() };
  return {
    id: row.id, v: now, name: row.name, role: row.role, created_at: row.created_at, ...(row.role !== 'owner' && { owner: row.owner }),
    shared: !!row.share_token, reporting: !!row.reporting, now: Date.now(),
    players: db.all(`SELECT id, name, gone FROM event_players WHERE event_id = ? ORDER BY id`, [row.id]).map((p) => ({ ...p, gone: !!p.gone })),
    cubes: db.all(`SELECT id, name, deck_id FROM tournament_cubes WHERE event_id = ? ORDER BY id`, [row.id])
      .map(({ deck_id: deck, ...c }) => ({ ...c, own: !!deck, ...(row.role === 'owner' && deck && { deck }) })),
    drafts: draftsOf(userId, row.id).map((t) => ({ ...full(t, t.role), counts: !!t.counts, startsAt: t.starts_at, who: whoOf(t.id) })),
    votes: shownVotes(row.id, row.role),
  };
}

/** What happened in the event and in all its drafts, newest first. `draft`: the name of the one it was in. */
export function eventActivity(userId, id, before = null) {
  const { row } = eventAccess(userId, id);
  const lines = db.all(`SELECT l.id, l.at, l.who, l.role, l.text, t.data ->> 'name' AS draft FROM tournament_log l LEFT JOIN tournaments t ON t.id = l.tournament_id
    WHERE l.id IN (SELECT id FROM tournament_log WHERE event_id = $event UNION ALL SELECT id FROM tournament_log WHERE tournament_id IN (SELECT id FROM tournaments WHERE event_id = $event))
    AND l.id < $before ORDER BY l.id DESC LIMIT 51`, { event: row.id, before: Number(before) > 0 ? Number(before) : Number.MAX_SAFE_INTEGER });
  return { lines: lines.slice(0, 50), more: lines.length > 50 };
}

// ---- The event itself -----------------------------------------------------------------------

/** `ref`: sending the same one again returns the event already made. */
export function createEvent(userId, { name, ref } = {}) {
  const title = cleanName(name, 80);
  if (!title) throw fail(400, 'An event needs a name');
  const mine = key(ref) || crypto.randomUUID();
  db.run(`INSERT INTO events (user_id, ref, name) VALUES (?, ?, ?) ON CONFLICT(user_id, ref) DO NOTHING`, [userId, mine, title]);
  return getEvent(userId, db.get(`SELECT id FROM events WHERE user_id = ? AND ref = ?`, [userId, mine]).id);
}

export function changeEvent(userId, id, { name } = {}) {
  const { row, actor } = eventAccess(userId, id, HOST);
  const title = cleanName(name, 80);
  if (!title) throw fail(400, 'An event needs a name');
  if (title !== row.name) {
    db.transaction(() => {
      db.run(`UPDATE events SET name = ? WHERE id = ?`, [title, row.id]);
      bumpEvent(row.id);
      noteEvent(row, actor, `Renamed the event to ${title}`);
    });
  }
  return getEvent(userId, id);
}

/** For good. Its drafts go with it, unless `keepDrafts`: then they're single tournaments again. */
export function deleteEvent(userId, id, { keepDrafts = false } = {}) {
  const { row, actor } = eventAccess(userId, id, OWNER);
  db.transaction(() => {
    const drafts = draftsOf(userId, row.id);
    // Everybody's copies first, while the event is still there to say its name
    if (!keepDrafts) keepHistory(drafts.map((t) => t.id));
    for (const t of drafts) {
      if (keepDrafts) takeOut(t, actor);
      else dropTournament(t);
    }
    db.run(`DELETE FROM events WHERE id = ?`, [row.id]);
  });
  return { ok: true };
}

// ---- The list of players --------------------------------------------------------------------

function personIn(row, id) {
  const person = db.get(`SELECT * FROM event_players WHERE event_id = ? AND id = ?`, [row.id, Number(id) || 0]);
  if (!person) throw fail(404, 'That player is no longer on the list');
  return person;
}
const entriesOf = (person) => db.all(`SELECT e.player_id AS player, t.id, t.data ->> 'name' AS name, t.data ->> 'phase' AS phase FROM event_entries e JOIN tournaments t ON t.id = e.tournament_id WHERE e.person_id = ? ORDER BY t.id`, [person.id]);

/** { names: [] }: whoever is on the list already is left out. `skipped` says who. */
export function addPlayers(userId, id, { names } = {}) {
  const { row, actor } = eventAccess(userId, id);
  if (!Array.isArray(names) || names.length > 500) throw fail(400, 'names is required: a list of names');
  const skipped = [];
  db.transaction(() => {
    const known = new Set(db.all(`SELECT name FROM event_players WHERE event_id = ?`, [row.id]).map((p) => nameKey(p.name)));
    const added = [];
    for (const name of names.map((n) => cleanName(n)).filter(Boolean)) {
      if (known.has(nameKey(name))) { skipped.push(name); continue; }
      known.add(nameKey(name));
      addPerson(row.id, name);
      added.push(name);
    }
    if (!added.length) return;
    bumpEvent(row.id);
    noteEvent(row, actor, `Added ${added.length > 4 ? `${added.slice(0, 3).join(', ')} and ${added.length - 3} more` : added.join(', ')} to the event`);
  });
  return { ...getEvent(userId, id), skipped };
}

/**
 * { name } renames them everywhere. { gone: true }: they went home. That drops them from drafts being played
 * and takes them out of ones that haven't started; coming back is up to each draft.
 */
export function changePlayer(userId, id, personId, { name, gone } = {}) {
  const { row, actor } = eventAccess(userId, id, HOST);
  const person = personIn(row, personId);
  db.transaction(() => {
    if (name !== undefined) {
      const next = cleanName(name);
      if (!next) throw fail(400, 'A player needs a name');
      const other = db.all(`SELECT id, name FROM event_players WHERE event_id = ?`, [row.id]).find((p) => p.id !== person.id && nameKey(p.name) === nameKey(next));
      if (other) throw fail(409, `There is already a ${other.name} at the event`);
      if (next !== person.name) {
        renamePerson(person.id, next, store);
        noteEvent(row, actor, `Renamed ${person.name} to ${next}`);
      }
    }
    if (typeof gone === 'boolean' && gone !== !!person.gone) {
      db.run(`UPDATE event_players SET gone = ? WHERE id = ?`, [gone ? 1 : 0, person.id]);
      noteEvent(row, actor, gone ? `${person.name} went home` : `${person.name} is back`);
      if (gone) takeOutOf(entriesOf(person), actor);
    }
    bumpEvent(row.id);
  });
  return getEvent(userId, id);
}
function takeOutOf(entries, actor) {
  for (const e of entries) {
    if (e.phase === 'setup') applyOps(e.id, [{ type: 'remove', player: e.player }], actor);
    else if (e.phase === 'playing' && stillPlaying(cleanTournament(JSON.parse(db.get(`SELECT data FROM tournaments WHERE id = ?`, [e.id]).data))).includes(e.player)) {
      applyOps(e.id, [{ type: 'drop', player: e.player, dropped: true }], actor);
    }
  }
}

/** Off the list. Not for someone who is in a draft that has started: their results are part of it. */
export function removePlayer(userId, id, personId) {
  const { row, actor } = eventAccess(userId, id, HOST);
  const person = personIn(row, personId);
  const entries = entriesOf(person);
  const started = entries.find((e) => e.phase !== 'setup');
  if (started) throw fail(409, `${person.name} is in ${started.name || 'a draft'}, which has started. Mark them as gone home instead`);
  db.transaction(() => {
    takeOutOf(entries, actor);
    forgetPerson(row.id, person.id);
    bumpEvent(row.id);
    noteEvent(row, actor, `Removed ${person.name} from the event`);
  });
  return getEvent(userId, id);
}
function forgetPerson(eventId, personId) {
  forgetVotes(eventId, personId);
  db.run(`DELETE FROM tournament_seats WHERE event_id = ? AND player_id = ?`, [eventId, personId]);
  db.run(`DELETE FROM tournament_people WHERE event_id = ? AND role = 'player' AND player_id = ?`, [eventId, personId]);
  db.run(`DELETE FROM event_players WHERE id = ?`, [personId]);
}

/** The same person is on the list twice: `into` takes over everything this one had. */
export function mergePlayer(userId, id, personId, { into } = {}) {
  const { row, actor } = eventAccess(userId, id, HOST);
  const [person, other] = [personIn(row, personId), personIn(row, into)];
  if (person.id === other.id) throw fail(400, 'That is the same player');
  const [entries, theirs] = [entriesOf(person), entriesOf(other)];
  const both = entries.find((e) => theirs.some((x) => x.id === e.id));
  if (both) throw fail(409, `${person.name} and ${other.name} are both in ${both.name || 'the same draft'}, so they can't be one person`);
  const linked = (p) => db.get(`SELECT id, user_id FROM tournament_people WHERE event_id = ? AND role = 'player' AND player_id = ? AND state = 'on'`, [row.id, p.id]);
  if (linked(person) && linked(other)) throw fail(409, 'Both are linked to an account. Unlink one first');
  const apart = votedApart(row.id, person.id, other.id);
  if (apart) throw fail(409, `${person.name} and ${other.name} are in different pods of ${apart}. Take one of them out first`);
  db.transaction(() => {
    mergeVotes(row.id, person.id, other.id);
    db.run(`UPDATE tournament_seats SET player_id = ? WHERE event_id = ? AND player_id = ?`, [other.id, row.id, person.id]);
    db.run(`UPDATE tournament_people SET player_id = ? WHERE event_id = ? AND role = 'player' AND player_id = ?`, [other.id, row.id, person.id]);
    for (const e of entries) {
      db.run(`UPDATE event_entries SET person_id = ? WHERE tournament_id = ? AND player_id = ?`, [other.id, e.id, e.player]);
      const data = JSON.parse(db.get(`SELECT data FROM tournaments WHERE id = ?`, [e.id]).data);
      store(e.id, { ...data, players: data.players.map((p) => (p.id === e.player ? { ...p, name: other.name } : p)) });
    }
    forgetPerson(row.id, person.id);
    db.run(`UPDATE events SET live_rev = live_rev + 1 WHERE id = ?`, [row.id]);
    bumpEvent(row.id);
    noteEvent(row, actor, `${person.name} and ${other.name} are the same player`);
  });
  return getEvent(userId, id);
}

// ---- Drafts ---------------------------------------------------------------------------------

export const time = (v) => (Number.isFinite(v) && v > 0 && v < 1e14 ? Math.round(v) : null);

const NO_VOTE = `NOT EXISTS (SELECT 1 FROM event_votes WHERE slot_id = event_slots.id)`;
/** The time slot that starts at `startsAt`, which drafts at the same time share. One with a cube vote is only for the drafts made by it. */
function slotAt(eventId, startsAt) {
  if (startsAt == null) return null;
  return db.get(`SELECT id FROM event_slots WHERE event_id = ? AND starts_at = ? AND ${NO_VOTE}`, [eventId, startsAt])?.id
    ?? Number(db.run(`INSERT INTO event_slots (event_id, starts_at) VALUES (?, ?)`, [eventId, startsAt]).lastInsertRowid);
}
const dropEmptySlots = (eventId) => db.run(`DELETE FROM event_slots WHERE event_id = ? AND ${NO_VOTE} AND NOT EXISTS (SELECT 1 FROM tournaments WHERE slot_id = event_slots.id)`, [eventId]);

/** What belongs to a draft because it's in an event, or is played with a cube: any of { startsAt, counts, cube, feeds, day }. */
function place(row, { startsAt, counts, cube, feeds, day }, { owner }) {
  if (startsAt !== undefined) {
    const now = db.get(`SELECT s.id, s.starts_at FROM tournaments t LEFT JOIN event_slots s ON s.id = t.slot_id WHERE t.id = ?`, [row.id]);
    if (!now.id || now.starts_at !== time(startsAt)) db.run(`UPDATE tournaments SET slot_id = ? WHERE id = ?`, [slotAt(row.event_id, time(startsAt)), row.id]);
  }
  if (typeof counts === 'boolean') db.run(`UPDATE tournaments SET counts = ? WHERE id = ?`, [counts ? 1 : 0, row.id]);
  if (cube !== undefined) setCube(row.id, cube, { owner });
  if (typeof feeds === 'boolean') {
    db.run(`UPDATE tournaments SET feeds = ? WHERE id = ?`, [feeds ? 1 : 0, row.id]);
    if (!feeds) letGo(db.get(`SELECT id, cube_event_id FROM tournaments WHERE id = ?`, [row.id]), { keep: true });
  }
  if (cube !== undefined || feeds) feedCube(row.id, day);
  dropEmptySlots(row.event_id);
  bumpEvent(row.event_id);
}

/**
 * A new draft: { ref, name, format, people: [ids from the event's list, in seat order], like: a draft whose
 * settings it takes, teams too if the same people play, startsAt, counts, cube, feeds }.
 */
export function addDraft(userId, id, { ref, name, format, people, like, ...rest } = {}) {
  const { row, actor } = eventAccess(userId, id, HOST);
  const owner = actor.role === 'owner';
  const known = new Map(db.all(`SELECT id, name FROM event_players WHERE event_id = ?`, [row.id]).map((p) => [p.id, p.name]));
  const names = [...new Set(Array.isArray(people) ? people : [])].map((p) => known.get(p)).filter(Boolean);
  let settings = { format };
  if (like != null) {
    const t = cleanTournament(JSON.parse(draftIn(userId, row.id, Number(like), HOST).row.data));
    const nameOf = (player) => t.players.find((p) => p.id === player).name;
    const teams = isTeam(t) ? t.teams.map((x) => ({ name: x.name, players: x.seats.map((s) => nameOf(holderOf(s))) })) : [];
    settings = {
      format: format ?? t.format, timerMinutes: t.timerMinutes, topCut: t.topCut, untimed: t.untimed,
      ...(isTeam(t) && (format ?? 'team') === 'team' && teams.every((x) => x.players.every((n) => names.includes(n))) && { teams }),
    };
  }
  const made = db.transaction(() => {
    if (db.get(`SELECT COUNT(*) AS n FROM tournaments WHERE event_id = ?`, [row.id]).n >= MAX_DRAFTS) throw fail(400, `An event can have ${MAX_DRAFTS} drafts at most`);
    const t = createTournament(row.user_id, { ref: `e${row.id}-${key(ref) || crypto.randomUUID()}`.slice(0, 64), data: newTournament({ ...settings, name: cleanName(name, 80), players: names }) });
    if (t.event) return t.id; // sent twice
    db.run(`UPDATE tournaments SET event_id = ? WHERE id = ?`, [row.id, t.id]);
    store(t.id, t.data);
    place({ id: t.id, event_id: row.id }, rest, { owner });
    noteEvent(row, actor, `Added the draft ${t.data.name || 'without a name'}`);
    return t.id;
  });
  return { ...getEvent(userId, id), draft: made };
}

/** Any of { name, startsAt, counts, cube, feeds, day }. The rest of a draft's settings are its own operations. */
export function changeDraft(userId, id, draftId, { name, ...rest } = {}) {
  const { row } = eventAccess(userId, id, HOST);
  const { row: draft, actor } = draftIn(userId, row.id, draftId, HOST);
  db.transaction(() => {
    if (name !== undefined) applyOps(draft.id, [{ type: 'settings', name: cleanName(name, 80) }], actor);
    place(draft, rest, { owner: actor.role === 'owner' });
    const was = !!draft.counts;
    if (typeof rest.counts === 'boolean' && rest.counts !== was) noteEvent(row, actor, `${rest.counts ? 'Counted' : 'Left out'} ${JSON.parse(draft.data).name || 'a draft'} in the overall standings`);
  });
  return getEvent(userId, id);
}

// ---- Moving a tournament in and out ---------------------------------------------------------

/**
 * Make a single tournament a draft in this event, whatever state it's in. `who`: [{ player, person: an id
 * from the event's list | null for someone new, name: what they're called there }] for every player.
 *
 * Its own link, helpers, history and activity stay. The phones and accounts of its players become the
 * event's. An account that is somebody else at the event already keeps its link to this draft alone.
 *
 * Both have to be the caller's own: an organizer who only helps can't give the event's helpers a tournament.
 * `helpers`: ids of the event's helpers the caller was told will get in. If that isn't who helps now, nothing moves.
 */
export function moveIn(userId, id, tournamentId, { who, helpers, ...rest } = {}) {
  const { row, actor } = eventAccess(userId, id, OWNER);
  const { row: t } = accessTo(userId, tournamentId, OWNER);
  if (t.event_id) throw fail(409, 'That tournament is in an event already');
  if (Array.isArray(helpers)) {
    const now = db.all(`SELECT id FROM tournament_people WHERE event_id = ? AND role <> 'player' AND state = 'on'`, [row.id]).map((p) => p.id);
    if (now.length !== helpers.length || now.some((p) => !helpers.includes(p))) throw fail(409, "The event's helpers changed. Look at who gets in, and try again");
  }
  const data = cleanTournament(JSON.parse(t.data));
  const people = db.all(`SELECT id, name FROM event_players WHERE event_id = ?`, [row.id]);
  const list = (Array.isArray(who) ? who : []).filter((w) => w && typeof w === 'object');
  const problem = matchProblem(list, data.players, people);
  if (problem) throw fail(400, problem);
  db.transaction(() => {
    if (db.get(`SELECT COUNT(*) AS n FROM tournaments WHERE event_id = ?`, [row.id]).n >= MAX_DRAFTS) throw fail(400, `An event can have ${MAX_DRAFTS} drafts at most`);
    const names = new Map(people.map((p) => [p.id, p.name]));
    const players = data.players.map((p) => {
      const said = list.find((w) => w.player === p.id);
      const person = said.person ?? addPerson(row.id, cleanName(said.name ?? p.name));
      db.run(`INSERT INTO event_entries (tournament_id, player_id, person_id) VALUES (?, ?, ?)`, [t.id, p.id, person]);
      if (said.person != null) db.run(`UPDATE event_players SET gone = 0 WHERE id = ?`, [person]);
      for (const s of db.all(`SELECT device FROM tournament_seats WHERE tournament_id = ? AND player_id = ?`, [t.id, p.id])) {
        db.run(`INSERT OR IGNORE INTO tournament_seats (event_id, player_id, device) VALUES (?, ?, ?)`, [row.id, person, s.device]);
      }
      for (const a of db.all(`SELECT * FROM tournament_people WHERE tournament_id = ? AND role = 'player' AND player_id = ?`, [t.id, p.id])) {
        const same = db.get(`SELECT id, user_id, player_id FROM tournament_people WHERE event_id = ? AND role = 'player' AND state = 'on' AND (player_id = ? OR user_id = ?)`, [row.id, person, a.user_id]);
        const already = same?.player_id === person && same.user_id === a.user_id;
        if (a.state === 'on' && same && !already) continue;
        if (a.state === 'on') db.run(`UPDATE event_entries SET deck_id = ? WHERE tournament_id = ? AND player_id = ?`, [a.deck_id, t.id, p.id]);
        if (already || (same && a.state === 'asked')) db.run(`DELETE FROM tournament_people WHERE id = ?`, [a.id]);
        else db.run(`UPDATE tournament_people SET tournament_id = NULL, event_id = ?, player_id = ?, deck_id = NULL WHERE id = ?`, [row.id, person, a.id]);
      }
      return { ...p, name: names.get(said.person) ?? cleanName(said.name ?? p.name) };
    });
    db.run(`DELETE FROM tournament_seats WHERE tournament_id = ?`, [t.id]);
    db.run(`UPDATE tournaments SET event_id = ? WHERE id = ?`, [row.id, t.id]);
    if (t.cube_id) {
      const cube = db.get(`SELECT * FROM tournament_cubes WHERE id = ?`, [t.cube_id]);
      db.run(`UPDATE tournaments SET cube_id = ? WHERE id = ?`, [eventCube(row, { name: cube.name, deckId: cube.deck_id }), t.id]);
      db.run(`DELETE FROM tournament_cubes WHERE id = ?`, [cube.id]);
    }
    store(t.id, { ...data, players });
    place({ id: t.id, event_id: row.id }, rest, { owner: true });
    db.run(`UPDATE events SET live_rev = live_rev + 1 WHERE id = ?`, [row.id]);
    noteEvent(row, actor, `Brought in the tournament ${data.name || 'without a name'}`);
    note(t.id, actor, `Moved into the event ${row.name}`);
  });
  return getEvent(userId, id);
}

/**
 * Make a draft a single tournament again. Accounts stay linked to it, and phones too when it has a link of
 * its own. `forget`: take players who are in no other draft off the event's list.
 */
export function moveOut(userId, id, draftId, { forget = false } = {}) {
  const { row, actor } = eventAccess(userId, id, OWNER);
  const { row: draft } = draftIn(userId, row.id, draftId, OWNER);
  db.transaction(() => {
    const people = Object.values(whoOf(draft.id));
    takeOut(draft, actor);
    for (const person of forget ? people : []) if (!db.get(`SELECT 1 FROM event_entries WHERE person_id = ?`, [person])) forgetPerson(row.id, person);
    noteEvent(row, actor, `Moved ${JSON.parse(draft.data).name || 'a draft'} out of the event`);
  });
  return getEvent(userId, id);
}
function takeOut(draft, actor) {
  const eventId = draft.event_id;
  for (const { player_id: player, person_id: person, deck_id: deck } of db.all(`SELECT * FROM event_entries WHERE tournament_id = ?`, [draft.id])) {
    if (draft.share_token) db.run(`INSERT OR IGNORE INTO tournament_seats (tournament_id, player_id, device) SELECT ?, ?, device FROM tournament_seats WHERE event_id = ? AND player_id = ?`, [draft.id, player, eventId, person]);
    db.run(`INSERT OR IGNORE INTO tournament_people (tournament_id, user_id, name, role, player_id, state, deck_id) SELECT ?, user_id, name, role, ?, state, CASE state WHEN 'on' THEN ? END
      FROM tournament_people WHERE event_id = ? AND role = 'player' AND player_id = ? AND state IN ('on', 'off')`, [draft.id, player, deck, eventId, person]);
  }
  db.run(`DELETE FROM event_entries WHERE tournament_id = ?`, [draft.id]);
  let cube = draft.cube_id;
  if (cube) cube = Number(db.run(`INSERT INTO tournament_cubes (user_id, name, deck_id) SELECT user_id, name, deck_id FROM tournament_cubes WHERE id = ?`, [cube]).lastInsertRowid);
  db.run(`UPDATE tournaments SET event_id = NULL, slot_id = NULL, counts = 1, cube_id = ?, rev = rev + 1, live_rev = live_rev + 1 WHERE id = ?`, [cube, draft.id]);
  dropEmptySlots(eventId);
  bumpEvent(eventId);
  note(draft.id, actor, `Moved out of the event ${draft.event_name}`);
}


// ---- Backup ---------------------------------------------------------------------------------

/** The events. Which draft is in which, and with whom, is with the tournaments. */
export function tournamentEventsForBackup(userIds, { whole = true } = {}) {
  if (!userIds.length) return [];
  return db.all(`SELECT id, user_id, ref, name, share_token, reporting, created_at, updated_at FROM events WHERE user_id IN (${userIds.map(() => '?').join(',')}) ORDER BY id`, userIds)
    .map((row) => ({
      ...row, ...attachedTo('event_id', row.id, whole),
      players: db.all(`SELECT id, name, gone FROM event_players WHERE event_id = ? ORDER BY id`, [row.id]),
      cubes: db.all(`SELECT name, deck_id FROM tournament_cubes WHERE event_id = ? ORDER BY id`, [row.id]),
      votes: votesForBackup(row.id),
    }));
}

/**
 * Brings back events that are gone, by the rules of tournamentService.restoreTournaments, which goes next.
 * One that is still here keeps its list, and only gets whoever is needed for a draft that comes back.
 * Returns { restored, events: Map(id in the backup -> { id, person(id) -> { id, name }, slot(at, the ref of a cube vote), cube(name, deck) }) }.
 */
export function restoreTournamentEvents(rows, { userId = null, restoredUserIds = [], deckIdMap = new Map() } = {}, errors = []) {
  const events = new Map();
  let restored = 0;
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!restoredUserIds.includes(row?.user_id) || !key(row.ref)) continue;
    const owner = userId || row.user_id;
    try {
      db.transaction(() => {
        const token = tokenOf(row, userId);
        const made = db.run(`INSERT INTO events (user_id, ref, name, share_token, reporting, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, COALESCE(?, datetime('now')), COALESCE(?, datetime('now'))) ON CONFLICT(user_id, ref) DO NOTHING`,
        [owner, row.ref, cleanName(row.name, 80) || 'Event', token, token && row.reporting ? 1 : 0, row.created_at ?? null, row.updated_at ?? null]);
        const { id } = db.get(`SELECT id FROM events WHERE user_id = ? AND ref = ?`, [owner, row.ref]);
        const listed = new Map((Array.isArray(row.players) ? row.players : []).map((p) => [p?.id, { name: cleanName(p?.name), gone: p?.gone ? 1 : 0 }]));
        const found = new Map(); // their id in the backup -> { id, name }
        const person = (was) => {
          const p = listed.get(was);
          if (!p?.name) return null;
          if (!found.has(was)) {
            const people = db.all(`SELECT id, name FROM event_players WHERE event_id = ?`, [id]);
            const same = people.find((x) => nameKey(x.name) === nameKey(p.name)) ?? (made.changes ? null : people.find((x) => x.id === was));
            const now = same ?? { id: addPerson(id, p.name), name: p.name };
            if (!same && p.gone) db.run(`UPDATE event_players SET gone = 1 WHERE id = ?`, [now.id]);
            found.set(was, now);
          }
          return found.get(was);
        };
        const cube = (name, deck) => eventCube({ id, user_id: owner }, { name: cleanName(name, 80) || 'Cube', deckId: deck });
        for (const c of Array.isArray(row.cubes) ? row.cubes : []) {
          const deck = deckIdMap.get(c.deck_id) ?? null;
          // Decks restored over themselves have new ids: the cube on the list is still the same one
          const lost = !made.changes && deck && db.get(`SELECT id FROM tournament_cubes WHERE event_id = ? AND deck_id IS NULL AND name = ?`, [id, c.name]);
          if (lost) db.run(`UPDATE tournament_cubes SET deck_id = ? WHERE id = ?`, [deck, lost.id]);
          else if (made.changes) cube(c.name, deck);
        }
        if (made.changes) {
          for (const was of listed.keys()) person(was);
          attach('event_id', id, row, { player: (p) => person(p)?.id ?? null, token, userId, restoredUserIds, deckIdMap });
          restored++;
        }
        restoreVotes({ id }, row.votes, { person, cube, deckIdMap, time, clean: cleanName });
        events.set(row.id, { id, person, cube, slot: (at, vote) => (vote && slotOfVote(id, vote)) ?? slotAt(id, time(at)) });
      });
    } catch (e) {
      errors.push(`Event: ${e.message}`);
    }
  }
  return { restored, events };
}
