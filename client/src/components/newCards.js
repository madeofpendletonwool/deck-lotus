/**
 * New cards for your decks: cards that arrived with recent card data syncs (including previews of
 * upcoming sets that MTGJSON already carries), each with the decks it might fit and why. One
 * click adds a card to a deck's maybeboard or mainboard; cards can be dismissed, and decks can be
 * told to stop getting suggestions.
 *
 * Also owns the nav badge (new fits since you last looked) and the watch's settings toggles.
 */
import { currencySymbol } from '../utils/priceSource.js';
import { esc } from '../utils/escape.js';
import api from '../services/api.js';
import { formatMana, showToast } from '../utils/ui.js';
import { showCardDetail } from './cardDetail.js';

const PREFS_KEY = 'newcards:prefs';
const WINDOWS = [[14, '2 weeks'], [30, '30 days'], [60, '60 days'], [180, '6 months']];
const BADGE_EVERY = 15 * 60 * 1000;

let prefs = { days: 60, deck: '', ...readPrefs() };
let data = null;
let seenBefore = null; // when you last looked, so newer cards get a dot
let settings = null;
let badgeTimer = null;

const money = (n) => `${currencySymbol()}${Number(n).toFixed(2)}`;
const small = (url) => (url ? url.replace('/normal/', '/small/') : '');

function readPrefs() {
  try {
    return JSON.parse(localStorage.getItem(PREFS_KEY) || '{}');
  } catch {
    return {};
  }
}

function savePrefs() {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Private windows just don't remember
  }
}

export function setupNewCards() {
  window.addEventListener('page:new-cards', () => load());
  window.addEventListener('page:settings', () => renderSettings());
  document.getElementById('nc-bar')?.addEventListener('click', onBarClick);
  document.getElementById('nc-bar')?.addEventListener('change', onBarChange);
  document.getElementById('nc-list')?.addEventListener('click', onListClick);
  document.getElementById('nc-list')?.addEventListener('toggle', onListToggle, true);
  document.getElementById('nc-sets')?.addEventListener('click', onListClick);
  document.getElementById('new-card-watch-settings')?.addEventListener('change', onSettingsChange);
}

/** Show the nav entry and badge once logged in; checks again every so often. */
export async function refreshNewCardsBadge() {
  clearInterval(badgeTimer);
  badgeTimer = setInterval(() => updateBadge().catch(() => {}), BADGE_EVERY);
  await updateBadge().catch(() => {});
}

async function updateBadge() {
  if (!api.token) return;
  const summary = await api.getNewCardsSummary();
  const link = document.getElementById('nav-new-cards');
  const badge = document.getElementById('new-cards-badge');
  link?.classList.toggle('hidden', !summary.enabled);
  if (!badge) return;
  badge.textContent = summary.count > 99 ? '99+' : String(summary.count);
  badge.classList.toggle('hidden', !summary.count);
}

async function load() {
  const list = document.getElementById('nc-list');
  list.innerHTML = '<div class="grid-message"><div class="spinner"></div><p>Matching new cards to your decks…</p></div>';
  try {
    settings = await api.getNewCardSettings();
    if (seenBefore === null) seenBefore = settings.lastViewedAt || '';
    data = await api.getNewCards(prefs.days);
    render();
    await api.markNewCardsViewed();
    document.getElementById('new-cards-badge')?.classList.add('hidden');
  } catch (error) {
    list.innerHTML = `<div class="grid-message"><i class="ph ph-warning"></i><h3>Couldn't load new cards</h3><p>${esc(error.message)}</p></div>`;
  }
}

function visibleCards() {
  if (!prefs.deck) return data.cards;
  const id = Number(prefs.deck);
  return data.cards
    .filter((c) => c.fits.some((f) => f.deck_id === id))
    .map((c) => ({ ...c, fits: c.fits.filter((f) => f.deck_id === id) }));
}

