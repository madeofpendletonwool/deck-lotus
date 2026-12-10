/**
 * Print page: build proxy sheets as a PDF in the browser.
 *
 * Cards come from a pasted list, a deck, the tokens the queue makes, the card back, or the
 * user's own images. Everything resolves through Scryfall (see services/scryfall.js) into one
 * queue of { card, qty, faces }, saved to localStorage so a reload keeps it. The PDF is put
 * together by utils/printPdf.js, with images prepared on a canvas by utils/printImages.js.
 */

import api from '../services/api.js';
import { showToast, confirmDialog, debounce } from '../utils/ui.js';
import {
  PAPER_SIZES, GAP_PRESETS, DEFAULT_PRINT_SETTINGS, normalizeSettings, computeLayout, paginate, mirrorAxis,
} from '../utils/printLayout.js';
import {
  CARD_BACK, mergeIntoQueue, expandSlots, queueStats, isDoubleSided, nextUid, scryfallIdFromImageUrl,
  normalizeScryfallCard, serializeQueue, deserializeQueue, sameJob,
} from '../utils/printList.js';
import { buildProxyPdf, buildAlignmentPdf } from '../utils/printPdf.js';
import { prepareImage, readFileAsDataUrl, savePdf } from '../utils/printImages.js';
import { fetchCollection, fetchPrints, fetchTokensFor, resolvePrintList, searchAll } from '../services/scryfall.js';

const QUEUE_KEY = 'printQueue';
const SETTINGS_KEY = 'printSettings';
const TITLE_KEY = 'printTitle';
const BACK_KEY = 'printCustomBack';
const MAX_SHEET_PREVIEWS = 40;

const state = {
  queue: [],
  settings: { ...DEFAULT_PRINT_SETTINGS },
  customBack: null,
  title: null,
  view: 'cards',
  deckScope: 'all',
  deckOpts: { sideboard: true, maybeboard: false, tokens: false },
  decks: null,
  busy: false,
  pdfUrl: null,
  flipped: new Set(), // queue tiles showing their second face
  pick: null, // a deck's cards listed for picking: { deck, rows, filter }
  customGap: false, // "Other" picked for the gap, so its box stays open even on a preset value
};

const $ = (id) => document.getElementById(id);
const escapeHtml = (text) => String(text ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/* ---------------------------------------------------------------- persistence */

function load() {
  try {
    state.settings = normalizeSettings(JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}'));
    state.queue = deserializeQueue(JSON.parse(localStorage.getItem(QUEUE_KEY) || '[]'));
    state.title = localStorage.getItem(TITLE_KEY) || null;
    const back = localStorage.getItem(BACK_KEY);
    if (back) state.customBack = customCard(back, 'Custom back');
  } catch {
    // Saved state is a convenience; start fresh if it can't be read
  }
}

function save() {
  try {
    localStorage.setItem(QUEUE_KEY, JSON.stringify(serializeQueue(state.queue)));
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(state.settings));
    if (state.title) localStorage.setItem(TITLE_KEY, state.title);
    else localStorage.removeItem(TITLE_KEY);
  } catch {
    // Quota or private mode: the queue still works for this visit
  }
}

function customCard(dataUrl, name) {
  return {
    ...CARD_BACK,
    id: `custom-${nextUid()}`,
    kind: 'custom',
    name,
    typeLine: 'Custom image',
    faces: [{ name, png: dataUrl, large: dataUrl, normal: dataUrl, small: dataUrl }],
  };
}

/* ---------------------------------------------------------------- queue changes */

function setQueue(queue) {
  state.queue = queue;
  save();
  renderAll();
}

function addEntries(entries, title) {
  if (!entries.length) return;
  if (title !== undefined) state.title = state.queue.length && state.title !== title ? null : title;
  setQueue(mergeIntoQueue(state.queue, entries));
}

function updateEntry(uid, change) {
  const queue = state.queue.map((e) => (e.uid === uid ? { ...e, ...change } : e));
  // Changing art or faces can make two entries the same job; fold them together
  const merged = [];
  for (const entry of queue) {
    const same = merged.find((m) => sameJob(m, entry));
    if (same) same.qty += entry.qty;
    else merged.push(entry);
  }
  setQueue(merged.filter((e) => e.qty > 0));
}

function setStatus(html, tone = '') {
  const el = $('print-add-status');
  el.className = `print-add-status ${tone}`;
  el.innerHTML = html;
}

async function busy(label, work) {
  if (state.busy) return;
  state.busy = true;
  document.querySelector('.print-add').classList.add('is-busy');
  setStatus(`<i class="ph ph-circle-notch spin"></i> ${escapeHtml(label)}`);
  try {
    await work((message) => setStatus(`<i class="ph ph-circle-notch spin"></i> ${escapeHtml(message)}`));
  } catch (error) {
    setStatus(`<i class="ph ph-warning"></i> ${escapeHtml(error.message || 'Something went wrong')}`, 'is-error');
    return;
  } finally {
    state.busy = false;
    document.querySelector('.print-add').classList.remove('is-busy');
  }
}

/* ---------------------------------------------------------------- sources */

async function addPasted() {
  const text = $('print-paste').value;
  if (!text.trim()) {
    $('print-paste').focus();
    return;
  }
  await busy('Looking up cards…', async (progress) => {
    const { entries, notFound, notes } = await resolvePrintList(text, { onProgress: progress });
    addEntries(entries, undefined);
    const added = entries.reduce((n, e) => n + e.qty, 0);
    const lines = [];
    if (added) lines.push(`<i class="ph ph-check-circle"></i> Added ${plural(added, 'card')}.`);
    if (notFound.length) {
      lines.push(`<span class="print-missing"><i class="ph ph-warning"></i> Couldn't find ${notFound.length === 1 ? 'this line' : `these ${notFound.length} lines`}: ${notFound.slice(0, 12).map((l) => `<code>${escapeHtml(l)}</code>`).join(' ')}${notFound.length > 12 ? ' …' : ''}</span>`);
    }
    for (const note of notes) lines.push(`<span>${escapeHtml(note)}</span>`);
    setStatus(lines.join(' '), notFound.length && !added ? 'is-error' : '');
    // Keep the lines that failed so they can be fixed and added again
    $('print-paste').value = notFound.join('\n');
  });
}

async function loadDecks() {
  if (state.decks) return state.decks;
  const { decks } = await api.getDecks();
  state.decks = (decks || []).slice().sort((a, b) => String(a.name).localeCompare(String(b.name)));
  return state.decks;
}

