/**
 * The open tournament and getting changes to it saved. Each change is a small operation
 * (shared/tournamentOps.js) that shows at once, joins a queue and is sent in the background. The
 * server applies it to its latest version and answers with that, and what's still queued is applied
 * on top. Until the server has a change, a copy stays in this browser, so a venue's bad wifi, a closed
 * tab or a flat battery doesn't lose results.
 */
import api from './api.js';
import { cleanTournament, newTournament } from '../../../shared/tournament.js';
import { applyOp, mayDo } from '../../../shared/tournamentOps.js';

const RETRY_MS = 5000;
const TIMEOUT_MS = 12000; // a venue's wifi can swallow a request without ever failing it
const BATCH = 100;
const randomId = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('');

const page = randomId(); // two tabs keep their unsent work apart
/**
 * { user, id (null: not on the server yet), ref, rev, base: the server's version, queue: [op],
 *   data: base with the queue applied, create: store it even without changes, shared, reporting,
 *   role: 'owner' | 'co' | 'judge', who this account is in it,
 *   problems: [text], legacy: { data, writer } from a page that saved whole tournaments }
 */
let open = null;
let saving = null; // the save under way, as a promise
let waiting = false; // the last try didn't get through
let timer = null;
let skew = 0; // the server's clock minus this device's
let onChange = () => {};

export const current = () => open;
export const isWaiting = () => waiting;
/** Work saved by a page from before helpers has no role: it was the owner's. */
const actorOf = (doc) => ({ role: doc.role || 'owner' });
/** Who this account is in the open tournament, and whether that lets it do an operation of this type. */
export const role = () => actorOf(open).role;
export const can = (type) => mayDo(actorOf(open), type);
/** The time on the server, which the round clock runs on. */
export const now = () => Date.now() + skew;
/**
 * `fn(reason, text)` runs when the open tournament changes other than by act():
 * 'saved' | 'waiting' | 'gone' | 'remote', 'role' when this account became something else in it, and
 * 'hint' with something worth a passing mention.
 */
export function subscribe(fn) { onChange = fn; }

function userId() {
  try {
    return JSON.parse(atob(api.token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).userId;
  } catch {
    return null;
  }
}

async function request(path, method = 'GET', body = undefined) {
  const started = Date.now();
  const row = await api.request(`/tournaments${path}`, { method, body: body && JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT_MS) });
  const ended = Date.now();
  if (row.now && ended - started < 4000) skew = row.now - Math.round((started + ended) / 2);
  return row;
}
export const list = () => request('');

// ---- Work the server doesn't have yet -------------------------------------------------------

const unsent = (doc) => doc.queue.length > 0 || !!doc.create || !!doc.legacy;
/** Kept per account, so signing in as someone else doesn't pick it up. */
const keyOf = (doc) => `tournament:${doc.user}:${page}`;

function keepLocal(doc = open) {
  try {
    if (doc && (unsent(doc) || doc.problems.length)) localStorage.setItem(keyOf(doc), JSON.stringify(doc));
    else if (doc) localStorage.removeItem(keyOf(doc));
  } catch {
    // Storage full or off: sending it still goes ahead
  }
}

/** Everything other tabs, or this browser earlier, left behind, as [key, doc]. */
function leftovers() {
  const user = userId();
  const found = [];
  for (const key of Object.keys(localStorage)) {
    if (key !== `tournament:${user}` && !(key.startsWith(`tournament:${user}:`) && !key.endsWith(page))) continue;
    try {
      const kept = JSON.parse(localStorage.getItem(key));
      if (kept?.base) found.push([key, { ...kept, user, base: cleanTournament(kept.base), data: cleanTournament(kept.data) }]);
      // From before operations: the whole tournament, still to be saved
      else if (kept?.data) {
        const data = cleanTournament(kept.data);
        found.push([key, blank({ user, id: kept.id, ref: kept.ref, rev: kept.rev, base: data, legacy: { data, writer: kept.writer } })]);
      }
    } catch {
      localStorage.removeItem(key);
    }
  }
  return found;
}

