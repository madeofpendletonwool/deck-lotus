/**
 * Other accounts in a tournament or an event: its helpers, and players linked to their name. An event's
 * helpers have their role in all of its drafts, and an account linked there is for all of them too.
 *
 * Both begin with an invitation, which does nothing until that person accepts it: nobody appears in a
 * stranger's tournament unasked. Whoever invites gets the same answer whether or not the username
 * exists, and the invitation is listed as waiting either way, also when it was declined or the account
 * is gone since. So it can't be used to find out who has an account here.
 *
 * What each role may do is decided in tournamentService.accessTo, eventService.eventAccess and
 * shared/tournamentOps.js. An account linked to a player has no access at all.
 */
import db from '../db/connection.js';
import { slidingLimit } from '../utils/slidingLimit.js';
import { HOST, OWNER, accessTo, note } from './tournamentService.js';
import { scopeOf } from './eventEntries.js';
import { eventAccess } from './eventService.js';
import { dropCopyOf } from './tournamentHistoryService.js';
import { heldByAnother, sharedRow } from './tournamentLiveService.js';

const fail = (statusCode, message) => Object.assign(new Error(message), { statusCode });
const invitations = slidingLimit({ max: 40, windowMs: 60 * 60 * 1000 }); // per person
const linking = slidingLimit({ max: 30, windowMs: 60 * 1000 });
const HELPER = ['co', 'judge'];
const ROLES = { co: 'co-organizer', judge: 'judge' };
const MAX_HELPERS = 30;

const eventPlayer = (eventId, id) => db.get(`SELECT id, name FROM event_players WHERE event_id = ? AND id = ?`, [eventId, Number(id) || 0]);

