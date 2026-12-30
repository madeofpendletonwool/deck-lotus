/**
 * The open tournament and getting changes to it saved. Each change is a small operation
 * (shared/tournamentOps.js) that shows at once, joins a queue and is sent in the background. The
 * server applies it to its latest version and answers with that, and what's still queued is applied
 * on top. Until the server has a change, a copy stays in this browser, so a venue's bad wifi, a closed
 * tab or a flat battery doesn't lose results.
 *
 * In an event (eventStore.js) people go back and forth between drafts, so one with unsent changes is
 * put aside, not held open: every draft has its own queue and its own copy, and all of them are sent.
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
 *   event: { id, name } it is a draft of | null, cube, key: names its copy in this browser,
 *   problems: [text], legacy: { data, writer } from a page that saved whole tournaments }
 */
let open = null;
let aside = []; // drafts that aren't open, with changes to send or problems to read
let sending = false; // are those being sent
let saving = null; // the save under way, as a promise
let waiting = false; // the last try didn't get through
let timer = null;
let asideTimer = null;
let skew = 0; // the server's clock minus this device's
let onChange = () => {};

export const current = () => open;
export const isWaiting = () => waiting;
/** The copy of a tournament this page has, with what isn't sent yet, or null. */
export const copyOf = (id) => [open, ...aside].find((doc) => doc && doc.id === id) ?? null;
/** Drafts that aren't open, and have unsent changes or something to read. */
export const setAside = () => aside;
export const isUnsent = (doc) => unsent(doc);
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

/** Also for eventStore.js: a request that gives up in time, and keeps this clock right. */
export async function ask(path, method = 'GET', body = undefined) {
  const started = Date.now();
  const row = await api.request(path, { method, body: body && JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT_MS) });
  const ended = Date.now();
  if (row.now && ended - started < 4000) skew = row.now - Math.round((started + ended) / 2);
  return row;
}
const request = (path, method, body) => ask(`/tournaments${path}`, method, body);
export const list = () => request('');
export const account = userId;

// ---- Work the server doesn't have yet -------------------------------------------------------

