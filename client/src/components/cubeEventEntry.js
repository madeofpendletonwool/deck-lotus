/**
 * Quick deck entry for a cube event seat: the player's deck photo on one side, the cube's cards
 * on the other. Type a few letters and press Enter, or click card images; step the key card and
 * basic lands up and down; Save & next moves on to the next player.
 *
 * Built for speed after a draft: the grid only shows cards the deck's colors can cast, and
 * hides cards another player at the event already has (in a singleton cube they can't be here).
 *
 * cubeEvents owns the container and routes its events here while entry is open.
 */
import api from '../services/api.js';
import { showToast, formatMana, confirmDialog } from '../utils/ui.js';
import { COLORS, COLOR_NAMES, colorsOf, isLand, manaValue, colorCategoryOf, cubeCards } from '../utils/cube.js';
import { suggestFlags } from '../utils/cubeEvents.js';
import { parseEntryQuery, searchCards, takenByOthers, mapToList } from '../utils/deckEntry.js';
import { fillPhotos, uploadPhotos } from './eventPhotos.js';

const BASICS = [['W', 'Plains'], ['U', 'Island'], ['B', 'Swamp'], ['R', 'Mountain'], ['G', 'Forest']];
const CATEGORY_ORDER = { W: 0, U: 1, B: 2, R: 3, G: 4, M: 5, H: 6, C: 7, L: 8 };

let ctx = null; // { deckId, getEvent(), getDeck(), keyCard, reload(), rerender(), close() }
let st = null; // entry state for the open seat