/** The same five things for a tournament and for an event. `key` is the column its rows have. */
function peopleOf({ key, word, access, hasPlayer }) {
  /** { helpers: [{ id, name, role, waiting }], players: [{ id, player, name, waiting }] } for the organizers. */
  function getPeople(userId, id) {
    const { row } = access(userId, id, HOST);
    const rows = db.all(`SELECT p.id, p.role, p.player_id AS player, p.state <> 'on' AS waiting, CASE WHEN p.state = 'on' THEN u.username ELSE p.name END AS name
      FROM tournament_people p LEFT JOIN users u ON u.id = p.user_id WHERE p.${key} = ? AND p.state <> 'off' ORDER BY p.id`, [row.id]);
    return {
      helpers: rows.filter((p) => p.role !== 'player').map(({ player, ...p }) => ({ ...p, waiting: !!p.waiting })),
      players: rows.filter((p) => p.role === 'player').map(({ role, ...p }) => ({ ...p, waiting: !!p.waiting })),
    };
  }

  /** { role: 'co' | 'judge' | 'player', name: a username, player: whose name it is, for 'player' } */
  function invite(userId, id, { role, name, player } = {}) {
    if (role !== 'player' && !HELPER.includes(role)) throw fail(400, 'role must be judge, co or player');
    const { row, actor } = access(userId, id, role === 'player' ? HOST : OWNER);
    const typed = String(name ?? '').trim().replace(/^@/, '');
    if (!/^[^\s@]{1,60}$/.test(typed)) throw fail(400, typed.includes('@') ? 'Type their username, not their email' : 'Type their Deck Lotus username');
    const self = typed.toLowerCase() === actor.name.toLowerCase();
    const { helpers, players } = getPeople(userId, id);
    const same = (p) => p.name.toLowerCase() === typed.toLowerCase();
    if (role === 'player') {
      if (key === 'tournament_id' && row.event_id) throw fail(400, "This is a draft in an event. Link players on the event's page");
      if (!hasPlayer(row, player)) throw fail(400, `That player is no longer in the ${word}`);
      if (players.some((p) => p.player === player && !p.waiting)) throw fail(409, 'That player is already linked to an account. Unlink it first');
      if (self) {
        db.transaction(() => link({ key, id: row.id }, userId, player, typed));
        return getPeople(userId, id);
      }
    } else {
      if (self) throw fail(400, `This is your own ${word}`);
      const known = helpers.find(same);
      if (known) throw fail(409, known.waiting ? `${known.name} is already invited` : `${known.name} is already helping`);
      if (helpers.length >= MAX_HELPERS) throw fail(400, `${word === 'event' ? 'An event' : 'A tournament'} can have ${MAX_HELPERS} helpers at most`);
    }
    if (!invitations(userId)) throw fail(429, 'Too many invitations in an hour. Try again later');
    // Nothing from here on may depend on whether there is such an account
    const user = db.get(`SELECT id FROM users WHERE username = ? COLLATE NOCASE ORDER BY username = ? DESC, id LIMIT 1`, [typed, typed]);
    db.transaction(() => {
      if (role === 'player') db.run(`DELETE FROM tournament_people WHERE ${key} = ? AND player_id = ? AND state IN ('asked', 'declined')`, [row.id, player]);
      db.run(`INSERT INTO tournament_people (${key}, user_id, name, role, player_id) VALUES (?, ?, ?, ?, ?)`, [row.id, user?.id ?? null, typed, role, role === 'player' ? player : null]);
    });
    return getPeople(userId, id);
  }

  function personIn(row, personId) {
    const person = db.get(`SELECT p.*, u.username FROM tournament_people p LEFT JOIN users u ON u.id = p.user_id WHERE p.id = ? AND p.${key} = ? AND p.state <> 'off'`, [personId, row.id]);
    if (!person) throw fail(404, `That person is no longer in the ${word}`);
    return person;
  }

  /** Make a judge a co-organizer or the other way around. It counts from their next request. */
  function changeHelper(userId, id, personId, { role } = {}) {
    const { row, actor } = access(userId, id, OWNER);
    const person = personIn(row, personId);
    if (!HELPER.includes(role) || person.role === 'player') throw fail(400, 'role must be judge or co');
    db.run(`UPDATE tournament_people SET role = ? WHERE id = ?`, [role, person.id]);
    if (person.state === 'on' && role !== person.role) note(row.id, actor, `Made ${person.username} a ${ROLES[role]}`, null, key);
    return getPeople(userId, id);
  }

  /** Remove a helper, undo a player's link, or take back an invitation. */
  function removePerson(userId, id, personId) {
    const { row, actor } = access(userId, id, HOST);
    const person = personIn(row, personId);
    if (person.role !== 'player') access(userId, id, OWNER);
    db.transaction(() => {
      if (person.role === 'player' && person.state === 'on') {
        dropCopyOf(person.id);
        db.run(`DELETE FROM tournament_people WHERE ${key} = ? AND user_id = ? AND player_id = ? AND state = 'off'`, [row.id, person.user_id, person.player_id]);
        db.run(`UPDATE tournament_people SET state = 'off', deck_id = NULL WHERE id = ?`, [person.id]);
      } else db.run(`DELETE FROM tournament_people WHERE id = ?`, [person.id]);
      if (person.role !== 'player' && person.state === 'on') {
        dropFromDrafts(row, person.user_id);
        note(row.id, actor, `Removed ${person.username} as a ${ROLES[person.role]}`, null, key);
      }
    });
    return getPeople(userId, id);
  }

  /** Whoever stops helping with an event doesn't keep one of its drafts from before it was in there. */
  function dropFromDrafts(row, userId) {
    if (key !== 'event_id') return;
    db.run(`DELETE FROM tournament_people WHERE user_id = ? AND role <> 'player' AND state = 'on' AND tournament_id IN (SELECT id FROM tournaments WHERE event_id = ?)`, [userId, row.id]);
  }

  /** Stop helping. */
  function leave(userId, id) {
    const { row, actor } = access(userId, id, HELPER);
    if (key === 'tournament_id' && row.in_event) throw fail(400, "You help with the whole event. You can stop on the event's page");
    db.transaction(() => {
      note(row.id, actor, 'Stopped helping', null, key);
      db.run(`DELETE FROM tournament_people WHERE ${key} = ? AND user_id = ? AND role <> 'player' AND state = 'on'`, [row.id, userId]);
      dropFromDrafts(row, userId);
    });
    return { ok: true };
  }
  return { getPeople, invite, changeHelper, removePerson, leave };
}

export const inTournament = peopleOf({ key: 'tournament_id', word: 'tournament', access: accessTo, hasPlayer: (row, id) => JSON.parse(row.data).players.some((p) => p.id === id) });
export const inEvent = peopleOf({ key: 'event_id', word: 'event', access: eventAccess, hasPlayer: (row, id) => !!eventPlayer(row.id, id) });

// ---- The invited person's side --------------------------------------------------------------

/** What this user was asked and hasn't answered: [{ id, tournament: its name or the event's, event: is it one, from, role, player: a name | null }]. */
export function myInvitations(userId) {
  return db.all(`SELECT p.id, p.role, p.player_id, t.data, e.id AS event, e.name, o.username AS "from" FROM tournament_people p
    LEFT JOIN tournaments t ON t.id = p.tournament_id LEFT JOIN events e ON e.id = p.event_id JOIN users o ON o.id = COALESCE(t.user_id, e.user_id)
    WHERE p.user_id = ? AND p.state = 'asked' ORDER BY p.id`, [userId])
    .map(({ data, player_id: player, event, name, ...p }) => {
      const t = event ? null : JSON.parse(data);
      return { ...p, tournament: event ? name : t.name, event: !!event, player: (event ? eventPlayer(event, player) : t.players.find((x) => x.id === player))?.name ?? null };
    });
}