const unsent = (doc) => doc.queue.length > 0 || !!doc.create || !!doc.legacy;
/** Kept per account, so signing in as someone else doesn't pick it up. */
const keyOf = (doc) => `tournament:${doc.user}:${page}:${doc.key}`;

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
    if (key !== `tournament:${user}` && (!key.startsWith(`tournament:${user}:`) || key.startsWith(`tournament:${user}:${page}`))) continue;
    try {
      const kept = JSON.parse(localStorage.getItem(key));
      if (kept?.base) found.push([key, { key: randomId(), ...kept, user, base: cleanTournament(kept.base), data: cleanTournament(kept.data) }]);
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

/** Take over what other tabs, or this browser earlier, left behind. Sending it twice does no harm. */
export function adopt() {
  for (const [key, doc] of leftovers()) {
    const mine = copyOf(doc.id);
    if (!doc.id || !mine) {
      keepLocal(doc);
      aside.push(doc);
    } else if (doc.queue.some((op) => !mine.queue.some((x) => x.id === op.id))) {
      // The same draft in two tabs: one queue from here on
      mine.queue.push(...doc.queue.filter((op) => !mine.queue.some((x) => x.id === op.id)));
      mine.problems.push(...doc.problems);
      take(mine, { ...mine, data: mine.base });
      keepLocal(mine);
    }
    localStorage.removeItem(key);
  }
  sendAside();
}

/** Pick up work this browser never got to send, or null. */
export function resumeUnsaved() {
  if (open && unsent(open)) { save(); return open; }
  adopt();
  const next = aside.find((doc) => !doc.event); // a draft goes by itself, from its event's page
  if (open || !next) return null;
  aside = aside.filter((doc) => doc !== next);
  open = next;
  save();
  return open;
}

/** There is a connection again. */
export function flush() {
  save();
  sendAside();
}

/** Send the drafts that aren't open, one after another, and again later if there is no connection. */
async function sendAside() {
  clearTimeout(asideTimer);
  if (sending) return;
  sending = true;
  let failed = false;
  for (const doc of [...aside]) {
    if (!unsent(doc) || doc.user !== userId()) continue;
    try {
      await push(doc);
      keepLocal(doc);
      // Problems of a draft wait on its event's page. Of anything else, wherever this person is
      if (doc !== open && !doc.event && doc.problems.length && open) {
        open.problems.push(...doc.problems.splice(0));
        keepLocal(doc);
      }
      onChange('aside');
    } catch (error) {
      if (error.status === 404) {
        if (lose(doc)) onChange('aside');
      } else {
        failed = true;
        announce(doc);
        keepLocal(doc);
      }
    }
  }
  aside = aside.filter((doc) => doc !== open && (unsent(doc) || doc.problems.length));
  sending = false;
  if (failed) asideTimer = setTimeout(sendAside, RETRY_MS);
  else if (aside.some((doc) => unsent(doc) && doc.user === userId())) sendAside();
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

const blank = (fields) => ({ id: null, rev: 0, ref: null, queue: [], problems: [], data: fields.base, event: null, cube: null, key: randomId(), ...fields });

function take(doc, row) {
  Object.assign(doc, { id: row.id, rev: row.rev, base: cleanTournament(row.data), shared: row.shared, reporting: row.reporting, role: row.role, event: row.event ?? null, cube: row.cube ?? null });
  doc.data = doc.base;
  for (const op of doc.queue) {
    try {
      doc.data = applyOp(doc.data, op, actorOf(doc), now());
    } catch {
      // Overtaken by someone else's change. The server says so when it gets there
    }
  }
}

/** Open a tournament. `known` is a row of it from before, for a draft: it opens at once, and without a connection. */
export async function load(id, known = null) {
  if (open?.id === id) return open;
  await settle(!!known);
  const mine = aside.find((doc) => doc.id === id);
  if (mine) {
    aside = aside.filter((doc) => doc !== mine);
    open = mine;
    save();
    return open;
  }
  const row = known ?? await request(`/${id}`);
  open = blank({ user: userId(), base: row.data });
  take(open, row);
  if (known) pull();
  return open;
}

/** Leave the open tournament for its event. What isn't sent yet goes on being sent. */
export async function putAside() {
  await settle(true);
  open = null;
}

/** A blank tournament. Nothing is stored until it's changed, unless `create`. */
export async function start({ create = false, ...options } = {}) {
  await settle();
  open = blank({ user: userId(), ref: randomId(), base: newTournament(options), create });
  keepLocal();
  if (create) save();
  return open;
}

/** Leaving a tournament with unsent changes: a draft is put aside. For another, try once more, and refuse if they can't be sent. */
async function settle(toDraft = false) {
  if (!open) return;
  if (toDraft && open.id && (unsent(open) || saving)) {
    clearTimeout(timer);
    const doc = open;
    open = null;
    aside.push(doc);
    waiting = false;
    if (saving) saving.then(sendAside);
    else sendAside();
    return;
  }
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
  if (op.type === 'round') {
    [full.seed] = crypto.getRandomValues(new Uint32Array(1));
    full.day = new Date().toLocaleDateString('sv'); // YYYY-MM-DD here, for the cube's Events
  }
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

/** Send everything `doc` has waiting, one request at a time. Throws when the server can't be reached or won't have it. */
function push(doc) {
  if (!pushing.has(doc)) pushing.set(doc, sendAll(doc).finally(() => pushing.delete(doc)));
  return pushing.get(doc);
}
const pushing = new Map(); // doc -> the promise of what is being sent
async function sendAll(doc) {
  if (doc.legacy) await pushWhole(doc);
  if (!doc.id) {
    take(doc, await request('', 'POST', { data: doc.base, ref: doc.ref }));
    doc.create = false;
  }
  while (doc.queue.length) {
    const sent = doc.queue.slice(0, BATCH);
    const row = await request(`/${doc.id}/ops`, 'POST', { ops: sent });
    doc.queue = doc.queue.filter((op) => !sent.includes(op));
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
    if (doc !== open) { onChange('aside'); return; }
    if (was && doc.role !== was) onChange('role');
    onChange(JSON.stringify([doc.data, doc.problems]) === shown ? 'saved' : 'remote');
  } catch (error) {
    keepLocal(doc);
    if (doc !== open) {
      if (error.status === 404) lose(doc);
      return; // it was put aside, and sendAside tries again
    }
    if (error.status === 404) {
      lose(doc);
      open = null;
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
  const facts = (x) => JSON.stringify([x.shared, x.reporting, x.role, x.event?.id, x.event?.name, x.cube]);
  const row = await request(`/${doc.id}`).catch((error) => (error.status === 404 ? 'gone' : null));
  if (open !== doc || saving || unsent(doc) || doc.rev !== rev || !row) return;
  if (row === 'gone') {
    lose(doc);
    open = null;
    onChange('gone');
  } else if (row.rev !== rev || facts(row) !== facts(doc)) {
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

/** Close the tournament if it's open or put aside, without keeping anything. */
export function forget(id) {
  for (const doc of aside.filter((x) => x.id === id)) {
    Object.assign(doc, { queue: [], create: false, legacy: null, problems: [] });
    keepLocal(doc);
  }
  aside = aside.filter((x) => x.id !== id);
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

/** Have everything of the open tournament on the server, or say that it can't be. Returns its id. */
export async function stored() {
  if (!open.id) open.create = true;
  if (unsent(open)) await save();
  if (!open?.id || unsent(open)) throw new Error('No connection. Try again in a moment');
  return open.id;
}
/** The cube it's played with, and whether results go to its Events: { cube, feeds }. */
export async function setCube(body) {
  take(open, await request(`/${await stored()}/cube`, 'PUT', body));
}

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