async function renderDeckSelect(selectedId) {
  const select = $('print-deck-select');
  try {
    const decks = await loadDecks();
    const keep = selectedId ?? select.value;
    select.innerHTML = decks.length
      ? decks.map((d) => `<option value="${d.id}">${escapeHtml(d.name)}${d.format ? ` · ${escapeHtml(d.format)}` : ''}</option>`).join('')
      : '<option value="">No decks yet</option>';
    if (keep && decks.some((d) => String(d.id) === String(keep))) select.value = String(keep);
  } catch {
    select.innerHTML = '<option value="">Could not load decks</option>';
  }
}

function deckCopies(card, scope) {
  const qty = Number(card.quantity) || 0;
  const owned = Math.min(qty, Number(card.owned_quantity) || 0);
  if (scope === 'proxies') return Math.min(qty - owned, Number(card.proxy_quantity) || 0);
  // Missing: neither owned nor proxied, the same as the shopping list. Proxies have their own scope.
  if (scope === 'missing') return Math.max(0, qty - owned - (Number(card.proxy_quantity) || 0));
  return qty;
}

/** The deck's rows on the chosen boards, with how many copies each gives for the scope. */
function deckRows(deck, scope = state.deckScope, opts = state.deckOpts) {
  const boards = new Set(['mainboard', ...(opts.sideboard ? ['sideboard'] : []), ...(opts.maybeboard ? ['maybeboard'] : [])]);
  return (deck.cards || [])
    .filter((c) => boards.has(c.board_type || 'mainboard'))
    .map((c) => ({ row: c, qty: deckCopies(c, scope) }))
    .filter((r) => r.qty > 0);
}

function noRowsMessage(deck, scope) {
  const what = scope === 'proxies' ? 'proxied copies' : scope === 'missing' ? 'copies you\'re missing (not owned or proxied)' : 'cards';
  return `<i class="ph ph-info"></i> ${escapeHtml(deck.name)} has no ${what} on those boards.`;
}

/**
 * Queue some of a deck's rows. Printings are kept: each row's Scryfall id comes from its image URL.
 * @returns {Promise<number>} copies added
 */
async function addDeckRows(deck, rows, { tokens = false } = {}, progress = () => {}) {
  progress(`Looking up ${plural(rows.length, 'card')} on Scryfall…`);
  const identifiers = rows.map(({ row }) => {
    const id = scryfallIdFromImageUrl(row.image_url);
    if (id) return { id };
    if (row.set_code && row.collector_number) return { set: row.set_code.toLowerCase(), collector_number: row.collector_number };
    return { name: row.name };
  });
  const found = await fetchCollection(identifiers, { onProgress: (n, of) => progress(`Looked up ${n} of ${of}…`) });
  const entries = [];
  const missing = [];
  rows.forEach(({ row, qty }, i) => {
    if (found[i]) entries.push({ card: normalizeScryfallCard(found[i]), qty, source: deck.name });
    else missing.push(row.name);
  });
  if (tokens) {
    progress('Finding tokens…');
    const made = await fetchTokensFor(found.filter(Boolean));
    const queued = new Set(state.queue.map((e) => e.card.name));
    for (const token of made) if (!queued.has(token.name)) entries.push({ card: token, qty: 1, source: deck.name });
  }
  addEntries(entries, deck.name);
  const added = entries.reduce((n, e) => n + e.qty, 0);
  setStatus([
    `<i class="ph ph-check-circle"></i> Added ${plural(added, 'card')} from ${escapeHtml(deck.name)}.`,
    missing.length ? `<span class="print-missing">Scryfall had no match for ${missing.map(escapeHtml).join(', ')}.</span>` : '',
  ].join(' '));
  return added;
}

/** Add a whole deck (the copies the scope picks). */
async function addDeck(deckId, scope = state.deckScope, opts = state.deckOpts) {
  let added = 0;
  await busy('Loading the deck…', async (progress) => {
    const { deck } = await api.getDeck(deckId);
    const rows = deckRows(deck, scope, opts);
    if (!rows.length) {
      setStatus(noRowsMessage(deck, scope));
      return;
    }
    added = await addDeckRows(deck, rows, opts, progress);
  });
  return added;
}

/* ---------------------------------------------------------------- picking cards from a deck */

/** List the deck's cards with checkboxes, to queue just some of them. */
async function openDeckPicker() {
  const id = $('print-deck-select').value;
  if (!id) return;
  await busy('Loading the deck…', async () => {
    const { deck } = await api.getDeck(id);
    const rows = deckRows(deck);
    if (!rows.length) {
      state.pick = null;
      renderDeckPicker();
      setStatus(noRowsMessage(deck, state.deckScope));
      return;
    }
    state.pick = { deck, rows: rows.map((r, i) => ({ ...r, key: i, max: r.qty, checked: false })), filter: '' };
    renderDeckPicker();
    setStatus('');
    $('print-pick-filter')?.focus();
  });
}