/** Pick up work this browser never got to send, or null. */
export function resumeUnsaved() {
  if (open && unsent(open)) { save(); return open; }
  if (open) return null;
  const [first, ...rest] = leftovers();
  if (!first) return null;
  [, open] = first;
  keepLocal();
  localStorage.removeItem(first[0]);
  save();
  sendOthers(rest);
  return open;
}

/** Unsent work on other tournaments goes in the background. Sending twice does no harm. */
async function sendOthers(rest) {
  for (const [key, doc] of rest) {
    try {
      await push(doc);
      localStorage.removeItem(key);
      if (open && doc.problems.length) {
        open.problems.push(...doc.problems);
        onChange('remote');
      }
    } catch (error) {
      if (error.status !== 404) continue;
      localStorage.removeItem(key);
      if (lose(doc)) onChange('remote');
    }
  }
}

/**
 * The server says the tournament isn't there, for this account: it was deleted, or its owner removed
 * this helper. What was still waiting can't be sent any more, so say so, until it has been read.
 */
function lose(doc) {
  const { name } = doc.data;
  if (doc.queue.length || actorOf(doc).role !== 'owner') {
    keepLosses([...losses(), {
      title: `You can't open ${name || 'the tournament'} any more`,
      why: actorOf(doc).role === 'owner' ? 'It was deleted on another device.' : 'Its owner deleted it, or removed you as a helper.',
      changes: doc.queue.map((op) => describe(op, doc.data)),
    }]);
  }
  Object.assign(doc, { queue: [], create: false, legacy: null, problems: [] });
  keepLocal(doc);
  return losses().length > 0;
}
const lossesKey = () => `tournament-lost:${userId()}`;
/** [{ title, why, changes: [text] }] */
export function losses() {
  try {
    return JSON.parse(localStorage.getItem(lossesKey())) || [];
  } catch {
    return [];
  }
}
function keepLosses(list) {
  try {
    if (list.length) localStorage.setItem(lossesKey(), JSON.stringify(list.slice(-5)));
    else localStorage.removeItem(lossesKey());
  } catch {
    // Storage is off
  }
}
export const dismissLosses = () => keepLosses([]);

// ---- Opening --------------------------------------------------------------------------------

const blank = (fields) => ({ id: null, rev: 0, ref: null, queue: [], problems: [], data: fields.base, ...fields });

function take(doc, row) {
  Object.assign(doc, { id: row.id, rev: row.rev, base: cleanTournament(row.data), shared: row.shared, reporting: row.reporting, role: row.role });
  doc.data = doc.base;
  for (const op of doc.queue) {
    try {
      doc.data = applyOp(doc.data, op, actorOf(doc), now());
    } catch {
      // Overtaken by someone else's change. The server says so when it gets there
    }
  }
}

export async function load(id) {
  await settle();
  const row = await request(`/${id}`);
  open = blank({ user: userId(), base: row.data });
  take(open, row);
  return open;
}

/** A blank tournament. Nothing is stored until it's changed, unless `create`. */
export async function start({ create = false, ...options } = {}) {
  await settle();
  open = blank({ user: userId(), ref: randomId(), base: newTournament(options), create });
  keepLocal();
  if (create) save();
  return open;
}

/** Leaving a tournament with unsent changes: try once more, and refuse if they can't be sent. */
async function settle() {
  if (!open) return;
  if (unsent(open)) {
    await save();
    if (open && unsent(open)) throw new Error("The open tournament isn't saved yet. Check your connection and try again.");
  }
  if (open) {
    open.problems = [];
    keepLocal();
  }
}

export function dismissProblems() {
  open.problems = [];
  keepLocal();
}

// ---- Changing -------------------------------------------------------------------------------

/** Apply an operation here and send it. Throws, and changes nothing, when it isn't allowed. */
export function act(op) {
  const full = { ...op, id: randomId() };
  if (op.type === 'round') [full.seed] = crypto.getRandomValues(new Uint32Array(1));
  if (op.type === 'clock') full.at = now();
  open.data = applyOp(open.data, full, actorOf(open), now());
  open.queue.push(full);
  if (waiting || !navigator.onLine) announce(open);
  keepLocal();
  save();
}

