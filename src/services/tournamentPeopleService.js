/**
 * Other accounts in a tournament: its helpers, and players linked to their name.
 *
 * Both begin with an invitation, which does nothing until that person accepts it: nobody appears in a
 * stranger's tournament unasked. Whoever invites gets the same answer whether or not the username
 * exists, and the invitation is listed as waiting either way, also when it was declined or the account
 * is gone since. So it can't be used to find out who has an account here.
 *
 * What each role may do is decided in tournamentService.accessTo and shared/tournamentOps.js. An
 * account linked to a player has no access to the tournament at all.
 */
import db from '../db/connection.js';
import { slidingLimit } from '../utils/slidingLimit.js';
import { HOST, OWNER, accessTo, note } from './tournamentService.js';
import { dropCopyOf } from './tournamentHistoryService.js';
import { heldByAnother, sharedRow } from './tournamentLiveService.js';

const fail = (statusCode, message) => Object.assign(new Error(message), { statusCode });
const invitations = slidingLimit({ max: 40, windowMs: 60 * 60 * 1000 }); // per person
const linking = slidingLimit({ max: 30, windowMs: 60 * 1000 });
const HELPER = ['co', 'judge'];
const ROLES = { co: 'co-organizer', judge: 'judge' };
const MAX_HELPERS = 30;

/** { helpers: [{ id, name, role, waiting }], players: [{ id, player, name, waiting }] } for the organizers. */
export function getPeople(userId, id) {
  const { row } = accessTo(userId, id, HOST);
  const rows = db.all(`SELECT p.id, p.role, p.player_id AS player, p.state <> 'on' AS waiting, CASE WHEN p.state = 'on' THEN u.username ELSE p.name END AS name
    FROM tournament_people p LEFT JOIN users u ON u.id = p.user_id WHERE p.tournament_id = ? AND p.state <> 'off' ORDER BY p.id`, [row.id]);
  return {
    helpers: rows.filter((p) => p.role !== 'player').map(({ player, ...p }) => ({ ...p, waiting: !!p.waiting })),
    players: rows.filter((p) => p.role === 'player').map(({ role, ...p }) => ({ ...p, waiting: !!p.waiting })),
  };
}

const playersOf = (row) => JSON.parse(row.data).players;

/** { role: 'co' | 'judge' | 'player', name: a username, player: whose name it is, for 'player' } */
export function invite(userId, id, { role, name, player } = {}) {
  if (role !== 'player' && !HELPER.includes(role)) throw fail(400, 'role must be judge, co or player');
  const { row, actor } = accessTo(userId, id, role === 'player' ? HOST : OWNER);
  const typed = String(name ?? '').trim().replace(/^@/, '');
  if (!/^[^\s@]{1,60}$/.test(typed)) throw fail(400, typed.includes('@') ? 'Type their username, not their email' : 'Type their Deck Lotus username');
  const self = typed.toLowerCase() === actor.name.toLowerCase();
  const { helpers, players } = getPeople(userId, id);
  const same = (p) => p.name.toLowerCase() === typed.toLowerCase();
  if (role === 'player') {
    if (!playersOf(row).some((p) => p.id === player)) throw fail(400, 'That player is no longer in the tournament');
    if (players.some((p) => p.player === player && !p.waiting)) throw fail(409, 'That player is already linked to an account. Unlink it first');
    if (self) {
      db.transaction(() => link(row.id, userId, player, typed));
      return getPeople(userId, id);
    }
  } else {
    if (self) throw fail(400, 'This is your own tournament');
    const known = helpers.find(same);
    if (known) throw fail(409, known.waiting ? `${known.name} is already invited` : `${known.name} is already helping`);
    if (helpers.length >= MAX_HELPERS) throw fail(400, `A tournament can have ${MAX_HELPERS} helpers at most`);
  }
  if (!invitations(userId)) throw fail(429, 'Too many invitations in an hour. Try again later');
  // Nothing from here on may depend on whether there is such an account
  const user = db.get(`SELECT id FROM users WHERE username = ? COLLATE NOCASE ORDER BY username = ? DESC, id LIMIT 1`, [typed, typed]);
  db.transaction(() => {
    if (role === 'player') db.run(`DELETE FROM tournament_people WHERE tournament_id = ? AND player_id = ? AND state IN ('asked', 'declined')`, [row.id, player]);
    db.run(`INSERT INTO tournament_people (tournament_id, user_id, name, role, player_id) VALUES (?, ?, ?, ?, ?)`, [row.id, user?.id ?? null, typed, role, role === 'player' ? player : null]);
  });
  return getPeople(userId, id);
}

