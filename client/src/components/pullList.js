/**
 * A deck's pull list (/pull-list?deck=ID): the copies the deck holds and where each one is, by
 * location in walking order, then set and collector number, with checkboxes to tick off as you
 * pull. "Put away" flips it for a deck being taken apart: where each copy goes back.
 * Prints cleanly (see the print rules in main.css) and works at phone width.
 * Ticks are remembered per deck in this browser until you clear them.
 */
import api from '../services/api.js';
import { loadCopyFeatures } from '../utils/copyFeatures.js';
import { CONDITION_LABELS, languageName } from '../../../shared/copies.js';

const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const KIND_ICON = { binder: 'ph-book-open', box: 'ph-archive-box', deck_box: 'ph-cube', other: 'ph-map-pin' };

let deckId = null;
let mode = 'pull';

const ticksKey = () => `pull-list:${deckId}:${mode}`;
function readTicks() {
  try { return new Set(JSON.parse(localStorage.getItem(ticksKey()) || '[]')); } catch { return new Set(); }
}
function saveTicks(set) {
  try { localStorage.setItem(ticksKey(), JSON.stringify([...set])); } catch { /* private window */ }
}

export function setupPullList() {
  const page = document.getElementById('pull-list-page');
  if (!page) return;
  window.addEventListener('page:pull-list', () => {
    const params = new URLSearchParams(window.location.search);
    deckId = Number(params.get('deck')) || null;
    mode = params.get('mode') === 'putaway' ? 'putaway' : 'pull';
    load();
  });
  document.getElementById('pull-mode').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-mode]');
    if (!btn || btn.dataset.mode === mode) return;
    mode = btn.dataset.mode;
    window.history.replaceState(null, '', `/pull-list?deck=${deckId}${mode === 'putaway' ? '&mode=putaway' : ''}`);
    load();
  });
  document.getElementById('pull-print').addEventListener('click', () => window.print());
  document.getElementById('pull-body').addEventListener('change', (e) => {
    const box = e.target.closest('[data-tick]');
    if (!box) return;
    const ticks = readTicks();
    if (box.checked) ticks.add(box.dataset.tick);
    else ticks.delete(box.dataset.tick);
    saveTicks(ticks);
    box.closest('.pull-line')?.classList.toggle('is-done', box.checked);
    updateProgress();
  });
  document.getElementById('pull-body').addEventListener('click', (e) => {
    if (!e.target.closest('[data-act="clear-ticks"]')) return;
    saveTicks(new Set());
    document.querySelectorAll('#pull-body [data-tick]').forEach((b) => { b.checked = false; b.closest('.pull-line')?.classList.remove('is-done'); });
    updateProgress();
  });
}

function updateProgress() {
  const all = document.querySelectorAll('#pull-body [data-tick]');
  const done = [...all].filter((b) => b.checked);
  const copies = (list) => list.reduce((n, b) => n + Number(b.dataset.qty || 1), 0);
  const el = document.getElementById('pull-progress');
  if (el) el.textContent = `${copies(done)} of ${copies([...all])} ${mode === 'pull' ? 'pulled' : 'put away'}`;
}

async function load() {
  const body = document.getElementById('pull-body');
  document.querySelectorAll('#pull-mode [data-mode]').forEach((b) => b.classList.toggle('active', b.dataset.mode === mode));
  document.getElementById('pull-back').setAttribute('href', deckId ? `/decks/${deckId}` : '/decks');
  if (!deckId) {
    body.innerHTML = '<div class="grid-message"><h3>No deck picked</h3><p>Open a deck and press Pull list.</p></div>';
    return;
  }
  body.innerHTML = '<div class="grid-message"><div class="spinner"></div></div>';
  try {
    const settings = await loadCopyFeatures();
    if (!settings.trackLocations) {
      body.innerHTML = '<div class="grid-message"><i class="ph ph-map-pin"></i><h3>Storage locations are off</h3><p>Pull lists need <strong>Track storage locations</strong>, in <a href="/settings" data-nav>Settings → Features</a>.</p></div>';
      return;
    }
    const data = await api.request(`/copies/decks/${deckId}/${mode === 'pull' ? 'pull-list' : 'put-away'}`);
    render(data, settings);
  } catch (error) {
    body.innerHTML = `<div class="grid-message"><i class="ph ph-warning"></i><h3>Couldn't load the list</h3><p>${esc(error.message)}</p></div>`;
  }
}