function escapeHtml(text) {
  return String(text ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
const smallImage = (url) => (url ? url.replace('/normal/', '/small/') : '');
const sum = (map) => [...map.values()].reduce((s, q) => s + q, 0);

export const isEntryOpen = () => !!st;

let indexCache = { cards: null, map: null };
/** The cube's distinct cards, with how many copies of each it has. */
function cubeIndex() {
  const cards = ctx.getDeck()?.cards || [];
  if (indexCache.cards === cards) return indexCache.map;
  const list = cubeCards(cards);
  const byName = new Map();
  for (const c of list) {
    const prev = byName.get(c.name);
    if (prev) prev.qty += c.quantity ?? 1;
    else byName.set(c.name, { card: c, qty: c.quantity ?? 1 });
  }
  indexCache = { cards, map: byName };
  return byName;
}

export function openEntry(context, seatId) {
  ctx = context;
  loadSeat(seatId);
}

function loadSeat(seatId) {
  const event = ctx.getEvent();
  const seat = event.seats.find((s) => s.id === seatId);
  if (!seat) return;
  const main = new Map(seat.main);
  const side = new Map(seat.side);
  const nonland = (seat.main || []).filter(([n]) => {
    const c = ctx.getCard(n);
    return c && !isLand(c);
  });
  // Start the grid on the deck's colors once it has a few cards in it
  const counts = Object.fromEntries(COLORS.map((c) => [c, 0]));
  for (const [n, q] of nonland) for (const c of colorsOf(ctx.getCard(n) || {})) counts[c] += q;
  const colors = new Set(nonland.length >= 3 ? COLORS.filter((c) => counts[c] >= 2) : []);
  const photos = event.photos.filter((p) => p.seat_id === seat.id);
  st = {
    seatId: seat.id,
    main, side,
    board: 'main',
    query: '',
    highlight: 0,
    colors,
    lands: false,
    hideTaken: st ? st.hideTaken : true,
    flags: { built: seat.built || !seat.main.length, lands_known: seat.lands_known, key_known: seat.key_known },
    flagsTouched: !!seat.main.length,
    dirty: false,
    photoId: photos[0]?.id ?? null,
    zoom: 1,
    rotate: 0,
  };
}

async function guardDirty() {
  if (!st?.dirty) return true;
  return confirmDialog({ title: 'Leave without saving?', message: 'This deck has changes that haven\'t been saved.', confirmText: 'Discard changes', danger: true });
}

/** Forget the open entry without redrawing (another deck was opened). */
export function dropEntry() {
  st = null;
}

export async function closeEntry(force = false) {
  if (!force && !(await guardDirty())) return;
  st = null;
  ctx.close();
}

// ---- Rendering --------------------------------------------------------------------------------

function cardPassesFilter(card) {
  if (isLand(card)) return st.lands;
  if (!st.colors.size) return true;
  return colorsOf(card).every((c) => st.colors.has(c));
}

function sortCards(list) {
  return list.sort((a, b) => (CATEGORY_ORDER[colorCategoryOf(a)] ?? 9) - (CATEGORY_ORDER[colorCategoryOf(b)] ?? 9)
    || manaValue(a) - manaValue(b) || a.name.localeCompare(b.name));
}

function flagsNow() {
  if (st.flagsTouched) return st.flags;
  return suggestFlags(mapToList(st.main), mapToList(st.side), Object.fromEntries([...st.main.keys(), ...st.side.keys()].map((n) => [n, ctx.getCard(n) || {}])), ctx.keyCard);
}

export function renderEntry() {
  const event = ctx.getEvent();
  const seat = event.seats.find((s) => s.id === st.seatId);
  if (!seat) {
    st = null;
    return '';
  }
  const index = cubeIndex();
  const cubeQty = new Map([...index].map(([n, v]) => [n, v.qty]));
  const taken = takenByOthers(event, seat.id, cubeQty);
  const entered = event.seats.filter((s) => s.main.length).length;
  const pos = event.seats.findIndex((s) => s.id === seat.id);

  const seatOptions = event.seats.map((s) => `<option value="${s.id}"${s.id === seat.id ? ' selected' : ''}>${s.main.length ? '✓ ' : ''}${escapeHtml(s.player)}</option>`).join('');
  const head = `<div class="ev-head ev-entry-head">
    <button type="button" class="btn btn-ghost btn-sm" data-en="close"><i class="ph ph-arrow-left"></i> ${escapeHtml(event.name)}</button>
    <button type="button" class="btn btn-ghost btn-sm" data-en="prev" ${pos > 0 ? '' : 'disabled'} aria-label="Previous player"><i class="ph ph-caret-left"></i></button>
    <select data-en-seat aria-label="Player">${seatOptions}</select>
    <button type="button" class="btn btn-ghost btn-sm" data-en="next" ${pos < event.seats.length - 1 ? '' : 'disabled'} aria-label="Next player"><i class="ph ph-caret-right"></i></button>
    <span class="muted">${entered} of ${event.seats.length} decks entered</span>
    <span class="spacer"></span>
    <span class="muted ev-kbd-hint"><kbd>Enter</kbd> add · <kbd>Shift</kbd>+<kbd>Enter</kbd> sideboard · <kbd>${navigator.platform?.includes('Mac') ? '⌘' : 'Ctrl'}</kbd>+<kbd>Enter</kbd> save &amp; next</span>
  </div>`;

  return `${head}<div class="ev-entry">
    <div class="ev-entry-photo">${renderPhotoPanel(event, seat)}</div>
    <div class="ev-entry-build">
      ${renderSearch(index, taken)}
      <div class="ev-entry-counters" data-en-counters>${renderCounters()}</div>
      ${renderFilters()}
      <div class="ev-entry-grid" data-en-grid>${renderGrid(index, taken)}</div>
    </div>
    <div class="ev-entry-deck" data-en-deck>${renderDeckPanel()}</div>
  </div>`;
}

function renderPhotoPanel(event, seat) {
  const mine = event.photos.filter((p) => p.seat_id === seat.id);
  const loose = event.photos.filter((p) => p.seat_id == null);
  if (st.photoId != null && !mine.some((p) => p.id === st.photoId)) st.photoId = mine[0]?.id ?? null;
  const upload = `<label class="btn btn-ghost btn-sm ev-upload"><i class="ph ph-camera"></i> Add photo<input type="file" accept="image/*" multiple data-en-upload hidden></label>`;
  const looseHtml = loose.length ? `<div class="ev-loose"><span class="muted">Unassigned photos: click one to give it to ${escapeHtml(seat.player)}</span>
    <div class="ev-thumbs">${loose.map((p) => `<button type="button" class="ev-thumb" data-en-claim="${p.id}" title="Use this photo"><img data-ev-photo="${p.id}" alt=""></button>`).join('')}</div></div>` : '';
  if (!mine.length) {
    return `<div class="ev-photo-empty"><i class="ph ph-image"></i><p>No photo of ${escapeHtml(seat.player)}'s deck yet.</p>${upload}</div>${looseHtml}`;
  }
  const transform = `transform: rotate(${st.rotate}deg) scale(${st.zoom});`;
  return `<div class="ev-photo-tools">
      ${mine.length > 1 ? `<div class="ev-thumbs">${mine.map((p) => `<button type="button" class="ev-thumb${p.id === st.photoId ? ' active' : ''}" data-en-photo="${p.id}"><img data-ev-photo="${p.id}" alt=""></button>`).join('')}</div>` : ''}
      <span class="spacer"></span>
      <button type="button" class="btn btn-ghost btn-sm" data-en="rotate" title="Rotate"><i class="ph ph-arrow-clockwise"></i></button>
      <button type="button" class="btn btn-ghost btn-sm" data-en="zoom-out" title="Zoom out"><i class="ph ph-magnifying-glass-minus"></i></button>
      <button type="button" class="btn btn-ghost btn-sm" data-en="zoom-in" title="Zoom in"><i class="ph ph-magnifying-glass-plus"></i></button>
      ${upload}
      <button type="button" class="btn btn-ghost btn-sm" data-en="unassign-photo" title="Not this player's deck: move it back to unassigned"><i class="ph ph-arrow-u-up-left"></i></button>
    </div>
    <div class="ev-photo-frame${st.zoom > 1 ? ' zoomed' : ''}" data-en-frame><img data-ev-photo="${st.photoId}" alt="${escapeHtml(seat.player)}'s deck" style="${transform}" draggable="false"></div>
    <p class="an-note">Click the photo to zoom in where you clicked; move the mouse to look around. Scroll to zoom further.</p>
    ${looseHtml}`;
}

function renderSearch(index, taken) {
  const { query } = parseEntryQuery(st.query);
  const matches = query ? searchCards([...index.values()].map((v) => v.card), query, 8) : [];
  if (st.highlight >= matches.length) st.highlight = 0;
  return `<div class="ev-search">
    <div class="ev-board-toggle" role="group" aria-label="Add cards to">
      <button type="button" data-en-board="main" aria-pressed="${st.board === 'main'}">Main</button>
      <button type="button" data-en-board="side" aria-pressed="${st.board === 'side'}">Sideboard</button>
    </div>
    <input type="text" value="${escapeHtml(st.query)}" placeholder="Type a card name, e.g. 3 orni" data-en-query data-ev-focus="entry-query" autocomplete="off" spellcheck="false" aria-label="Find a card">
    ${matches.length ? `<ul class="ev-suggest" role="listbox">${matches.map((c, i) => `<li role="option" aria-selected="${i === st.highlight}"><button type="button" data-en-add="${escapeHtml(c.name)}"><span>${escapeHtml(c.name)}</span>${taken.has(c.name) ? `<span class="ev-taken-tag">${escapeHtml(taken.get(c.name).join(', '))}</span>` : ''}<span class="ins-chip-cost">${formatMana(String(c.mana_cost || '').split(' // ')[0])}</span></button></li>`).join('')}</ul>` : ''}
  </div>`;
}

function stepper(name, label, value) {
  return `<span class="ev-step"><span class="ev-step-label">${label}</span>
    <button type="button" data-en-step="${escapeHtml(name)}" data-d="-1" aria-label="One fewer ${escapeHtml(name)}">−</button>
    <input type="number" min="0" max="60" value="${value}" data-en-count="${escapeHtml(name)}" aria-label="${escapeHtml(name)}">
    <button type="button" data-en-step="${escapeHtml(name)}" data-d="1" aria-label="One more ${escapeHtml(name)}">+</button></span>`;
}

function renderCounters() {
  const parts = [];
  if (ctx.keyCard) parts.push(stepper(ctx.keyCard, escapeHtml(ctx.keyCard), st.main.get(ctx.keyCard) || 0));
  for (const [c, name] of BASICS) parts.push(stepper(name, formatMana(`{${c}}`), st.main.get(name) || 0));
  return parts.join('');
}

function renderFilters() {
  return `<div class="ev-filters">
    <span class="ins-arch-colors" role="group" aria-label="Deck colors">${COLORS.map((c) => `<button type="button" class="ins-color-toggle" data-en-color="${c}" aria-pressed="${st.colors.has(c)}" title="${COLOR_NAMES[c]}">${formatMana(`{${c}}`)}</button>`).join('')}</span>
    <button type="button" class="btn btn-ghost btn-sm${st.lands ? ' active' : ''}" data-en="lands" aria-pressed="${st.lands}"><i class="ph ph-mountains"></i> Lands</button>
    <label><input type="checkbox" data-en-hide-taken ${st.hideTaken ? 'checked' : ''}> Hide cards other players have</label>
    <span class="muted">${st.colors.size ? `Cards castable with ${[...st.colors].map((c) => COLOR_NAMES[c]).join(' and ')}` : 'Pick the deck\'s colors to narrow the cards'}</span>
  </div>`;
}

function tileState(name) {
  const m = st.main.get(name) || 0;
  const s = st.side.get(name) || 0;
  return { m, s };
}

function renderGrid(index, taken) {
  const list = sortCards([...index.values()].map((v) => v.card).filter((c) => {
    if (c.name === ctx.keyCard) return false;
    const { m, s } = tileState(c.name);
    if (m || s) return true; // what's in the deck always shows
    if (st.hideTaken && taken.has(c.name)) return false;
    return cardPassesFilter(c);
  }));
  if (!list.length) return '<p class="an-note">No cards match. Clear the colors or show lands.</p>';
  return list.map((c) => {
    const { m, s } = tileState(c.name);
    const owner = taken.get(c.name);
    return `<button type="button" class="ev-tile${m ? ' in-main' : ''}${s ? ' in-side' : ''}${owner ? ' taken' : ''}" data-en-card="${escapeHtml(c.name)}" data-image="${escapeHtml(c.image_url || '')}" title="${escapeHtml(c.name)}${owner ? ` (${owner.join(', ')} has it)` : ''}">
      ${c.image_url ? `<img src="${escapeHtml(smallImage(c.image_url))}" alt="" loading="lazy">` : `<span class="ev-tile-name">${escapeHtml(c.name)}</span>`}
      <span class="ev-tile-badge">${m ? (m > 1 ? `${m}` : '✓') : s ? 'SB' : ''}</span>
      ${owner ? `<span class="ev-tile-owner">${escapeHtml(owner[0])}</span>` : ''}
    </button>`;
  }).join('');
}

function deckRows(map, board) {
  const rows = mapToList(map).map(([name, q]) => ({ name, q, card: ctx.getCard(name) || cubeIndex().get(name)?.card || {} }));
  rows.sort((a, b) => Number(isLand(a.card)) - Number(isLand(b.card)) || manaValue(a.card) - manaValue(b.card) || a.name.localeCompare(b.name));
  return rows.map((r) => `<li><span class="ev-deck-q">${r.q}</span><span class="ev-deck-name" data-image="${escapeHtml(r.card.image_url || '')}">${escapeHtml(r.name)}</span>
    <span class="ins-chip-cost">${formatMana(String(r.card.mana_cost || '').split(' // ')[0])}</span>
    <button type="button" data-en-move="${escapeHtml(r.name)}" data-board="${board}" title="${board === 'main' ? 'Move to sideboard' : 'Move to main deck'}"><i class="ph ph-arrows-left-right"></i></button>
    <button type="button" data-en-remove="${escapeHtml(r.name)}" data-board="${board}" title="Remove one"><i class="ph ph-minus"></i></button></li>`).join('');
}

function renderDeckPanel() {
  const total = sum(st.main);
  let lands = 0;
  for (const [n, q] of st.main) if (isLand(ctx.getCard(n) || cubeIndex().get(n)?.card || {}) || BASICS.some(([, b]) => b === n)) lands += q;
  const key = ctx.keyCard ? st.main.get(ctx.keyCard) || 0 : 0;
  const spells = total - lands - key;
  const flags = flagsNow();
  return `<div class="ev-deck-head"><strong>Main deck</strong> <span class="ev-deck-total${total >= 40 ? ' ok' : ''}">${total}</span></div>
    <div class="muted ev-deck-sub">${spells} spells${ctx.keyCard ? ` · ${key} ${escapeHtml(ctx.keyCard)}` : ''} · ${lands} lands</div>
    <ul class="ev-deck-list">${deckRows(st.main, 'main') || '<li class="muted">Nothing yet</li>'}</ul>
    ${st.side.size ? `<div class="ev-deck-head"><strong>Sideboard</strong> <span>${sum(st.side)}</span></div><ul class="ev-deck-list">${deckRows(st.side, 'side')}</ul>` : ''}
    <div class="ev-entry-flags">
      <label><input type="checkbox" data-en-flag="built" ${flags.built ? 'checked' : ''}> A built deck, not just a pool</label>
      <label><input type="checkbox" data-en-flag="lands_known" ${flags.lands_known ? 'checked' : ''}> Lands are all counted</label>
      ${ctx.keyCard ? `<label><input type="checkbox" data-en-flag="key_known" ${flags.key_known ? 'checked' : ''}> ${escapeHtml(ctx.keyCard)} count is right</label>` : ''}
    </div>
    <div class="ev-entry-save">
      <button type="button" class="btn btn-ghost btn-sm" data-en="save">Save</button>
      <button type="button" class="btn btn-primary btn-sm" data-en="save-next"><i class="ph ph-check"></i> Save &amp; next</button>
    </div>
    ${st.dirty ? '<p class="an-note ins-stale">Unsaved changes</p>' : ''}`;
}

/** After the HTML is in place: photos, and the photo frame's zoom handlers. */
export function afterRenderEntry(root) {
  fillPhotos(root, ctx.deckId, ctx.getEvent().id);
  const frame = root.querySelector('[data-en-frame]');
  if (!frame) return;
  const img = frame.querySelector('img');
  const setOrigin = (e) => {
    const r = frame.getBoundingClientRect();
    img.style.transformOrigin = `${((e.clientX - r.left) / r.width) * 100}% ${((e.clientY - r.top) / r.height) * 100}%`;
  };
  frame.addEventListener('click', (e) => {
    setOrigin(e);
    st.zoom = st.zoom > 1 ? 1 : 2.5;
    img.style.transform = `rotate(${st.rotate}deg) scale(${st.zoom})`;
    frame.classList.toggle('zoomed', st.zoom > 1);
  });
  frame.addEventListener('mousemove', (e) => {
    if (st.zoom > 1) setOrigin(e);
  });
  frame.addEventListener('wheel', (e) => {
    e.preventDefault();
    setOrigin(e);
    st.zoom = Math.max(1, Math.min(6, st.zoom * (e.deltaY < 0 ? 1.15 : 1 / 1.15)));
    img.style.transform = `rotate(${st.rotate}deg) scale(${st.zoom})`;
    frame.classList.toggle('zoomed', st.zoom > 1);
  }, { passive: false });
}

/** Redraw only what a card change touches, so the grid and photo don't flicker or lose place. */
function paint() {
  const root = document.getElementById('cube-view');
  const deckEl = root.querySelector('[data-en-deck]');
  if (deckEl) deckEl.innerHTML = renderDeckPanel();
  const counters = root.querySelector('[data-en-counters]');
  if (counters && !counters.contains(document.activeElement)) counters.innerHTML = renderCounters();
  for (const tile of root.querySelectorAll('[data-en-card]')) {
    const { m, s } = tileState(tile.dataset.enCard);
    tile.classList.toggle('in-main', !!m);
    tile.classList.toggle('in-side', !!s);
    tile.querySelector('.ev-tile-badge').textContent = m ? (m > 1 ? `${m}` : '✓') : s ? 'SB' : '';
  }
}

function redrawSearch() {
  const root = document.getElementById('cube-view');
  const box = root.querySelector('.ev-search');
  if (!box) return;
  const index = cubeIndex();
  const taken = takenByOthers(ctx.getEvent(), st.seatId, new Map([...index].map(([n, v]) => [n, v.qty])));
  const input = box.querySelector('[data-en-query]');
  const caret = input?.selectionStart;
  const tmp = document.createElement('div');
  tmp.innerHTML = renderSearch(index, taken);
  // Keep the input element itself so typing isn't interrupted; swap the rest
  const fresh = tmp.firstElementChild;
  box.querySelector('.ev-suggest')?.remove();
  const list = fresh.querySelector('.ev-suggest');
  if (list) box.appendChild(list);
  for (const b of box.querySelectorAll('[data-en-board]')) b.setAttribute('aria-pressed', String(b.dataset.enBoard === st.board));
  if (input && caret != null) input.setSelectionRange(caret, caret);
}

// ---- Changes ----------------------------------------------------------------------------------

function change(board, name, delta) {
  const map = board === 'side' ? st.side : st.main;
  const next = Math.max(0, Math.min(99, (map.get(name) || 0) + delta));
  if (next) map.set(name, next);
  else map.delete(name);
  st.dirty = true;
}

/** Toggle a card from the grid: in the deck → out; out → into the board being filled. */
function toggleCard(name) {
  if (st.main.has(name) || st.side.has(name)) {
    st.main.delete(name);
    st.side.delete(name);
  } else {
    change(st.board, name, 1);
  }
  st.dirty = true;
  paint();
}

function addFromQuery(toSide = false) {
  const { quantity, query } = parseEntryQuery(st.query);
  const matches = query ? searchCards([...cubeIndex().values()].map((v) => v.card), query, 8) : [];
  const card = matches[st.highlight] || matches[0];
  if (!card) {
    if (query) showToast(`No card in the cube matches “${query}”`, 'warning');
    return;
  }
  change(toSide ? 'side' : st.board, card.name, quantity);
  st.query = '';
  st.highlight = 0;
  const input = document.querySelector('[data-en-query]');
  if (input) input.value = '';
  redrawSearch();
  paint();
}

async function save(next) {
  const event = ctx.getEvent();
  const flags = flagsNow();
  const body = { main: mapToList(st.main), side: mapToList(st.side), ...flags, built: st.main.size ? flags.built : false };
  try {
    const out = await api.updateEventSeat(ctx.deckId, event.id, st.seatId, body);
    if (out?.missing?.length) showToast(`Not recognised: ${out.missing.join(', ')}`, 'warning', 6000);
    st.dirty = false;
    await ctx.reload();
    const fresh = ctx.getEvent();
    if (next) {
      const pos = fresh.seats.findIndex((s) => s.id === st.seatId);
      const after = [...fresh.seats.slice(pos + 1), ...fresh.seats.slice(0, pos)];
      const target = after.find((s) => !s.main.length);
      if (!target) {
        showToast('Every deck is entered', 'success');
        st = null;
        ctx.close();
        return;
      }
      loadSeat(target.id);
      showToast('Saved', 'success', 1500);
    } else {
      loadSeat(st.seatId);
      showToast('Saved', 'success', 1500);
    }
    ctx.rerender();
  } catch (error) {
    showToast(error.message, 'error', 5000);
  }
}

async function goToSeat(seatId) {
  if (!(await guardDirty())) {
    ctx.rerender();
    return;
  }
  loadSeat(seatId);
  ctx.rerender();
}

export async function entryClick(e) {
  const t = e.target;
  const add = t.closest('[data-en-add]');
  if (add) {
    change(st.board, add.dataset.enAdd, parseEntryQuery(st.query).quantity);
    st.query = '';
    const input = document.querySelector('[data-en-query]');
    if (input) {
      input.value = '';
      input.focus();
    }
    redrawSearch();
    paint();
    return;
  }
  const tile = t.closest('[data-en-card]');
  if (tile) {
    toggleCard(tile.dataset.enCard);
    return;
  }
  const step = t.closest('[data-en-step]');
  if (step) {
    change('main', step.dataset.enStep, Number(step.dataset.d));
    paint();
    const counters = document.querySelector('[data-en-counters]');
    if (counters) counters.innerHTML = renderCounters();
    return;
  }
  const rm = t.closest('[data-en-remove]');
  if (rm) {
    change(rm.dataset.board, rm.dataset.enRemove, -1);
    paint();
    return;
  }
  const mv = t.closest('[data-en-move]');
  if (mv) {
    const from = mv.dataset.board;
    const name = mv.dataset.enMove;
    const q = (from === 'main' ? st.main : st.side).get(name) || 0;
    change(from, name, -q);
    change(from === 'main' ? 'side' : 'main', name, q);
    paint();
    return;
  }
  const board = t.closest('[data-en-board]');
  if (board) {
    st.board = board.dataset.enBoard;
    redrawSearch();
    document.querySelector('[data-en-query]')?.focus();
    return;
  }
  const color = t.closest('[data-en-color]');
  if (color) {
    const c = color.dataset.enColor;
    if (st.colors.has(c)) st.colors.delete(c);
    else st.colors.add(c);
    ctx.rerender();
    return;
  }
  const photo = t.closest('[data-en-photo]');
  if (photo) {
    st.photoId = Number(photo.dataset.enPhoto);
    st.zoom = 1;
    ctx.rerender();
    return;
  }
  const claim = t.closest('[data-en-claim]');
  if (claim) {
    try {
      await api.assignEventPhoto(ctx.deckId, ctx.getEvent().id, Number(claim.dataset.enClaim), st.seatId);
      st.photoId = Number(claim.dataset.enClaim);
      await ctx.reload();
      ctx.rerender();
    } catch (error) {
      showToast(error.message, 'error');
    }
    return;
  }
  const action = t.closest('[data-en]')?.dataset.en;
  if (!action) return;
  const event = ctx.getEvent();
  const pos = event.seats.findIndex((s) => s.id === st.seatId);
  switch (action) {
    case 'close':
      await closeEntry();
      return;
    case 'prev':
      if (pos > 0) await goToSeat(event.seats[pos - 1].id);
      return;
    case 'next':
      if (pos < event.seats.length - 1) await goToSeat(event.seats[pos + 1].id);
      return;
    case 'lands':
      st.lands = !st.lands;
      ctx.rerender();
      return;
    case 'rotate':
      st.rotate = (st.rotate + 90) % 360;
      ctx.rerender();
      return;
    case 'zoom-in':
    case 'zoom-out':
      st.zoom = Math.max(1, Math.min(6, st.zoom * (action === 'zoom-in' ? 1.5 : 1 / 1.5)));
      ctx.rerender();
      return;
    case 'unassign-photo':
      if (st.photoId == null) return;
      try {
        await api.assignEventPhoto(ctx.deckId, event.id, st.photoId, null);
        st.photoId = null;
        await ctx.reload();
        ctx.rerender();
      } catch (error) {
        showToast(error.message, 'error');
      }
      return;
    case 'save':
      await save(false);
      return;
    case 'save-next':
      await save(true);
      return;
    default:
  }
}

export function entryInput(e) {
  const t = e.target;
  if (t.matches('[data-en-query]')) {
    st.query = t.value;
    st.highlight = 0;
    redrawSearch();
    return;
  }
  if (t.matches('[data-en-count]')) {
    const n = Math.max(0, Math.min(60, parseInt(t.value, 10) || 0));
    const name = t.dataset.enCount;
    if (n) st.main.set(name, n);
    else st.main.delete(name);
    st.dirty = true;
    paint();
  }
}

export async function entryChange(e) {
  const t = e.target;
  if (t.matches('[data-en-seat]')) {
    await goToSeat(Number(t.value));
    return;
  }
  if (t.matches('[data-en-flag]')) {
    st.flags = { ...flagsNow(), [t.dataset.enFlag]: t.checked };
    st.flagsTouched = true;
    st.dirty = true;
    paint();
    return;
  }
  if (t.matches('[data-en-hide-taken]')) {
    st.hideTaken = t.checked;
    ctx.rerender();
    return;
  }
  if (t.matches('[data-en-upload]')) {
    const files = [...(t.files || [])];
    if (!files.length) return;
    const made = await uploadPhotos(ctx.deckId, ctx.getEvent().id, files, st.seatId);
    if (made.length) st.photoId = made[0].id;
    await ctx.reload();
    ctx.rerender();
  }
}

export function entryKeydown(e) {
  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
    e.preventDefault();
    save(true);
    return;
  }
  if (!e.target.matches('[data-en-query]')) return;
  const count = document.querySelectorAll('.ev-suggest li').length;
  if (e.key === 'Enter') {
    e.preventDefault();
    addFromQuery(e.shiftKey);
  } else if (e.key === 'ArrowDown' && count) {
    e.preventDefault();
    st.highlight = (st.highlight + 1) % count;
    redrawSearch();
  } else if (e.key === 'ArrowUp' && count) {
    e.preventDefault();
    st.highlight = (st.highlight - 1 + count) % count;
    redrawSearch();
  } else if (e.key === 'Escape') {
    st.query = '';
    e.target.value = '';
    redrawSearch();
  }
}