function personIn(row, personId) {
  const person = db.get(`SELECT p.*, u.username FROM tournament_people p LEFT JOIN users u ON u.id = p.user_id WHERE p.id = ? AND p.tournament_id = ? AND p.state <> 'off'`, [personId, row.id]);
  if (!person) throw fail(404, 'That person is no longer in the tournament');
  return person;
}

/** Make a judge a co-organizer or the other way around. It counts from their next request. */
export function changeHelper(userId, id, personId, { role } = {}) {
  const { row, actor } = accessTo(userId, id, OWNER);
  const person = personIn(row, personId);
  if (!HELPER.includes(role) || person.role === 'player') throw fail(400, 'role must be judge or co');
  db.run(`UPDATE tournament_people SET role = ? WHERE id = ?`, [role, person.id]);
  if (person.state === 'on' && role !== person.role) note(row.id, actor, `Made ${person.username} a ${ROLES[role]}`);
  return getPeople(userId, id);
}

/** Remove a helper, undo a player's link, or take back an invitation. */
export function removePerson(userId, id, personId) {
  const { row, actor } = accessTo(userId, id, HOST);
  const person = personIn(row, personId);
  if (person.role !== 'player') accessTo(userId, id, OWNER);
  db.transaction(() => {
    if (person.role === 'player' && person.state === 'on') {
      dropCopyOf(person.id);
      db.run(`DELETE FROM tournament_people WHERE tournament_id = ? AND user_id = ? AND player_id = ? AND state = 'off'`, [row.id, person.user_id, person.player_id]);
      db.run(`UPDATE tournament_people SET state = 'off', deck_id = NULL WHERE id = ?`, [person.id]);
    } else db.run(`DELETE FROM tournament_people WHERE id = ?`, [person.id]);
    if (person.role !== 'player' && person.state === 'on') note(row.id, actor, `Removed ${person.username} as a ${ROLES[person.role]}`);
  });
  return getPeople(userId, id);
}

/** Stop helping. */
export function leave(userId, id) {
  const { row, actor } = accessTo(userId, id, HELPER);
  db.transaction(() => {
    note(row.id, actor, 'Stopped helping');
    db.run(`DELETE FROM tournament_people WHERE tournament_id = ? AND user_id = ? AND role <> 'player' AND state = 'on'`, [row.id, userId]);
  });
  return { ok: true };
}

// ---- The invited person's side --------------------------------------------------------------

/** What this user was asked and hasn't answered: [{ id, tournament, from, role, player: a name | null }]. */
export function myInvitations(userId) {
  return db.all(`SELECT p.id, p.role, p.player_id, t.data, o.username AS "from" FROM tournament_people p
    JOIN tournaments t ON t.id = p.tournament_id JOIN users o ON o.id = t.user_id WHERE p.user_id = ? AND p.state = 'asked' ORDER BY p.id`, [userId])
    .map(({ data, player_id: player, ...p }) => {
      const t = JSON.parse(data);
      return { ...p, tournament: t.name, player: t.players.find((x) => x.id === player)?.name ?? null };
    });
}