function lineHtml(l, ticks, settings) {
  const key = `${l.stack_id}:${l.card_id}:${l.board}`;
  const done = ticks.has(key);
  const details = [];
  if (l.finish !== 'nonfoil') details.push(l.finish);
  if (settings.trackCondition && l.condition !== 'NM') details.push(`<span title="${CONDITION_LABELS[l.condition]}">${l.condition}</span>`);
  if (settings.trackCondition && l.language !== 'en') details.push(esc(languageName(l.language)));
  if (l.board === 'sideboard') details.push('sideboard');
  return `<li class="pull-line ${done ? 'is-done' : ''}">
    <label>
      <input type="checkbox" data-tick="${esc(key)}" data-qty="${l.quantity}" ${done ? 'checked' : ''}>
      <span class="pull-qty">${l.quantity}</span>
      <span class="pull-name">${esc(l.name)}${details.length ? ` <span class="pull-detail">${details.join(' · ')}</span>` : ''}
        ${l.listed ? `<span class="pull-detail muted">deck lists ${esc(l.listed.set_code)} #${esc(l.listed.collector_number)}</span>` : ''}
        ${mode === 'putaway' && l.from && l.from.id !== l.location_id ? `<span class="pull-detail muted">from ${esc(l.from.label)}</span>` : ''}</span>
      <span class="pull-print">${esc(String(l.set_code).toUpperCase())} <span class="muted">#${esc(l.collector_number)}</span></span>
    </label>
  </li>`;
}

function render(data, settings) {
  document.getElementById('pull-title').textContent = `${mode === 'pull' ? 'Pull list' : 'Put away'}: ${data.deck.name}`;
  document.title = `${mode === 'pull' ? 'Pull list' : 'Put away'} · ${data.deck.name} · Deck Lotus`;
  const ticks = readTicks();
  const body = document.getElementById('pull-body');
  const groupHead = (g) => {
    const loc = g.location;
    if (mode === 'pull') {
      if (!loc) return '<i class="ph ph-question"></i> Not put away anywhere';
      if (loc.deck_id === data.deck.id) return `<i class="ph ph-cube"></i> ${esc(loc.label)} <span class="muted">already in this deck's box</span>`;
      return `<i class="ph ${KIND_ICON[loc.kind] || 'ph-map-pin'}"></i> ${esc(loc.label)}`;
    }
    if (!loc) return '<i class="ph ph-question"></i> No home yet <span class="muted">nothing like these is stored anywhere</span>';
    const suggested = g.lines.some((l) => l.suggested);
    return `<i class="ph ${KIND_ICON[loc.kind] || 'ph-map-pin'}"></i> ${esc(loc.label)}${suggested ? ' <span class="muted">includes suggestions</span>' : ''}`;
  };
  const copies = (g) => g.lines.reduce((n, l) => n + l.quantity, 0);
  body.innerHTML = `
    <div class="pull-summary">
      <span id="pull-progress"></span>
      ${mode === 'pull'
        ? `<span>${data.totals.copies} of ${data.totals.listed} cards from your collection${data.totals.proxies ? `, ${data.totals.proxies} proxied` : ''}${data.totals.short ? `, ${data.totals.short} missing` : ''}</span>`
        : `<span>${data.totals.copies} copies to put back${data.totals.homeless ? `, ${data.totals.homeless} without a home` : ''}</span>`}
      <button type="button" class="link-btn no-print" data-act="clear-ticks">Clear ticks</button>
    </div>
    ${data.groups.length ? data.groups.map((g) => `
      <section class="pull-group">
        <h3 class="pull-group-head">${groupHead(g)}<span class="pull-group-count">${copies(g)}</span></h3>
        <ul class="pull-lines">${g.lines.map((l) => lineHtml(l, ticks, settings)).join('')}</ul>
      </section>`).join('')
      : `<div class="grid-message"><i class="ph ph-cards"></i><h3>No copies held</h3><p>This deck doesn't hold any copies from your collection yet. Assign copies on the deck's Collection tab.</p></div>`}
    ${mode === 'pull' && data.missing.length ? `
      <section class="pull-group pull-missing">
        <h3 class="pull-group-head"><i class="ph ph-shopping-cart-simple"></i> Not from your collection<span class="pull-group-count">${data.totals.short + data.totals.proxies}</span></h3>
        <ul class="pull-lines">${data.missing.map((m) => `<li class="pull-line"><label><span class="pull-qty">${m.short + m.proxies}</span>
          <span class="pull-name">${esc(m.name)} <span class="pull-detail muted">${[m.proxies ? `${m.proxies} proxied` : '', m.short ? `${m.short} missing` : ''].filter(Boolean).join(', ')}</span></span>
          <span class="pull-print">${esc(String(m.set_code).toUpperCase())} <span class="muted">#${esc(m.collector_number)}</span></span></label></li>`).join('')}</ul>
      </section>` : ''}`;
  updateProgress();
}