function renderDeckPicker() {
  const el = $('print-deck-pick');
  const pick = state.pick;
  if (!pick) {
    el.innerHTML = '';
    el.classList.add('hidden');
    return;
  }
  el.classList.remove('hidden');
  const needle = pick.filter.trim().toLowerCase();
  const shown = pick.rows.filter((r) => !needle || r.row.name.toLowerCase().includes(needle) || (r.row.type_line || '').toLowerCase().includes(needle));
  const chosen = pick.rows.filter((r) => r.checked);
  const copies = chosen.reduce((n, r) => n + r.qty, 0);
  const allShownChecked = shown.length > 0 && shown.every((r) => r.checked);
  el.innerHTML = `
    <div class="print-pick-head">
      <strong>${escapeHtml(pick.deck.name)}</strong>
      <input type="search" id="print-pick-filter" class="print-pick-filter" placeholder="Filter by name or type" value="${escapeHtml(pick.filter)}" aria-label="Filter the deck's cards" />
      <button type="button" class="print-check" data-pick="all" aria-pressed="${allShownChecked}"><i class="ph ${allShownChecked ? 'ph-check-square' : 'ph-square'}"></i><span>${allShownChecked ? 'Select none' : 'Select all'}</span></button>
      <button type="button" class="icon-btn" data-pick="close" title="Close the list" aria-label="Close the list"><i class="ph ph-x"></i></button>
    </div>
    <div class="print-pick-list">
      ${shown.map((r) => `
        <div class="print-pick-row ${r.checked ? 'is-checked' : ''}" data-key="${r.key}">
          <button type="button" class="print-pick-toggle" data-pick="toggle" aria-pressed="${r.checked}">
            <i class="ph ${r.checked ? 'ph-check-square' : 'ph-square'}"></i>
            ${r.row.image_url ? `<img src="${escapeHtml(r.row.image_url.replace('/normal/', '/small/'))}" alt="" loading="lazy" />` : '<span class="print-pick-noimg"></span>'}
            <span class="print-pick-name">${escapeHtml(r.row.name)}</span>
            <span class="print-pick-meta">${escapeHtml((r.row.set_code || '').toUpperCase())}${r.row.board_type && r.row.board_type !== 'mainboard' ? ` · ${escapeHtml(r.row.board_type)}` : ''}</span>
          </button>
          <span class="print-qty print-pick-qty">
            <input type="number" min="1" max="999" value="${r.qty}" data-pick="qty" aria-label="Copies of ${escapeHtml(r.row.name)}" />
          </span>
        </div>`).join('') || '<p class="print-note">No cards match.</p>'}
    </div>
    <div class="print-pick-foot">
      <span class="print-note">${chosen.length ? `${plural(chosen.length, 'card')} picked, ${plural(copies, 'copy', 'copies')}` : 'Tick the cards to print.'}</span>
      <button type="button" class="btn btn-primary btn-sm" data-pick="add" ${chosen.length ? '' : 'disabled'}><i class="ph ph-plus"></i> Add ${copies ? plural(copies, 'card') : 'picked'}</button>
    </div>`;
}

async function addPicked() {
  const pick = state.pick;
  const rows = pick?.rows.filter((r) => r.checked && r.qty > 0);
  if (!rows?.length) return;
  await busy('Adding cards…', async (progress) => {
    await addDeckRows(pick.deck, rows, { tokens: state.deckOpts.tokens }, progress);
    for (const r of pick.rows) r.checked = false;
    renderDeckPicker();
  });
}

/* ---------------------------------------------------------------- searching for any card */

let searchController = null;
let searchResults = [];

/** Names that match best first: exact, then starting with the text, then the rest. */
function rankResults(cards, text) {
  const t = text.trim().toLowerCase();
  const score = (c) => {
    const name = String(c.name).toLowerCase();
    const faces = c.faces.map((f) => String(f.name).toLowerCase());
    if (name === t) return 0;
    if (name.startsWith(t)) return 1;
    if (faces.includes(t)) return 2;
    if (faces.some((n) => n.startsWith(t))) return 3;
    return 4;
  };
  return cards.map((c, i) => ({ c, i, s: score(c) })).sort((a, b) => a.s - b.s || a.i - b.i).map((x) => x.c);
}

async function runSearch(text) {
  searchController?.abort();
  const el = $('print-search-results');
  if (text.trim().length < 2) {
    searchResults = [];
    el.innerHTML = '';
    return;
  }
  const controller = new AbortController();
  searchController = controller;
  el.classList.add('is-loading');
  try {
    const { cards } = await searchAll(`${text} include:extras -is:digital`, { order: 'name', max: 60, signal: controller.signal });
    if (controller.signal.aborted) return;
    // Art series cards are souvenir art cards, not playable ones
    const printable = cards.map(normalizeScryfallCard).filter((c) => c.faces[0].png && c.layout !== 'art_series');
    searchResults = rankResults(printable, text).slice(0, 24);
    renderSearchResults();
  } catch (error) {
    if (error?.name !== 'AbortError') el.innerHTML = `<p class="print-note is-error">Search failed: ${escapeHtml(error.message)}</p>`;
  } finally {
    if (searchController === controller) el.classList.remove('is-loading');
  }
}

function renderSearchResults() {
  const el = $('print-search-results');
  if (!searchResults.length) {
    el.innerHTML = '<p class="print-note">No cards found. Scryfall search syntax works here too, like <code>t:goblin c:r</code>.</p>';
    return;
  }
  const queued = new Map();
  for (const e of state.queue) queued.set(e.card.id, (queued.get(e.card.id) || 0) + e.qty);
  el.innerHTML = searchResults.map((c) => `
    <button type="button" class="print-search-card" data-id="${c.id}" title="Add ${escapeHtml(c.name)}">
      <img src="${escapeHtml(faceImage(c, 0, 'small'))}" alt="" loading="lazy" decoding="async" />
      ${queued.get(c.id) ? `<span class="print-search-count">${queued.get(c.id)}</span>` : ''}
      <span class="print-search-name">${escapeHtml(c.name)}</span>
      <span class="print-search-meta">${escapeHtml(c.set.toUpperCase())} · ${escapeHtml(c.typeLine.split(' — ')[0])}</span>
    </button>`).join('');
}

function addSearchResult(id) {
  const card = searchResults.find((c) => c.id === id);
  if (!card) return;
  addEntries([{ card, qty: 1, source: 'search' }]);
  setStatus(`<i class="ph ph-check-circle"></i> Added ${escapeHtml(card.name)}. Click again for another copy, or use <i class="ph ph-paint-brush"></i> on its tile to change the art.`);
  renderSearchResults();
}

async function addQueueTokens() {
  const ids = [...new Set(state.queue.filter((e) => e.card.kind === 'card').map((e) => e.card.id))];
  if (!ids.length) {
    setStatus('<i class="ph ph-info"></i> Add some cards first, then their tokens.');
    return;
  }
  await busy('Finding tokens…', async () => {
    const tokens = await fetchTokensFor(ids);
    const queued = new Set(state.queue.map((e) => e.card.name));
    const fresh = tokens.filter((t) => !queued.has(t.name));
    addEntries(fresh.map((card) => ({ card, qty: 1, source: 'tokens' })));
    setStatus(fresh.length
      ? `<i class="ph ph-check-circle"></i> Added ${plural(fresh.length, 'token')}: ${fresh.map((t) => escapeHtml(t.name)).join(', ')}.`
      : `<i class="ph ph-info"></i> ${tokens.length ? 'Those tokens are already queued.' : 'None of the queued cards make tokens or emblems.'}`);
  });
}

async function addCustomImages(files) {
  const images = [...files].filter((f) => f.type.startsWith('image/'));
  const entries = [];
  for (const file of images) {
    const url = await readFileAsDataUrl(file);
    entries.push({ card: customCard(url, file.name.replace(/\.[^.]+$/, '')), qty: 1, source: 'custom' });
  }
  addEntries(entries);
  if (entries.length) setStatus(`<i class="ph ph-check-circle"></i> Added ${plural(entries.length, 'image')}. Your own images stay until the page is reloaded.`);
}