/** { accept: true | false }. Returns { tournament: its id for a helper, else null }. */
export function answerInvitation(userId, invitationId, { accept } = {}) {
  if (typeof accept !== 'boolean') throw fail(400, 'accept must be true or false');
  const asked = db.get(`SELECT * FROM tournament_people WHERE id = ? AND user_id = ? AND state = 'asked'`, [invitationId, userId]);
  if (!asked) throw fail(404, 'That invitation was taken back');
  const helps = asked.role !== 'player';
  db.transaction(() => {
    if (!accept) db.run(`UPDATE tournament_people SET state = 'declined' WHERE id = ?`, [asked.id]);
    else if (!helps) link(asked.tournament_id, userId, asked.player_id, asked.name);
    else {
      db.run(`DELETE FROM tournament_people WHERE tournament_id = ? AND user_id = ? AND role <> 'player' AND id <> ?`, [asked.tournament_id, userId, asked.id]);
      db.run(`UPDATE tournament_people SET state = 'on' WHERE id = ?`, [asked.id]);
      note(asked.tournament_id, accessTo(userId, asked.tournament_id).actor, `Joined as a ${ROLES[asked.role]}`);
    }
  });
  return { tournament: accept && helps ? asked.tournament_id : null };
}

// ---- Players' accounts ----------------------------------------------------------------------

/** One account per name, and one name per account: picking another lets go of the first. */
function link(tournamentId, userId, player, name) {
  const holder = db.get(`SELECT user_id FROM tournament_people WHERE tournament_id = ? AND player_id = ? AND state = 'on'`, [tournamentId, player]);
  if (holder?.user_id === userId) return;
  if (holder) throw fail(409, 'That name is already linked to another account. Ask the organizer');
  const mine = db.get(`SELECT id FROM tournament_people WHERE tournament_id = ? AND user_id = ? AND role = 'player' AND state = 'on'`, [tournamentId, userId]);
  if (mine) {
    dropCopyOf(mine.id);
    db.run(`DELETE FROM tournament_people WHERE id = ?`, [mine.id]);
  }
  db.run(`DELETE FROM tournament_people WHERE tournament_id = ? AND user_id = ? AND player_id = ?`, [tournamentId, userId, player]);
  db.run(`INSERT INTO tournament_people (tournament_id, user_id, name, role, player_id, state) VALUES (?, ?, ?, 'player', ?, 'on')`, [tournamentId, userId, name, player]);
}

/**
 * For someone signed in on the public page: { account: their username, player: the name they're linked
 * to here or null }. This is the only answer that says so, and only to them.
 */
export function pageLink(userId, token) {
  const row = sharedRow(token);
  return {
    account: db.get(`SELECT username FROM users WHERE id = ?`, [userId]).username,
    player: db.get(`SELECT player_id FROM tournament_people WHERE tournament_id = ? AND user_id = ? AND role = 'player' AND state = 'on'`, [row.id, userId])?.player_id ?? null,
  };
}

/** Link yourself to a player, with the public link. A name another phone picked is that phone's to link. */
export function linkFromPage(userId, token, { player, secret } = {}) {
  if (!linking(userId)) throw fail(429, 'Too many tries. Wait a minute');
  const row = sharedRow(token);
  if (!playersOf(row).some((p) => p.id === player)) throw fail(400, 'That player is no longer in the tournament');
  if (heldByAnother(row, player, secret)) throw fail(409, 'Another phone already picked that name');
  if (db.get(`SELECT 1 FROM tournament_people WHERE tournament_id = ? AND user_id = ? AND player_id = ? AND state = 'off'`, [row.id, userId, player])) {
    throw fail(403, 'The organizer unlinked you from this name. Ask them to link you again');
  }
  const { account } = pageLink(userId, token);
  db.transaction(() => link(row.id, userId, player, account));
  return pageLink(userId, token);
}

export function unlinkFromPage(userId, token) {
  const row = sharedRow(token);
  const mine = db.get(`SELECT id FROM tournament_people WHERE tournament_id = ? AND user_id = ? AND role = 'player' AND state = 'on'`, [row.id, userId]);
  if (mine) {
    dropCopyOf(mine.id);
    db.run(`DELETE FROM tournament_people WHERE id = ?`, [mine.id]);
  }
  return pageLink(userId, token);
}
