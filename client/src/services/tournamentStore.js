/**
 * The open tournament and getting it saved. Every change shows at once and is saved in the
 * background. Until the server has it, a copy stays in this browser, so a venue's bad wifi, a
 * closed tab or a flat battery doesn't lose results.
 */
import api from './api.js';
import { cleanTournament, newTournament } from '../../../shared/tournament.js';

const RETRY_MS = 5000;
const randomId = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('');

let writer = randomId(); // tells the server which page a save came from
let open = null; // { id, rev, ref, data, dirty }
let saving = false;
let timer = null;
let onChange = () => {};

/** Unsaved work is kept per account, so signing in as someone else doesn't pick it up. */
function localKey() {
  try {
    return `tournament:${JSON.parse(atob(api.token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).userId}`;
  } catch {
    return 'tournament:0';
  }
}
function keepLocal() {
  try {
    if (open?.dirty) localStorage.setItem(localKey(), JSON.stringify({ ...open, writer }));
    else localStorage.removeItem(localKey());
  } catch {
    // Storage full or off: the save to the server still goes ahead
  }
}
function readLocal() {
  try {
    const kept = JSON.parse(localStorage.getItem(localKey()));
    return kept?.data ? { ...kept, data: cleanTournament(kept.data) } : null;
  } catch {
    return null;
  }
}

export const current = () => open;
export const list = () => api.request('/tournaments');
/** `fn(reason)` runs when the open tournament changes other than by change(): 'saved' | 'waiting' | 'conflict' | 'gone' | 'remote'. */
export function subscribe(fn) { onChange = fn; }

/** Pick up work this browser never got to save, or null. */
export function resumeUnsaved() {
  if (open?.dirty) return open;
  const kept = readLocal();
  if (!kept) return null;
  const { writer: was, ...rest } = kept;
  if (was) writer = was; // so a save whose answer got lost is recognised as ours
  open = { ...rest, dirty: true };
  save();
  return open;
}

export async function load(id) {
  await settle();
  const row = await api.request(`/tournaments/${id}`);
  open = { id: row.id, rev: row.rev, data: row.data, dirty: false };
  return open;
}

/** A blank tournament. Nothing is stored until it's changed. */
export async function start(options) {
  await settle();
  open = { id: null, rev: 0, ref: randomId(), data: newTournament(options), dirty: false };
  return open;
}

/** Leaving a tournament with unsaved changes: try once more, and refuse if they can't be saved. */
async function settle() {
  if (!open?.dirty) return;
  await save();
  if (open?.dirty) throw new Error("The open tournament isn't saved yet. Check your connection and try again.");
}

export function change(data) {
  open = { ...open, data, dirty: true };
  keepLocal();
  clearTimeout(timer);
  timer = setTimeout(save, 300);
}

export async function save() {
  clearTimeout(timer);
  if (!open?.dirty || saving) return;
  saving = true;
  const sent = open;
  const sentKey = localKey();
  try {
    const row = sent.id
      ? await api.request(`/tournaments/${sent.id}`, { method: 'PUT', body: JSON.stringify({ data: sent.data, rev: sent.rev, writer }) })
      : await api.request('/tournaments', { method: 'POST', body: JSON.stringify({ data: sent.data, ref: sent.ref, writer }) });
    // A resent create answers with what was first stored, so anything newer still has to go
    const complete = sent.id || JSON.stringify(row.data) === JSON.stringify(cleanTournament(sent.data));
    open = { ...open, id: row.id, rev: row.rev, dirty: open.data !== sent.data || !complete };
    keepLocal();
    onChange('saved');
    if (open.dirty) timer = setTimeout(save, 50);
  } catch (error) {
    if (error.status === 409) {
      const row = await api.request(`/tournaments/${sent.id}`).catch(() => null);
      if (row) {
        open = { id: row.id, rev: row.rev, data: row.data, dirty: false };
        keepLocal();
        onChange('conflict');
      } else timer = setTimeout(save, RETRY_MS);
    } else if (error.status === 404) {
      open = null;
      keepLocal();
      onChange('gone');
    } else if (localKey() === sentKey) {
      timer = setTimeout(save, RETRY_MS);
      onChange('waiting');
    }
  } finally {
    saving = false;
  }
}

/** Pick up changes from another device, if there are none here. */
export async function pull() {
  if (!open?.id || open.dirty || saving) return;
  const before = open;
  const row = await api.request(`/tournaments/${before.id}`).catch((error) => (error.status === 404 ? 'gone' : null));
  if (open !== before || !row) return;
  if (row === 'gone') {
    open = null;
    onChange('gone');
  } else if (row.rev !== before.rev) {
    open = { ...before, rev: row.rev, data: row.data };
    onChange('remote');
  }
}

export async function remove(id) {
  await api.request(`/tournaments/${id}`, { method: 'DELETE' });
  if (open?.id === id) {
    clearTimeout(timer);
    open = null;
    keepLocal();
  }
}