/** { accept: true | false }. Returns { tournament, event }: the id of what a helper can open now, else null. */
export function answerInvitation(userId, invitationId, { accept } = {}) {
  if (typeof accept !== 'boolean') throw fail(400, 'accept must be true or false');
  const asked = db.get(`SELECT * FROM tournament_people WHERE id = ? AND user_id = ? AND state = 'asked'`, [invitationId, userId]);
  if (!asked) throw fail(404, 'That invitation was taken back');
  const helps = asked.role !== 'player';
  const [key, id, access] = asked.event_id ? ['event_id', asked.event_id, eventAccess] : ['tournament_id', asked.tournament_id, accessTo];
  db.transaction(() => {
    if (!accept) db.run(`UPDATE tournament_people SET state = 'declined' WHERE id = ?`, [asked.id]);
    else if (!helps) link({ key, id }, userId, asked.player_id, asked.name);
    else {
      db.run(`DELETE FROM tournament_people WHERE ${key} = ? AND user_id = ? AND role <> 'player' AND id <> ?`, [id, userId, asked.id]);
      db.run(`UPDATE tournament_people SET state = 'on' WHERE id = ?`, [asked.id]);
      note(id, access(userId, id).actor, `Joined as a ${ROLES[asked.role]}`, null, key);
    }
  });
  return { tournament: accept && helps ? asked.tournament_id : null, event: accept && helps ? asked.event_id : null };
}

// ---- Players' accounts ----------------------------------------------------------------------

/** One account per name, and one name per account: picking another lets go of the first. */
function link({ key, id }, userId, player, name) {
  const holder = db.get(`SELECT user_id FROM tournament_people WHERE ${key} = ? AND player_id = ? AND role = 'player' AND state = 'on'`, [id, player]);
  if (holder?.user_id === userId) return;
  if (holder) throw fail(409, 'That name is already linked to another account. Ask the organizer');
  const mine = db.get(`SELECT id FROM tournament_people WHERE ${key} = ? AND user_id = ? AND role = 'player' AND state = 'on'`, [id, userId]);
  if (mine) {
    dropCopyOf(mine.id);
    db.run(`DELETE FROM tournament_people WHERE id = ?`, [mine.id]);
  }
  db.run(`DELETE FROM tournament_people WHERE ${key} = ? AND user_id = ? AND player_id = ?`, [id, userId, player]);
  db.run(`INSERT INTO tournament_people (${key}, user_id, name, role, player_id, state) VALUES (?, ?, ?, 'player', ?, 'on')`, [id, userId, name, player]);
}

const linkedTo = ({ key, id }, userId) => db.get(`SELECT id, player_id FROM tournament_people WHERE ${key} = ? AND user_id = ? AND role = 'player' AND state = 'on'`, [id, userId]);

/**
 * For someone signed in on the public page, a tournament's or an event's: { account: their username,
 * player: the name they're linked to here or null }. This is the only answer that says so, and only to them.
 */
export function pageLink(userId, token) {
  const scope = scopeAt(token);
  const mine = linkedTo(scope, userId);
  return { account: db.get(`SELECT username FROM users WHERE id = ?`, [userId]).username, player: mine ? scope.here(mine.player_id) : null };
}
/** A draft's own page links to the person at the event. */
const scopeAt = (token) => {
  const { kind, row } = sharedRow(token);
  return { ...(kind === 'event' ? { key: 'event_id', id: row.id, there: (p) => eventPlayer(row.id, p)?.id ?? null, here: (p) => p } : scopeOf(row)), kind, row };
};

/** Link yourself to a player, with the public link. A name another phone picked is that phone's to link. */
export function linkFromPage(userId, token, { player, secret } = {}) {
  if (!linking(userId)) throw fail(429, 'Too many tries. Wait a minute');
  const scope = scopeAt(token);
  const theirs = scope.kind === 'event' || JSON.parse(scope.row.data).players.some((p) => p.id === player) ? scope.there(player) : null;
  if (theirs == null) throw fail(400, `That player is no longer in the ${scope.kind}`);
  if (heldByAnother(scope, theirs, secret)) throw fail(409, 'Another phone already picked that name');
  if (db.get(`SELECT 1 FROM tournament_people WHERE ${scope.key} = ? AND user_id = ? AND player_id = ? AND state = 'off'`, [scope.id, userId, theirs])) {
    throw fail(403, 'The organizer unlinked you from this name. Ask them to link you again');
  }
  const { account } = pageLink(userId, token);
  db.transaction(() => link(scope, userId, theirs, account));
  return pageLink(userId, token);
}

export function unlinkFromPage(userId, token) {
  const mine = linkedTo(scopeAt(token), userId);
  if (mine) {
    dropCopyOf(mine.id);
    db.run(`DELETE FROM tournament_people WHERE id = ?`, [mine.id]);
  }
  return pageLink(userId, token);
}