/* ---------------------------------------------------------------- options panel */

const check = (key, label, hint = '') => `
  <button type="button" class="print-check" data-toggle="${key}" aria-pressed="${!!state.settings[key]}" ${hint ? `title="${escapeHtml(hint)}"` : ''}>
    <i class="ph ${state.settings[key] ? 'ph-check-square' : 'ph-square'}"></i><span>${label}</span>
  </button>`;

function segActive(key, value) {
  if (key !== 'gap') return String(state.settings[key]) === String(value);
  const custom = state.customGap || !GAP_PRESETS.some((g) => g.value === state.settings.gap);
  return value === 'custom' ? custom : !custom && Number(value) === state.settings.gap;
}

const seg = (key, options, label) => `
  <div class="seg print-seg" role="group" aria-label="${escapeHtml(label)}">
    ${options.map(([value, text, title]) => `<button type="button" class="seg-btn ${segActive(key, value) ? 'active' : ''}" data-set="${key}" data-value="${value}" ${title ? `title="${escapeHtml(title)}"` : ''}>${text}</button>`).join('')}
  </div>`;

const numberInput = (key, { step = 0.1, min, max, unit, label }) => `
  <label class="print-num" title="${escapeHtml(label)}">
    <span>${label}</span>
    <span class="print-num-input"><input type="number" data-input="${key}" value="${state.settings[key]}" step="${step}" ${min != null ? `min="${min}"` : ''} ${max != null ? `max="${max}"` : ''} inputmode="decimal" aria-label="${escapeHtml(label)}" /><em>${unit}</em></span>
  </label>`;

/**
 * A little diagram of where a back lands: the top-left card on the front, and its back on the
 * back page (top right when the sheet turns on a vertical edge, bottom left on a horizontal one).
 */
function flipDiagram(layout) {
  const axis = mirrorAxis(layout, state.settings.flipEdge);
  const portrait = layout.orientation === 'portrait';
  const w = portrait ? 30 : 40;
  const h = portrait ? 40 : 30;
  const cw = 8;
  const ch = 11;
  const pad = 4;
  const backX = 50 + (axis === 'x' ? w - pad - cw : pad);
  const backY = 2 + (axis === 'y' ? h - pad - ch : pad);
  const arrow = axis === 'x'
    ? `<path d="M${w + 5} ${h / 2 + 2} q ${(50 - w - 10) / 2} -12 ${50 - w - 10} 0" /><path d="M${45 - 4} ${h / 2 - 2} l4 4 -5 1" />`
    : `<path d="M${w + 5} ${h / 2 - 6} q ${(50 - w - 10) / 2} 16 ${50 - w - 10} 8" /><path d="M${45 - 5} ${h / 2} l5 2 -3 4" />`;
  return `<svg class="print-flip-svg" viewBox="0 0 ${52 + w} ${h + 14}" aria-hidden="true">
    <rect x="1" y="2" width="${w}" height="${h}" rx="2" />
    <rect class="card" x="${1 + pad}" y="${2 + pad}" width="${cw}" height="${ch}" rx="1" />
    <g class="arrow">${arrow}</g>
    <rect class="back" x="50" y="2" width="${w}" height="${h}" rx="2" />
    <rect class="card" x="${backX}" y="${backY}" width="${cw}" height="${ch}" rx="1" />
    <text x="${1 + w / 2}" y="${h + 12}">front</text>
    <text x="${50 + w / 2}" y="${h + 12}">back</text>
  </svg>`;
}

