/**
 * Client-side want-list store: one cached copy of the want list shared by the card-detail
 * toggle, the search quick-add, and the Shopping screen's Want/Ordered tabs, so they never
 * disagree about whether a card is wanted. Every mutation refreshes the cache and fires a
 * `want-changed` event that the Shopping screen listens for.
 *
 * Wants are keyed by card for the toggle (a card is "wanted" if any printing of it is on the
 * list); the full rows — including status and display printing — are available for the tabs.
 */
import api from './api.js';

let wants = null;    // full list, or null before first load
let pending = null;  // in-flight refresh promise

export function getWants() { return wants || []; }
export function wantsByStatus(status) { return (wants || []).filter((w) => w.status === status); }
export function isWanted(cardId) { return (wants || []).some((w) => w.card_id === cardId && w.status === 'wanted'); }
export function isOrdered(cardId) { return (wants || []).some((w) => w.card_id === cardId && w.status === 'ordered'); }
/** 'wanted', 'ordered' or null. Wanting more of a card that's on the way shows as wanted. */
export function cardState(cardId) { return isWanted(cardId) ? 'wanted' : isOrdered(cardId) ? 'ordered' : null; }
export function isLoaded() { return wants !== null; }

export function refresh() {
  if (pending) return pending;
  pending = api.getWants()
    .then((list) => { wants = list || []; pending = null; return wants; })
    .catch((err) => { pending = null; throw err; });
  return pending;
}

// Load once; safe to call from many places. Resolves to the cached list.
export function ensureLoaded() { return wants !== null ? Promise.resolve(wants) : refresh(); }

function emit(cardId) {
  window.dispatchEvent(new CustomEvent('want-changed', { detail: { cardId } }));
}

export async function add(cardId, opts = {}) {
  const row = await api.addWant(cardId, opts);
  if (wants) {
    const pid = row.printing_id || 0;
    wants = [row, ...wants.filter((w) => !(w.card_id === cardId && (w.printing_id || 0) === pid))];
  }
  emit(cardId);
  return row;
}

// Remove the WANTED rows for a card (the toggle is card-level but must not touch an ordered row).
export async function removeByCard(cardId) {
  const rows = (wants || []).filter((w) => w.card_id === cardId && w.status === 'wanted');
  try {
    await Promise.all(rows.map((r) => api.removeWant(r.id)));
  } finally {
    await refresh();
    emit(cardId);
  }
  return rows.length;
}

/**
 * The heart: want it, or stop wanting it. Returns the card's state afterwards. A card that's only
 * on order is left alone, since the order is managed in Shopping → Ordered.
 */
export async function toggle(cardId, opts = {}) {
  const now = cardState(cardId);
  if (now === 'ordered') return now;
  if (now === 'wanted') await removeByCard(cardId);
  else await add(cardId, opts);
  return cardState(cardId);
}

// Sealed-product wants (keyed by uuid).
export function isWantedSealed(uuid) { return (wants || []).some((w) => w.sealed_uuid === uuid && w.status === 'wanted'); }
export function isOrderedSealed(uuid) { return (wants || []).some((w) => w.sealed_uuid === uuid && w.status === 'ordered'); }
export async function toggleSealed(uuid, opts = {}) {
  const existing = (wants || []).filter((w) => w.sealed_uuid === uuid && w.status === 'wanted');
  if (existing.length) {
    await Promise.all(existing.map((r) => api.removeWant(r.id)));
    await refresh();
    emit(null);
    return false;
  }
  await api.addWant(null, { sealed_uuid: uuid, ...opts });
  await refresh();
  emit(null);
  return true;
}
// Add a sealed product straight to the incoming (ordered) pile, or remove it if already ordered.
export async function toggleSealedOrdered(uuid, opts = {}) {
  const existing = (wants || []).filter((w) => w.sealed_uuid === uuid && w.status === 'ordered');
  if (existing.length) {
    await Promise.all(existing.map((r) => api.removeWant(r.id)));
    await refresh();
    emit(null);
    return false;
  }
  await api.addWant(null, { sealed_uuid: uuid, status: 'ordered', ...opts });
  await refresh();
  emit(null);
  return true;
}
// Always add/set a sealed product as ordered (no toggle) — used by the add-lot dialog's
// "Add to ordered" button, where re-adding just updates the quantity rather than removing it.
export async function addSealedOrdered(uuid, opts = {}) {
  await api.addWant(null, { sealed_uuid: uuid, status: 'ordered', ...opts });
  await refresh();
  emit(null);
}

// After an ordered/received transition, refetch so status changes and removals are reflected.
export async function transition(id, status, opts = {}) {
  const result = await api.transitionWant(id, status, opts);
  await refresh();
  emit(result && result.card_id);
  return result;
}

// Edit a want's quantity / target price / source / notes in place.
export async function patch(id, updates) {
  const row = await api.updateWant(id, updates);
  await refresh();
  emit(row && row.card_id);
  return row;
}

export async function remove(id) {
  const row = (wants || []).find((w) => w.id === id);
  await api.removeWant(id);
  if (wants) wants = wants.filter((w) => w.id !== id);
  emit(row ? row.card_id : null);
}

// Forget the cache (e.g. on logout) so the next view refetches.
export function clear() { wants = null; pending = null; }