/**
 * Pairings and brackets made while offline are read out to the room, so they go along with the
 * operation and the server keeps them. Online, the server pairs by itself, from results this page may not have yet.
 */
function announce(doc) {
  let t = doc.base;
  for (const op of doc.queue) {
    try {
      t = applyOp(t, op, actorOf(doc), now());
      if (['round', 'playoff'].includes(op.type) && t.playoff) op.seeds ||= t.playoff.seeds;
      else if (op.type === 'round' && t.teams) op.teams ||= t.teams;
      else if (op.type === 'round') op.pairs ||= t.matches.filter((m) => m.round === op.round).map((m) => [m.seat_a, m.seat_b]);
    } catch {
      // Didn't apply here either
    }
  }
}

/** Send everything `doc` has waiting. Throws when the server can't be reached or won't have it. */
async function push(doc) {
  if (doc.legacy) await pushWhole(doc);
  if (!doc.id) {
    take(doc, await request('', 'POST', { data: doc.base, ref: doc.ref }));
    doc.create = false;
  }
  while (doc.queue.length) {
    const sent = doc.queue.slice(0, BATCH);
    const row = await request(`/${doc.id}/ops`, 'POST', { ops: sent });
    doc.queue = doc.queue.slice(sent.length);
    sent.forEach((op, i) => {
      const { error } = row.results[i];
      // Two people started the round at once: both see the same pairings now, and nothing was lost
      if (error && ['round', 'playoff'].includes(op.type) && !op.pairs && !op.seeds && !op.teams) onChange('hint', error);
      else if (error) doc.problems.push(`${describe(op, doc.data)}: ${error}`);
      else if (op.pairs && !samePairs(op, row.data)) doc.problems.push(`The tables for round ${op.round} are not the ones shown here before. Read them out again`);
      else if (op.seeds && row.data.playoff && JSON.stringify(op.seeds) !== JSON.stringify(row.data.playoff.seeds)) doc.problems.push('The bracket is not the one shown here before. Read it out again');
    });
    take(doc, row);
  }
}
const samePairs = (op, data) => {
  const made = data.matches.filter((m) => m.round === op.round);
  return op.pairs.every(([a, b]) => made.some((m) => m.seat_a === a && m.seat_b === b));
};

/** Unsaved work from before operations existed: the whole tournament, over the revision it knew. */
async function pushWhole(doc) {
  const { data, writer } = doc.legacy;
  try {
    if (!doc.id) {
      const row = await request('', 'POST', { data, ref: doc.ref, writer });
      Object.assign(doc, { id: row.id, rev: row.rev });
    }
    take(doc, await request(`/${doc.id}`, 'PUT', { data, rev: doc.rev, writer }));
  } catch (error) {
    if (error.status !== 409) throw error;
    doc.problems.push("Changes made here while offline weren't saved, because it was changed on another device since");
    take(doc, await request(`/${doc.id}`));
  }
  doc.legacy = null;
}

const NAMES = {
  playoff: 'Start the playoff', remove: 'Remove a player', order: 'Change the seats', rename: 'Rename a player', settings: 'Change the settings',
  finish: 'Finish the tournament', reopen: 'Reopen the tournament', clock: 'Change the clock', teams: 'Change the teams', team: 'Rename a team',
};
function describe(op, t) {
  const name = (id) => t.players.find((p) => p.id === id)?.name ?? 'A player';
  if (op.type === 'result') return `Round ${op.round}, ${name(op.a)} against ${name(op.b)}, ${op.score ? op.score.slice(0, 2).join('-') : 'clear the result'}`;
  if (op.type === 'round') return `Start round ${op.round}`;
  if (op.type === 'add') return `Add ${op.players.map((p) => p.name).join(', ')}`;
  if (op.type === 'undo') return `Undo round ${op.round}`;
  if (op.type === 'drop') return `${op.dropped ? 'Drop' : 'Return'} ${name(op.player)}`;
  if (op.type === 'sub') return op.by.name ? `Put ${op.by.name} in for ${name(op.player)}` : `Bring back ${name(op.by.id)}`;
  if (op.type === 'seat') return `Move ${name(op.player)}`;
  return NAMES[op.type] ?? 'A change';
}