function renderOptions() {
  const s = state.settings;
  const layout = computeLayout(s);
  const gapCustom = state.customGap || !GAP_PRESETS.some((g) => g.value === s.gap);
  const fits = layout.perPage
    ? `${layout.cols} × ${layout.rows} = ${plural(layout.perPage, 'card')} a sheet, ${layout.orientation}`
    : 'No card fits. Lower the margin or the card size.';

  $('print-options').innerHTML = `
    <section class="print-opt-group">
      <h3>Paper</h3>
      <select class="filter-select" data-input="paper" aria-label="Paper size">
        ${PAPER_SIZES.map((p) => `<option value="${p.id}" ${p.id === s.paper ? 'selected' : ''}>${p.label} (${p.hint})</option>`).join('')}
      </select>
      ${seg('orientation', [['auto', 'Auto'], ['portrait', 'Portrait'], ['landscape', 'Landscape']], 'Orientation')}
      <p class="print-fit ${layout.perPage ? '' : 'is-error'}"><i class="ph ph-grid-nine"></i> ${fits}</p>
    </section>

    <section class="print-opt-group">
      <h3>Cutting</h3>
      <div class="print-row">
        <span class="print-label">Gap</span>
        ${seg('gap', [...GAP_PRESETS.map((g) => [g.value, g.label, g.hint]), ['custom', 'Other', 'Any gap you like']], 'Gap between cards')}
      </div>
      ${gapCustom ? numberInput('gap', { step: 0.1, min: 0, max: 10, unit: 'mm', label: 'Custom gap' }) : ''}
      ${check('cropMarks', 'Crop marks', 'Marks in the margin at every card edge, to line a ruler up on')}
      ${check('bleed', 'Bleed', 'Spread each card\'s border into the gap, so a cut slightly off the line shows border rather than white')}
      ${s.bleed ? `<div class="print-sub">${numberInput('bleedMm', { step: 0.5, min: 0.5, max: 5, unit: 'mm', label: 'Bleed' })}
        ${s.gap < 1 ? '<p class="print-note"><i class="ph ph-info"></i> Bleed needs a gap to spread into. Use 3 mm.</p>' : ''}</div>` : ''}
      ${check('blackCorners', 'Black corners', 'Square black corners instead of the paper showing in the rounded ones. Not for white-bordered or borderless cards')}
    </section>

    <section class="print-opt-group">
      <h3>Double-sided</h3>
      ${check('duplex', 'Print double-sided', 'Each sheet of fronts is followed by its backs, mirrored so every back lands behind its front')}
      ${s.duplex ? `
        <div class="print-sub">
          <div class="print-row"><span class="print-label">Flip on</span>${seg('flipEdge', [['long', 'Long edge', 'Most printers\' default for portrait'], ['short', 'Short edge']], 'Flip on')}</div>
          <div class="print-flip">${flipDiagram(layout)}<p>Set the same <em>flip on</em> edge in your print dialog. A card's back lands where it shows here; two-faced cards get their other face.</p></div>
          <div class="print-row print-row-wrap"><span class="print-label">Back of other cards</span>${seg('backMode', [['cardback', 'Magic back'], ['blank', 'Blank'], ['custom', 'My image']], 'Back of single-faced cards')}</div>
          ${s.backMode === 'custom' ? `
            <div class="print-custom-back">
              ${state.customBack ? `<img src="${escapeHtml(state.customBack.faces[0].small)}" alt="Custom back" />` : '<span class="print-custom-empty"><i class="ph ph-image"></i></span>'}
              <label class="btn btn-ghost btn-sm" for="print-back-input"><i class="ph ph-upload-simple"></i> ${state.customBack ? 'Change image' : 'Choose image'}</label>
              <input type="file" id="print-back-input" accept="image/*" class="hidden" />
            </div>` : ''}
          <div class="print-row print-offsets">
            <span class="print-label">Back offset</span>
            ${numberInput('backOffsetX', { step: 0.1, min: -10, max: 10, unit: 'mm', label: 'Right' })}
            ${numberInput('backOffsetY', { step: 0.1, min: -10, max: 10, unit: 'mm', label: 'Down' })}
          </div>
          <p class="print-note">If the backs come out shifted, print the <button type="button" class="link-btn" data-act="test">test sheet</button>, hold it to a light and enter how far the backs need to move (negative moves them left or up).</p>
          ${check('rotateBacks', 'Turn backs upside down', 'For printers that turn the back page over')}
        </div>` : `<p class="print-note">Off: two-faced cards print both faces side by side, to cut out and sleeve together.</p>`}
    </section>

    <section class="print-opt-group">
      <h3>Cards</h3>
      ${check('skipBasics', 'Skip basic lands')}
      ${check('watermark', 'Playtest watermark', 'Proxies should be easy to tell from real cards')}
      ${s.watermark ? `<div class="print-sub"><input type="text" class="print-text-input" data-input="watermarkText" value="${escapeHtml(s.watermarkText)}" maxlength="40" aria-label="Watermark text" /></div>` : ''}
      ${check('decklist', 'Decklist page', 'Adds a page listing every card printed')}
      <div class="print-row"><span class="print-label">Images</span>${seg('quality', [['png', 'Best', 'Scryfall\'s full PNG scans, 745 × 1040'], ['large', 'Faster', 'Smaller JPG scans, 672 × 936, quicker to download']], 'Image quality')}</div>
    </section>

    <details class="print-opt-group print-advanced" ${s.scale !== 100 || s.margin !== DEFAULT_PRINT_SETTINGS.margin ? 'open' : ''}>
      <summary>Printer adjustments</summary>
      <div class="print-row print-offsets">
        ${numberInput('scale', { step: 0.5, min: 80, max: 120, unit: '%', label: 'Card size' })}
        ${numberInput('margin', { step: 0.5, min: 0, max: 25, unit: 'mm', label: 'Margin' })}
      </div>
      <p class="print-note">Cards should measure 63 × 88 mm. If yours come out small, check the print dialog is at 100% (Actual size) before changing the card size.</p>
      <button type="button" class="link-btn" data-act="reset">Reset all options</button>
    </details>
  `;
}

function setSetting(key, value) {
  const next = { ...state.settings, [key]: value };
  // Bleed is pointless without a gap to spread into
  if (key === 'bleed' && value && state.settings.gap < 1) next.gap = 3;
  state.settings = normalizeSettings(next);
  save();
  renderOptions();
  renderSummary();
  if (state.view === 'sheets') renderSheets();
}

/* ---------------------------------------------------------------- queue view */

function faceImage(card, index, size = 'normal') {
  const face = card.faces[index] || card.faces[0];
  return face[size] || face.normal || face.large || face.png;
}

function renderQueue() {
  const el = $('print-queue');
  if (!state.queue.length) {
    el.innerHTML = `
      <div class="print-empty">
        <i class="ph ph-printer"></i>
        <h3>Nothing to print yet</h3>
        <p>Search for a card, paste a list, or pick a deck above. You can also open a deck and press <strong>Print</strong>.</p>
      </div>`;
    return;
  }
  const basicsSkipped = state.settings.skipBasics;
  el.innerHTML = state.queue.map((entry) => {
    const { card } = entry;
    const twoSided = isDoubleSided(card);
    const faces = entry.faces || 'both';
    const showBack = twoSided && (faces === 'back' || (faces === 'both' && state.flipped.has(entry.uid)));
    const lowRes = card.imageStatus && card.imageStatus !== 'highres_scan';
    const skipped = basicsSkipped && card.isBasic;
    const where = card.set ? `${card.set.toUpperCase()} · ${escapeHtml(card.number || '')}` : escapeHtml(card.typeLine || '');
    return `
      <div class="print-tile ${skipped ? 'is-skipped' : ''}" data-uid="${entry.uid}">
        <button type="button" class="print-tile-img" data-act="${twoSided && faces === 'both' ? 'flip' : 'art'}" title="${twoSided && faces === 'both' ? 'Show the other face' : 'Choose art'}">
          <img src="${escapeHtml(faceImage(card, showBack ? 1 : 0))}" alt="${escapeHtml(card.name)}" loading="lazy" decoding="async" />
          ${twoSided && faces === 'both' ? '<span class="print-badge print-badge-faces"><i class="ph ph-arrows-clockwise"></i> 2 faces</span>' : ''}
          ${lowRes ? '<span class="print-badge print-badge-warn" title="Scryfall only has a low-resolution scan of this printing; try another">Low-res</span>' : ''}
          ${skipped ? '<span class="print-badge">Skipped</span>' : ''}
          ${card.kind === 'custom' ? '<span class="print-badge">Your image</span>' : ''}
        </button>
        <div class="print-tile-body">
          <div class="print-tile-name" title="${escapeHtml(card.name)}">${escapeHtml(card.name)}</div>
          <div class="print-tile-meta">${where}</div>
          ${twoSided ? `<div class="seg print-faces" role="group" aria-label="Faces to print">
            ${[['both', 'Both'], ['front', 'Front'], ['back', 'Back']].map(([v, t]) => `<button type="button" class="seg-btn ${faces === v ? 'active' : ''}" data-act="faces" data-value="${v}">${t}</button>`).join('')}
          </div>` : ''}
          <div class="print-tile-actions">
            <div class="print-qty">
              <button type="button" data-act="dec" aria-label="One fewer"><i class="ph ph-minus"></i></button>
              <input type="number" min="0" max="999" value="${entry.qty}" data-act="qty" aria-label="Copies of ${escapeHtml(card.name)}" />
              <button type="button" data-act="inc" aria-label="One more"><i class="ph ph-plus"></i></button>
            </div>
            ${card.kind === 'card' ? '<button type="button" class="icon-btn" data-act="art" title="Choose art"><i class="ph ph-paint-brush"></i></button>' : ''}
            <button type="button" class="icon-btn" data-act="remove" title="Remove"><i class="ph ph-x"></i></button>
          </div>
        </div>
      </div>`;
  }).join('');
}