function render() {
  const cards = visibleCards();
  const muted = data.decks.filter((d) => d.muted);
  const live = data.decks.filter((d) => !d.muted);
  if (prefs.deck && !live.some((d) => String(d.id) === String(prefs.deck))) prefs.deck = '';

  document.getElementById('new-cards-count').textContent = `${cards.length} of ${data.scanned.toLocaleString()} new cards fit`;
  document.getElementById('nc-bar').innerHTML = `
    <div class="seg" role="group" aria-label="New in the last">${WINDOWS.map(([d, label]) =>
      `<button type="button" class="seg-btn ${Number(prefs.days) === d ? 'active' : ''}" data-days="${d}">${label}</button>`).join('')}</div>
    <select class="filter-select" id="nc-deck" aria-label="Only for this deck">
      <option value="">All decks</option>
      ${live.map((d) => `<option value="${d.id}" ${String(prefs.deck) === String(d.id) ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}
    </select>
    ${muted.length ? `<details class="nc-muted"><summary>${muted.length} muted ${muted.length === 1 ? 'deck' : 'decks'}</summary>
      ${muted.map((d) => `<span class="nc-muted-deck">${esc(d.name)} <button type="button" class="link-btn" data-action="unmute" data-deck="${d.id}">Suggest again</button></span>`).join('')}
    </details>` : ''}`;

  const sets = (data.sets || []).filter((s) => s.new_cards > 0 || s.release_date >= data.since);
  document.getElementById('nc-sets').innerHTML = sets.length ? `<span class="nc-sets-label">Sets</span>${sets.slice(0, 10).map((s) => {
    const upcoming = s.release_date && s.release_date > today();
    return `<span class="nc-set ${upcoming ? 'is-preview' : ''}" title="${esc(s.name)} · ${esc(s.release_date || '')}">${esc(s.name)}${upcoming ? ' <em>preview</em>' : ''}</span>`;
  }).join('')}` : '';

  const list = document.getElementById('nc-list');
  if (!data.decks.length) {
    list.innerHTML = '<div class="grid-message"><i class="ph ph-stack"></i><h3>No decks yet</h3><p>Build a deck and new cards that suit it show up here after each card data sync.</p></div>';
    return;
  }
  if (!cards.length) {
    list.innerHTML = `<div class="grid-message"><i class="ph ph-sparkle"></i><h3>Nothing new fits</h3><p>None of the ${data.scanned.toLocaleString()} cards added in the last ${esc(WINDOWS.find(([d]) => d === Number(prefs.days))?.[1] || `${prefs.days} days`)} share a tribe, keyword or theme with ${prefs.deck ? 'this deck' : 'your decks'}. Try a longer window.</p></div>`;
    return;
  }
  list.innerHTML = cards.map(cardHtml).join('');
}

const today = () => new Date().toISOString().slice(0, 10);

function cardHtml(card) {
  const fresh = seenBefore && String(card.first_seen_at) > seenBefore;
  return `
    <article class="nc-card" data-name="${esc(card.name)}">
      <button type="button" class="nc-thumb" data-action="detail" data-card="${card.card_id}" aria-label="Show ${esc(card.name)}">${card.image_url ? `<img src="${esc(small(card.image_url))}" alt="" loading="lazy">` : ''}</button>
      <div class="nc-main">
        <div class="nc-head">
          ${fresh ? '<span class="nc-dot" title="New since you last looked"></span>' : ''}
          <button type="button" class="link-btn nc-name" data-action="detail" data-card="${card.card_id}">${esc(card.name)}</button>
          ${card.mana_cost ? `<span class="nc-cost">${formatMana(card.mana_cost)}</span>` : ''}
          <span class="nc-price">${card.price != null ? money(card.price) : ''}</span>
          <button type="button" class="btn btn-ghost btn-sm nc-dismiss" data-action="dismiss" title="Stop suggesting this card"><i class="ph ph-x"></i><span class="btn-text">Dismiss</span></button>
        </div>
        <div class="nc-sub">
          <span>${esc(card.type_line || '')}</span>
          <span class="nc-set-name">${esc(card.set_name || String(card.set_code || '').toUpperCase())}</span>
          ${card.preview ? `<span class="nc-preview" title="Previewed; releases ${esc(card.release_date)}">preview · out ${esc(card.release_date)}</span>` : ''}
        </div>
      </div>
      ${fitsHtml(card)}
    </article>`;
}

const SHOWN_FITS = 3;
const opened = new Set(); // cards whose other decks are unfolded, so adding to one doesn't fold them

function fitsHtml(card) {
  const list = (fits) => `<ul class="nc-fits">${fits.map(fitHtml).join('')}</ul>`;
  const rest = card.fits.slice(SHOWN_FITS);
  if (rest.length < 2) return `<div class="nc-body">${list(card.fits)}</div>`;
  return `<div class="nc-body">${list(card.fits.slice(0, SHOWN_FITS))}
      <details class="nc-more" ${opened.has(card.name) ? 'open' : ''}><summary>${rest.length} more decks</summary>${list(rest)}</details>
    </div>`;
}

function fitHtml(fit) {
  return `
    <li class="nc-fit" data-deck="${fit.deck_id}">
      <div class="nc-fit-main">
        <span class="nc-deck" title="${esc(fit.summary)}">fits <strong>${esc(fit.deck_name)}</strong>${tribeNote(fit)}</span>
        <span class="nc-reasons">${fit.reasons.map((r) => `<span class="nc-reason" data-kind="${esc(r.kind)}">${esc(r.label)}</span>`).join('')}</span>
      </div>
      <span class="nc-actions">
        <button type="button" class="btn btn-secondary btn-sm" data-action="add" data-board="maybeboard" title="Add to ${esc(fit.deck_name)}'s maybeboard">Maybe<span class="nc-long">board</span></button>
        <button type="button" class="btn btn-ghost btn-sm" data-action="add" data-board="mainboard" title="Add to ${esc(fit.deck_name)}; it then shows on your shopping list">Add<span class="nc-long"> to deck</span></button>
        <button type="button" class="btn btn-ghost btn-sm nc-mute" data-action="mute" title="Don't suggest cards for ${esc(fit.deck_name)}" aria-label="Don't suggest cards for ${esc(fit.deck_name)}"><i class="ph ph-bell-slash"></i></button>
      </span>
    </li>`;
}

function tribeNote(fit) {
  const tribe = fit.summary.match(/\(tribal [^)]+\)$/);
  return tribe ? ` <span class="muted">${esc(tribe[0])}</span>` : '';
}

async function onBarClick(e) {
  const days = e.target.closest('[data-days]');
  if (days) {
    prefs.days = Number(days.dataset.days);
    savePrefs();
    await load();
    return;
  }
  const unmute = e.target.closest('[data-action="unmute"]');
  if (unmute) {
    await api.muteNewCardDeck(Number(unmute.dataset.deck), false);
    showToast('Suggestions are back on for that deck', 'success');
    await load();
  }
}

function onBarChange(e) {
  if (e.target.id !== 'nc-deck') return;
  prefs.deck = e.target.value;
  savePrefs();
  render();
}

function onListToggle(e) {
  const name = e.target.closest('[data-name]')?.dataset.name;
  if (name) opened[e.target.open ? 'add' : 'delete'](name);
}

async function onListClick(e) {
  const target = e.target.closest('[data-action]');
  if (!target) return;
  const action = target.dataset.action;
  if (action === 'detail') {
    showCardDetail(Number(target.dataset.card));
    return;
  }
  const name = target.closest('[data-name]')?.dataset.name;
  const deckId = Number(target.closest('[data-deck]')?.dataset.deck);
  const deckName = data.decks.find((d) => d.id === deckId)?.name || 'the deck';
  target.disabled = true;
  try {
    if (action === 'add') {
      const board = target.dataset.board;
      await api.addNewCardToDeck(deckId, name, board);
      showToast(`Added ${name} to ${deckName}${board === 'maybeboard' ? '\'s maybeboard' : ''}`, 'success');
      window.dispatchEvent(new CustomEvent('card-ownership-changed')); // the shopping list may change
      data.cards = data.cards.map((c) => (c.name === name ? { ...c, fits: c.fits.filter((f) => f.deck_id !== deckId) } : c)).filter((c) => c.fits.length);
      render();
    } else if (action === 'dismiss') {
      await api.dismissNewCard(name);
      data.cards = data.cards.filter((c) => c.name !== name);
      render();
      showToast(`Won't suggest ${name} again`, 'info');
    } else if (action === 'mute') {
      await api.muteNewCardDeck(deckId, true);
      showToast(`No more suggestions for ${deckName}`, 'info');
      await load();
    }
  } catch (error) {
    target.disabled = false;
    showToast(error.message, 'error');
  }
}

