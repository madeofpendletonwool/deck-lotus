/**
 * The open event: its players, its schedule and its drafts. The drafts' own changes go through
 * tournamentStore.js and work offline; a copy of the event stays in this browser so they can be opened without
 * a connection. Changing the event itself (its list, its drafts) needs one.
 */
import * as store from './tournamentStore.js';
import { cleanTournament } from '../../../shared/tournament.js';

let event = null;
let asking = false;

export const current = () => event;
/** Did the last look at the server fail? */
let offline = false;
export const isOffline = () => offline;

const keyOf = (id) => `event:${store.account()}:${id}`;
function keep() {
  const key = keyOf(event.id);
  try {
    // One is enough: the event somebody is at
    for (const old of Object.keys(localStorage)) if (old.startsWith('event:') && old !== key) localStorage.removeItem(old);
    localStorage.setItem(key, JSON.stringify(event));
  } catch {
    // Storage full or off
  }
}
function kept(id = null) {
  try {
    const key = id ? keyOf(id) : Object.keys(localStorage).find((k) => k.startsWith(`event:${store.account()}:`));
    return JSON.parse(localStorage.getItem(key));
  } catch {
    return null;
  }
}
/** The event this browser has a copy of, for when there is no connection. */
export const lastId = () => event?.id ?? kept()?.id ?? null;

function take(next) {
  event = { ...next, drafts: next.drafts.map((d) => ({ ...d, data: cleanTournament(d.data) })) };
  offline = false;
  keep();
  return event;
}
const gone = (id) => {
  localStorage.removeItem(keyOf(id));
  event = null;
};

export async function load(id) {
  try {
    return take(await store.ask(`/events/${id}`));
  } catch (error) {
    if (error.status === 404) gone(id);
    const copy = error.status ? null : event?.id === id ? event : kept(id);
    if (!copy) throw error;
    event = copy;
    offline = true;
    return event;
  }
}

/** Look for changes: 'changed', 'gone', or null. */
export async function pull() {
  if (!event || asking) return null;
  asking = true;
  const { id, v } = event;
  const was = offline;
  try {
    const next = await store.ask(`/events/${id}?v=${encodeURIComponent(v)}`);
    if (event?.id !== id || event.v !== v) return null;
    offline = false;
    if (next.same) return was ? 'changed' : null;
    take(next);
    return 'changed';
  } catch (error) {
    if (event?.id !== id) return null;
    if (error.status === 404) { gone(id); return 'gone'; }
    offline = !error.status;
    return offline === was ? null : 'changed';
  } finally {
    asking = false;
  }
}

/** The drafts as this page knows them, with what was entered here and isn't sent yet (`unsent`, `problems`). */
export function drafts() {
  return event.drafts.map((d) => {
    const mine = store.copyOf(d.id);
    if (!mine) return d;
    const unsent = store.isUnsent(mine);
    return { ...d, ...((unsent || mine.rev >= d.rev) && { data: mine.data }), unsent, problems: mine.problems };
  });
}
export const person = (id) => event.players.find((p) => p.id === id);

export const list = () => store.ask('/events');
export async function create(body) {
  return take(await store.ask('/events', 'POST', body));
}
/** Change something: what the server answers with is how the event is now. */
export async function change(path, method, body = undefined) {
  const next = await store.ask(`/events/${event.id}${path}`, method, body);
  if (next.players && event) take(next);
  return next;
}
export async function remove(id, keepDrafts) {
  const ids = event?.id === id && !keepDrafts ? event.drafts.map((d) => d.id) : [];
  await store.ask(`/events/${id}${keepDrafts ? '?drafts=keep' : ''}`, 'DELETE');
  ids.forEach(store.forget);
  gone(id);
}
export const leave = async () => {
  const { id, drafts: its } = event;
  await store.ask(`/events/${id}/people/me`, 'DELETE');
  its.forEach((d) => store.forget(d.id));
  gone(id);
};

export async function share(method = 'GET', body = undefined, path = '') {
  const state = await store.ask(`/events/${event.id}/share${path}`, method, body);
  Object.assign(event, { shared: !!state.token, reporting: state.reporting });
  return state;
}
export const people = (method = 'GET', body = undefined, path = '') => store.ask(`/events/${event.id}/people${path}`, method, body);
export const activity = (before = null) => store.ask(`/events/${event.id}/activity${before ? `?before=${before}` : ''}`);