function renderSummary() {
  const s = state.settings;
  const stats = queueStats(state.queue, s);
  const slots = expandSlots(state.queue, s, { custom: state.customBack });
  const { layout, pages } = paginate(slots, s);
  const sheets = pages.filter((p) => p.side === 'front').length;

  $('print-count').textContent = state.queue.length ? plural(stats.copies, 'card') : '';
  $('print-build-btn').disabled = !slots.length || !layout.perPage;

  const parts = [];
  if (state.queue.length) {
    parts.push(`<strong>${plural(stats.copies, 'card')}</strong>`);
    parts.push(`<strong>${plural(sheets, 'sheet')}</strong>${s.duplex ? ' printed both sides' : ''}`);
    if (!s.duplex && stats.twoSided) parts.push(`${plural(stats.twoSided, 'two-faced card')} take two spots`);
    if (stats.skipped) parts.push(`${plural(stats.skipped, 'basic land')} skipped`);
    if (stats.lowRes) parts.push(`<span class="print-warn">${stats.lowRes} low-res</span>`);
    if (s.duplex && s.backMode === 'custom' && !state.customBack) parts.push('<span class="print-warn">no back image chosen</span>');
  }
  $('print-summary').innerHTML = parts.join('<span class="print-dot">·</span>');
  if (state.view === 'sheets') renderSheets();
}

/** Miniature sheets, front and back side by side, so duplex placement can be checked by eye. */
function renderSheets() {
  const el = $('print-sheets');
  const s = state.settings;
  const slots = expandSlots(state.queue, s, { custom: state.customBack });
  const { layout, pages } = paginate(slots, s);
  if (!pages.length) {
    el.innerHTML = '<div class="print-empty"><i class="ph ph-files"></i><p>Sheets show here once there are cards to print.</p></div>';
    return;
  }
  const pct = (v, of) => `${(v / of) * 100}%`;
  const sheetHtml = (page) => `
    <div class="print-sheet" style="aspect-ratio: ${layout.pageW} / ${layout.pageH}">
      ${page.cards.map((c) => {
        const flip = page.side === 'back' && s.rotateBacks ? ' is-rotated' : '';
        return `<img class="print-sheet-card${flip}" src="${escapeHtml(c.image.thumb || c.image.url)}" alt="" loading="lazy" style="left:${pct(c.rect.x, layout.pageW)};top:${pct(c.rect.y, layout.pageH)};width:${pct(c.rect.w, layout.pageW)};height:${pct(c.rect.h, layout.pageH)}" />`;
      }).join('')}
      ${page.side === 'back' && !page.cards.length ? '<span class="print-sheet-blank">Blank</span>' : ''}
    </div>`;

  const sheets = [];
  for (let i = 0; i < pages.length; i++) {
    const front = pages[i];
    const back = s.duplex ? pages[++i] : null;
    sheets.push({ front, back });
  }
  el.innerHTML = sheets.slice(0, MAX_SHEET_PREVIEWS).map(({ front, back }, n) => `
    <figure class="print-sheet-pair">
      <div class="print-sheet-sides">
        <div><span class="print-sheet-label">Sheet ${n + 1}${back ? ' · front' : ''}</span>${sheetHtml(front)}</div>
        ${back ? `<div><span class="print-sheet-label">Back, as printed</span>${sheetHtml(back)}</div>` : ''}
      </div>
    </figure>`).join('')
    + (sheets.length > MAX_SHEET_PREVIEWS ? `<p class="print-note">…and ${sheets.length - MAX_SHEET_PREVIEWS} more sheets.</p>` : '');
}

function renderView() {
  document.querySelectorAll('#print-view [data-view]').forEach((b) => b.classList.toggle('active', b.dataset.view === state.view));
  $('print-queue').classList.toggle('hidden', state.view !== 'cards');
  $('print-sheets').classList.toggle('hidden', state.view !== 'sheets');
  if (state.view === 'sheets') renderSheets();
}

function renderAll() {
  if (searchResults.length) renderSearchResults();
  renderQueue();
  renderSummary();
  $('print-clear-btn').classList.toggle('hidden', !state.queue.length);
}

/* ---------------------------------------------------------------- art picker */

async function openArtPicker(uid) {
  const entry = state.queue.find((e) => e.uid === uid);
  if (!entry || entry.card.kind !== 'card') return;
  $('print-art-title').textContent = entry.card.name;
  $('print-art-lede').textContent = 'Every printing Scryfall has. Pick one to print instead.';
  const grid = $('print-art-grid');
  grid.innerHTML = '<div class="print-art-loading"><i class="ph ph-circle-notch spin"></i> Loading printings…</div>';
  $('print-art-drawer').classList.remove('hidden');
  try {
    const prints = await fetchPrints(entry.card);
    if (!prints.length) {
      grid.innerHTML = '<p class="print-note">Scryfall has no other printings of this card.</p>';
      return;
    }
    grid.innerHTML = prints.map((p) => `
      <button type="button" class="print-art-option ${p.id === entry.card.id ? 'is-current' : ''}" data-id="${p.id}">
        <img src="${escapeHtml(faceImage(p, 0))}" alt="" loading="lazy" decoding="async" />
        <span>${escapeHtml(p.set.toUpperCase())} · ${escapeHtml(p.number)}${p.imageStatus && p.imageStatus !== 'highres_scan' ? ' <em>low-res</em>' : ''}</span>
        <small>${escapeHtml(p.setName || '')}</small>
      </button>`).join('');
    grid.onclick = (e) => {
      const btn = e.target.closest('.print-art-option');
      if (!btn) return;
      const chosen = prints.find((p) => p.id === btn.dataset.id);
      if (chosen) updateEntry(uid, { card: chosen, faces: isDoubleSided(chosen) ? entry.faces : 'both' });
      $('print-art-drawer').classList.add('hidden');
    };
  } catch (error) {
    grid.innerHTML = `<p class="print-note is-error">Couldn't load printings: ${escapeHtml(error.message)}</p>`;
  }
}