// ---- Settings ---------------------------------------------------------------------------------

async function renderSettings() {
  const el = document.getElementById('new-card-watch-settings');
  if (!el) return;
  try {
    settings = await api.getNewCardSettings();
  } catch {
    return;
  }
  const row = (id, title, desc, checked, disabled = false) => `
    <div class="setting-row">
      <div class="setting-row-text">
        <div class="setting-row-title">${title}</div>
        <div class="setting-row-desc">${desc}</div>
      </div>
      <label class="toggle-switch">
        <input type="checkbox" data-watch="${id}" ${checked ? 'checked' : ''} ${disabled ? 'disabled' : ''} />
        <span class="toggle-slider"></span>
      </label>
    </div>`;
  el.innerHTML = [
    row('enabled', 'New cards for your decks', 'After each card data sync, suggest new cards (and previews of upcoming sets) that share a tribe, keyword or theme with your decks. Adds a New cards page with a count in the menu.', settings.enabled),
    row('notify', 'Alert me about new cards', settings.canNotify
      ? 'Send an alert like "12 new cards may fit your decks" to your notification channels when a sync brings some.'
      : 'Needs a notification channel: add one in Settings → Notifications.', settings.notify, !settings.canNotify || !settings.enabled),
  ].join('');
}

async function onSettingsChange(e) {
  const key = e.target.dataset.watch;
  if (!key) return;
  try {
    settings = await api.saveNewCardSettings({ [key]: e.target.checked });
    await renderSettings();
    await updateBadge();
    showToast('Saved', 'success');
  } catch (error) {
    e.target.checked = !e.target.checked;
    showToast(`Couldn't save: ${error.message}`, 'error');
  }
}