export function save() {
  clearTimeout(timer);
  if (!saving && open && unsent(open) && open.user === userId()) saving = send(open).finally(() => { saving = null; });
  return saving;
}

async function send(doc) {
  const was = doc.role;
  const shown = JSON.stringify([doc.data, doc.problems]);
  try {
    await push(doc);
    waiting = false;
    keepLocal(doc);
    if (doc !== open) return;
    if (was && doc.role !== was) onChange('role');
    onChange(JSON.stringify([doc.data, doc.problems]) === shown ? 'saved' : 'remote');
  } catch (error) {
    keepLocal(doc);
    if (error.status === 404) {
      lose(doc);
      if (doc === open) open = null;
      onChange('gone');
    } else {
      waiting = true;
      announce(doc);
      keepLocal(doc);
      timer = setTimeout(save, RETRY_MS);
      onChange('waiting');
    }
  }
}

/** Pick up what others changed, when nothing here is waiting to be sent. */
export async function pull() {
  if (!open?.id || saving || unsent(open)) return;
  const doc = open;
  const { rev } = doc;
  const row = await request(`/${doc.id}`).catch((error) => (error.status === 404 ? 'gone' : null));
  if (open !== doc || saving || unsent(doc) || doc.rev !== rev || !row) return;
  if (row === 'gone') {
    lose(doc);
    open = null;
    onChange('gone');
  } else if (row.rev !== rev || row.shared !== doc.shared || row.reporting !== doc.reporting || row.role !== doc.role) {
    const was = doc.role;
    take(doc, row);
    if (row.role !== was) onChange('role');
    onChange('remote');
  }
}

export async function remove(id) {
  await request(`/${id}`, 'DELETE');
  forget(id);
}

/** Close the open tournament if it's this one, without keeping anything. */
function forget(id) {
  if (open?.id !== id) return;
  clearTimeout(timer);
  Object.assign(open, { queue: [], create: false, legacy: null, problems: [] });
  keepLocal();
  open = null;
}

/** Stop helping with the open tournament, once what was entered here has been sent. */
export async function leave() {
  const { id } = open;
  if (unsent(open)) await save();
  if (open && unsent(open)) throw new Error('Some changes are still waiting to be sent. Try again when you have a connection');
  await request(`/${id}/people/me`, 'DELETE');
  forget(id);
}

// ---- Around the tournament ------------------------------------------------------------------

/** A request about the open tournament, which has to be on the server for it. */
async function about(path, method, body) {
  if (!open.id) {
    open.create = true;
    await save();
  }
  if (!open?.id) throw new Error('No connection. Try again in a moment');
  return request(`/${open.id}${path}`, method, body);
}

/** The public page: { token, reporting, picked }. `path` and `method` as in src/routes/tournaments.js. */
export async function share(method = 'GET', body = undefined, path = '') {
  const state = await about(`/share${path}`, method, body);
  Object.assign(open, { shared: !!state.token, reporting: state.reporting });
  return state;
}
/** Helpers and players' accounts: { helpers, players }. */
export const people = (method = 'GET', body = undefined, path = '') => about(`/people${path}`, method, body);
/** Who changed what: { lines, more }, from before line `before` on. */
export const activity = (before = null) => about(`/activity${before ? `?before=${before}` : ''}`);

/** What this account was asked: to help with a tournament, or whether a player is them. */
export const invitations = () => request('/invitations');
export const answer = (id, accept) => request(`/invitations/${id}`, 'POST', { accept });

/** This account's own matches: { record, tournaments }. */
export const matches = () => request('/matches');
export const setPlayedDeck = (key, deckId) => request(`/matches/${key}/deck`, 'PUT', { deckId });
export const forgetMatches = (key) => request(`/matches/${key}`, 'DELETE');