/* ---------------------------------------------------------------- building */

const fileBase = () => (state.title || 'Proxies').replace(/[^\w\- ]+/g, '').trim() || 'Proxies';

function showProgress(text, fraction) {
  $('print-progress-text').textContent = text;
  $('print-progress-bar').style.width = `${Math.round(Math.max(0, Math.min(1, fraction)) * 100)}%`;
}

async function buildPdf() {
  const s = state.settings;
  if (s.duplex && s.backMode === 'custom' && !state.customBack) {
    showToast('Choose an image for the backs first, or pick another back.', 'warning');
    return;
  }
  const controller = new AbortController();
  $('print-cancel-btn').onclick = () => controller.abort();
  $('print-progress-title').textContent = 'Building your PDF';
  showProgress('Starting…', 0);
  $('print-progress-modal').classList.remove('hidden');
  try {
    const result = await buildProxyPdf({
      queue: state.queue,
      settings: s,
      backs: { custom: state.customBack },
      getImage: prepareImage,
      signal: controller.signal,
      title: state.title || 'Proxies',
      onProgress: ({ stage, done, total }) => {
        if (stage === 'images') showProgress(`Preparing images: ${done} of ${total}`, total ? (done / total) * 0.95 : 0);
        else showProgress('Laying out pages…', 0.95 + (total ? (done / total) * 0.05 : 0));
      },
    });
    if (state.pdfUrl) URL.revokeObjectURL(state.pdfUrl);
    state.pdfUrl = savePdf(result.chunks, `${fileBase()}.pdf`);
    const sheets = plural(result.sheets, 'sheet');
    setStatus(`<i class="ph ph-check-circle"></i> PDF saved: ${plural(result.cards, 'card')} on ${sheets}${s.duplex ? ', front and back' : ''}.
      <a href="${state.pdfUrl}" target="_blank" rel="noopener">Open it</a>.
      <span class="print-reminder">Print at <strong>100% / Actual size</strong>${s.duplex ? `, double-sided, flip on the <strong>${s.flipEdge} edge</strong>` : ''}.</span>`);
    if (result.failed.length) {
      showToast(`${plural(result.failed.length, 'image')} couldn't be downloaded and ${result.failed.length === 1 ? 'is' : 'are'} left as outlines: ${result.failed.slice(0, 5).join(', ')}`, 'warning', 8000);
    } else {
      showToast(`PDF ready: ${sheets}`, 'success');
    }
  } catch (error) {
    if (error?.name === 'AbortError') showToast('PDF cancelled', 'info');
    else showToast(`Couldn't build the PDF: ${error.message}`, 'error', 6000);
  } finally {
    $('print-progress-modal').classList.add('hidden');
  }
}

function downloadTestSheet() {
  const { chunks } = buildAlignmentPdf(state.settings);
  const url = savePdf(chunks, 'Deck Lotus print test.pdf');
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  showToast('Test sheet saved. Print it with the same settings as your cards.', 'success', 4000);
}

/* ---------------------------------------------------------------- wiring */

function selectAddTab(tab) {
  document.querySelectorAll('[data-add-tab]').forEach((b) => {
    const on = b.dataset.addTab === tab;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', String(on));
  });
  document.querySelectorAll('[data-add-panel]').forEach((p) => p.classList.toggle('hidden', p.dataset.addPanel !== tab));
  if (tab === 'deck') renderDeckSelect();
  if (tab === 'search') $('print-search').focus();
}

function renderDeckChecks() {
  const opt = (key, label, title) => `<button type="button" class="print-check" data-deck-opt="${key}" aria-pressed="${state.deckOpts[key]}" title="${escapeHtml(title)}"><i class="ph ${state.deckOpts[key] ? 'ph-check-square' : 'ph-square'}"></i><span>${label}</span></button>`;
  $('print-deck-checks').innerHTML = [
    opt('sideboard', 'Sideboard', 'Include the sideboard'),
    opt('maybeboard', 'Maybeboard', 'Include the maybeboard'),
    opt('tokens', 'Its tokens', 'Also add every token and emblem the deck makes'),
  ].join('');
  document.querySelectorAll('#print-deck-scope [data-scope]').forEach((b) => b.classList.toggle('active', b.dataset.scope === state.deckScope));
}

/** Opened from a deck: fill the queue with it. */
async function printDeck({ deckId, scope }) {
  selectAddTab('deck');
  await renderDeckSelect(deckId);
  if (scope) {
    state.deckScope = scope;
    renderDeckChecks();
  }
  if (state.queue.length) {
    const replace = await confirmDialog({
      title: 'Replace the print queue?',
      message: `There are already ${plural(queueStats(state.queue, state.settings).copies, 'card')} queued. Replace them with this deck, or add the deck to them?`,
      confirmText: 'Replace',
      cancelText: 'Add to them',
      icon: 'ph-printer',
    });
    if (replace) {
      state.title = null;
      state.flipped.clear();
      setQueue([]);
    }
  }
  await addDeck(deckId);
}

export function setupPrint() {
  load();

  document.querySelector('.print-add-tabs').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-add-tab]');
    if (btn) selectAddTab(btn.dataset.addTab);
  });

  $('print-paste-btn').addEventListener('click', addPasted);
  $('print-paste').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) addPasted();
  });

  $('print-deck-scope').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-scope]');
    if (!btn) return;
    state.deckScope = btn.dataset.scope;
    renderDeckChecks();
    if (state.pick) openDeckPicker();
  });
  $('print-deck-checks').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-deck-opt]');
    if (!btn) return;
    state.deckOpts[btn.dataset.deckOpt] = !state.deckOpts[btn.dataset.deckOpt];
    renderDeckChecks();
    if (state.pick && btn.dataset.deckOpt !== 'tokens') openDeckPicker();
  });
  $('print-deck-btn').addEventListener('click', () => {
    const id = $('print-deck-select').value;
    if (id) addDeck(id);
  });

  // Search
  const search = debounce((text) => runSearch(text), 350);
  $('print-search').addEventListener('input', (e) => search(e.target.value));
  $('print-search').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && searchResults[0]) {
      e.preventDefault();
      addSearchResult(searchResults[0].id);
    }
  });
  $('print-search-results').addEventListener('click', (e) => {
    const btn = e.target.closest('.print-search-card');
    if (btn) addSearchResult(btn.dataset.id);
  });

  // Picking cards from a deck
  $('print-deck-pick-btn').addEventListener('click', openDeckPicker);
  $('print-deck-select').addEventListener('change', () => {
    state.pick = null;
    renderDeckPicker();
  });
  const pickEl = $('print-deck-pick');
  pickEl.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-pick]');
    if (!btn || !state.pick || btn.dataset.pick === 'qty') return;
    const action = btn.dataset.pick;
    if (action === 'close') state.pick = null;
    else if (action === 'add') {
      addPicked();
      return;
    } else if (action === 'all') {
      const needle = state.pick.filter.trim().toLowerCase();
      const shown = state.pick.rows.filter((r) => !needle || r.row.name.toLowerCase().includes(needle) || (r.row.type_line || '').toLowerCase().includes(needle));
      const on = !shown.every((r) => r.checked);
      for (const r of shown) r.checked = on;
    } else if (action === 'toggle') {
      const row = state.pick.rows.find((r) => String(r.key) === btn.closest('[data-key]').dataset.key);
      if (row) row.checked = !row.checked;
    }
    renderDeckPicker();
  });
  pickEl.addEventListener('change', (e) => {
    if (e.target.dataset.pick !== 'qty' || !state.pick) return;
    const row = state.pick.rows.find((r) => String(r.key) === e.target.closest('[data-key]').dataset.key);
    if (!row) return;
    row.qty = Math.max(1, Math.min(999, parseInt(e.target.value, 10) || 1));
    row.checked = true;
    renderDeckPicker();
  });
  pickEl.addEventListener('input', (e) => {
    if (e.target.id !== 'print-pick-filter' || !state.pick) return;
    state.pick.filter = e.target.value;
    const pos = e.target.selectionStart;
    renderDeckPicker();
    const input = $('print-pick-filter');
    input.focus();
    input.setSelectionRange(pos, pos);
  });

  $('print-tokens-btn').addEventListener('click', addQueueTokens);
  $('print-back-btn').addEventListener('click', () => {
    addEntries([{ card: CARD_BACK, qty: 1, source: 'list' }]);
    setStatus('<i class="ph ph-check-circle"></i> Added a card back.');
  });
  $('print-custom-input').addEventListener('change', async (e) => {
    await addCustomImages(e.target.files);
    e.target.value = '';
  });

  $('print-view').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-view]');
    if (!btn) return;
    state.view = btn.dataset.view;
    renderView();
  });

  $('print-clear-btn').addEventListener('click', async () => {
    const ok = await confirmDialog({ title: 'Clear the print queue?', message: 'Every card comes off the queue. Your options stay.', confirmText: 'Clear', danger: true });
    if (!ok) return;
    state.title = null;
    state.flipped.clear();
    setQueue([]);
    setStatus('');
  });

  // Queue tiles
  const queueEl = $('print-queue');
  queueEl.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-act]');
    const tile = e.target.closest('.print-tile');
    if (!btn || !tile || btn.dataset.act === 'qty') return;
    const { uid } = tile.dataset;
    const entry = state.queue.find((q) => q.uid === uid);
    if (!entry) return;
    switch (btn.dataset.act) {
      case 'inc': updateEntry(uid, { qty: Math.min(999, entry.qty + 1) }); break;
      case 'dec': updateEntry(uid, { qty: entry.qty - 1 }); break;
      case 'remove': updateEntry(uid, { qty: 0 }); break;
      case 'faces': updateEntry(uid, { faces: btn.dataset.value }); break;
      case 'art': openArtPicker(uid); break;
      case 'flip':
        if (state.flipped.has(uid)) state.flipped.delete(uid);
        else state.flipped.add(uid);
        renderQueue();
        break;
      default:
    }
  });
  queueEl.addEventListener('change', (e) => {
    if (e.target.dataset.act !== 'qty') return;
    const uid = e.target.closest('.print-tile')?.dataset.uid;
    const qty = Math.max(0, Math.min(999, parseInt(e.target.value, 10) || 0));
    if (uid) updateEntry(uid, { qty });
  });

  // Options
  const optionsEl = $('print-options');
  optionsEl.addEventListener('click', (e) => {
    const target = e.target.closest('[data-toggle], [data-set], [data-act]');
    if (!target) return;
    if (target.dataset.toggle) setSetting(target.dataset.toggle, !state.settings[target.dataset.toggle]);
    else if (target.dataset.set) {
      const raw = target.dataset.value;
      if (target.dataset.set === 'gap') {
        state.customGap = raw === 'custom';
        setSetting('gap', raw === 'custom' ? state.settings.gap : Number(raw));
      } else {
        setSetting(target.dataset.set, raw);
      }
    } else if (target.dataset.act === 'test') downloadTestSheet();
    else if (target.dataset.act === 'reset') {
      state.settings = { ...DEFAULT_PRINT_SETTINGS };
      setSetting('paper', state.settings.paper);
    }
  });
  optionsEl.addEventListener('change', async (e) => {
    const { input } = e.target.dataset;
    if (input) {
      const numeric = e.target.type === 'number';
      setSetting(input, numeric ? Number(e.target.value) : e.target.value);
      return;
    }
    if (e.target.id === 'print-back-input' && e.target.files[0]) {
      const url = await readFileAsDataUrl(e.target.files[0]);
      state.customBack = customCard(url, 'Custom back');
      try {
        localStorage.setItem(BACK_KEY, url);
      } catch {
        showToast('The back image is too big to remember after a reload, but it works for now.', 'info', 5000);
      }
      renderOptions();
      renderSummary();
    }
  });

  $('print-build-btn').addEventListener('click', buildPdf);
  $('print-test-btn').addEventListener('click', downloadTestSheet);

  window.addEventListener('page:print', () => {
    renderOptions();
    renderDeckChecks();
    renderAll();
    renderView();
  });
  window.addEventListener('print:deck', (e) => printDeck(e.detail));
  // A deck's tokens, sent from its Tokens view
  window.addEventListener('print:tokens', (e) => {
    const { tokens = [] } = e.detail || {};
    addEntries(tokens.map((card) => ({ card, qty: 1, source: 'tokens' })));
    showToast(`Added ${plural(tokens.length, 'token')} to the print queue`, 'success', 2000);
  });
}
