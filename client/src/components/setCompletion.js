/**
 * The Sets page (/sets, /sets/:code): completion progress for every set, and a set's card grid
 * with owned cards in full color and missing ones dimmed, the cost to complete it, and "add
 * missing to shopping list".
 */
import { currencySymbol } from '../utils/priceSource.js';
import exchangeApi from '../services/exchangeApi.js';
import { showToast } from '../utils/ui.js';
import { RARITIES, pickMissing } from '../../../shared/exchange.js';
import { esc, formDialog } from './lendDialog.js';
import { money, plural, small } from './exchange.js';
import { showCardDetail } from './cardDetail.js';

const PREFS_KEY = 'sets:prefs';
const prefs = {
  scope: 'main', finish: 'any', match: 'printing', // counting options (server side)
  owned: 'some', sort: 'release', query: '', type: '', // overview filters
  show: 'all', rarity: '', // detail filters
  ...JSON.parse(localStorage.getItem(PREFS_KEY) || '{}'),
};
const savePrefs = () => {
  const { query, ...keep } = prefs;
  localStorage.setItem(PREFS_KEY, JSON.stringify(keep));
};
const options = () => ({ scope: prefs.scope, finish: prefs.finish, match: prefs.match });
const RARITY_LABEL = { common: 'C', uncommon: 'U', rare: 'R', mythic: 'M', special: 'S', bonus: 'B' };

let overview = null;
let overviewKey = '';

const codeFromUrl = () => window.location.pathname.match(/^\/sets\/([^/]+)/)?.[1] || null;

async function show() {
  const page = document.getElementById('sets-page');
  const code = codeFromUrl();
  // A fresh root each time, so no click handler outlives the view it was made for
  page.innerHTML = '<div class="sc-root"></div>';
  const root = page.querySelector('.sc-root');
  root.innerHTML = '<div class="ex-loading"><i class="ph ph-circle-notch"></i></div>';
  try {
    if (code) await renderSet(root, decodeURIComponent(code));
    else await renderOverview(root);
  } catch (err) {
    root.innerHTML = `<div class="grid-message"><i class="ph ph-warning"></i><h3>Couldn't load sets</h3><p>${esc(err.message)}</p></div>`;
  }
}

export function setupSetCompletion() {
  window.addEventListener('page:sets', show);
  window.addEventListener('card-ownership-changed', () => { overviewKey = ''; });
}

function optionsBar() {
  const seg = (name, choices, label) => `
    <div class="seg" role="group" aria-label="${label}">${choices.map(([v, l, title]) => `<button type="button" class="seg-btn ${prefs[name] === v ? 'active' : ''}" data-opt="${name}" data-value="${v}" title="${esc(title)}">${l}</button>`).join('')}</div>`;
  return `
    <div class="ex-toolbar sc-options">
      ${seg('scope', [['main', 'Main set', 'Collector numbers 1 to the set\'s base size'], ['all', 'Every variant', 'Showcase, borderless, extended art and other numbers in the set']], 'Which cards count')}
      ${seg('finish', [['any', 'Any finish', 'Nonfoil or foil copies count'], ['nonfoil', 'Nonfoil', 'Only nonfoil copies count'], ['foil', 'Foil', 'Only foil or etched copies count']], 'Finish')}
      ${seg('match', [['printing', "This set's printing", 'Only a copy from this set counts'], ['card', 'Any printing', 'Owning the card from any set counts']], 'What counts as owned')}
    </div>`;
}

function bar(owned, total) {
  const pct = total ? (owned / total) * 100 : 0;
  return `<span class="sc-bar" role="progressbar" aria-valuemin="0" aria-valuemax="${total}" aria-valuenow="${owned}"><span style="width:${pct.toFixed(1)}%"></span></span>`;
}

function wireOptions(root, rerender) {
  root.querySelector('.sc-options').addEventListener('click', (e) => {
    const b = e.target.closest('[data-opt]');
    if (!b) return;
    prefs[b.dataset.opt] = b.dataset.value;
    savePrefs();
    rerender();
  });
}

// ---------------------------------------------------------------------------
// Every set
// ---------------------------------------------------------------------------

async function renderOverview(root) {
  const key = JSON.stringify(options());
  if (!overview || key !== overviewKey) {
    overview = await exchangeApi.sets(options());
    overviewKey = key;
  }
  const q = prefs.query.trim().toLowerCase();
  const types = [...new Set(overview.sets.map((s) => s.type).filter(Boolean))].sort();
  let sets = overview.sets.filter((s) => (prefs.owned === 'all' || s.owned > 0 || (prefs.owned === 'some' && s.copies > 0))
    && (prefs.owned !== 'complete' || s.owned === s.total)
    && (!prefs.type || s.type === prefs.type)
    && (!q || s.name.toLowerCase().includes(q) || s.code.toLowerCase() === q));
  const sorts = {
    release: (a, b) => String(b.release_date || '').localeCompare(String(a.release_date || '')),
    percent: (a, b) => b.owned / b.total - a.owned / a.total,
    owned: (a, b) => b.owned - a.owned,
    value: (a, b) => b.value - a.value,
    name: (a, b) => a.name.localeCompare(b.name),
  };
  sets = [...sets].sort((a, b) => (sorts[prefs.sort] || sorts.release)(a, b) || a.name.localeCompare(b.name));
  const started = overview.sets.filter((s) => s.owned > 0).length;
  const complete = overview.sets.filter((s) => s.owned && s.owned === s.total).length;

  root.innerHTML = `
    <div class="page-header">
      <h2>Sets</h2>
      <span class="page-header-meta">${plural(started, 'set')} started · ${complete} complete</span>
    </div>
    ${optionsBar()}
    <div class="ex-toolbar">
      <input type="search" class="ex-search" placeholder="Find a set" value="${esc(prefs.query)}" aria-label="Find a set">
      <select data-pref="owned" aria-label="Which sets">
        <option value="some" ${prefs.owned === 'some' ? 'selected' : ''}>Sets I have cards from</option>
        <option value="complete" ${prefs.owned === 'complete' ? 'selected' : ''}>Completed sets</option>
        <option value="all" ${prefs.owned === 'all' ? 'selected' : ''}>Every set</option>
      </select>
      <select data-pref="type" aria-label="Set type"><option value="">Every type</option>${types.map((t) => `<option value="${esc(t)}" ${prefs.type === t ? 'selected' : ''}>${esc(t.replace(/_/g, ' '))}</option>`).join('')}</select>
      <select data-pref="sort" aria-label="Sort">
        ${[['release', 'Newest'], ['percent', 'Most complete'], ['owned', 'Most cards'], ['value', 'Value'], ['name', 'Name']].map(([v, l]) => `<option value="${v}" ${prefs.sort === v ? 'selected' : ''}>${l}</option>`).join('')}
      </select>
    </div>
    ${sets.length ? `<ul class="sc-sets">${sets.map((s) => `
      <li><a class="sc-set" href="/sets/${encodeURIComponent(s.code)}" data-nav>
        <span class="sc-set-code" aria-hidden="true">${esc(s.code)}</span>
        <span class="sc-set-name"><strong>${esc(s.name)}</strong> <span class="muted">${esc(String(s.release_date || '').slice(0, 4))} · ${esc(String(s.type || '').replace(/_/g, ' '))}</span></span>
        <span class="sc-set-count">${s.owned}/${s.total} <span class="muted">${s.percent}%</span></span>
        ${bar(s.owned, s.total)}
        <span class="sc-rarities">${RARITIES.filter((r) => s.byRarity[r]).map((r) => `<span class="sc-rarity" data-rarity="${r}" title="${r}: ${s.byRarity[r].owned} of ${s.byRarity[r].total}">${RARITY_LABEL[r]} ${s.byRarity[r].owned}/${s.byRarity[r].total}</span>`).join('')}</span>
        <span class="sc-set-value">${s.value ? money(s.value) : ''}</span>
      </a></li>`).join('')}</ul>` : `<div class="grid-message"><i class="ph ph-books"></i><h3>No sets match</h3><p>${prefs.owned !== 'all' ? 'Try "Every set" to see sets you haven\'t started.' : ''}</p></div>`}
    <p class="muted sc-timing">Counted ${overview.sets.length} sets in ${overview.ms} ms.</p>`;

  wireOptions(root, () => renderOverview(root));
  const search = root.querySelector('.ex-search');
  search.addEventListener('input', () => {
    prefs.query = search.value;
    clearTimeout(search._t);
    search._t = setTimeout(() => renderOverview(root).then(() => {
      const s = root.querySelector('.ex-search');
      s.focus();
      s.setSelectionRange(s.value.length, s.value.length);
    }), 200);
  });
  root.querySelectorAll('[data-pref]').forEach((el) => el.addEventListener('change', () => {
    prefs[el.dataset.pref] = el.value;
    savePrefs();
    renderOverview(root);
  }));
  root.querySelector('.sc-sets')?.addEventListener('click', (e) => {
    const a = e.target.closest('[data-nav]');
    if (!a || e.metaKey || e.ctrlKey) return;
    e.preventDefault();
    window.dispatchEvent(new CustomEvent('navigate', { detail: { path: a.getAttribute('href') } }));
  });
}

// ---------------------------------------------------------------------------
// One set
// ---------------------------------------------------------------------------

async function renderSet(root, code) {
  const data = await exchangeApi.set(code, options());
  const { set, slots, summary } = data;
  document.title = `${set.name} · Deck Lotus`;
  const shown = slots.filter((s) => (prefs.show === 'all' || (prefs.show === 'owned' ? s.owned : !s.owned)) && (!prefs.rarity || s.rarity === prefs.rarity));
  const top = summary.mostValuableMissing;

  root.innerHTML = `
    <div class="page-header">
      <a href="/sets" class="icon-btn" data-nav title="All sets" aria-label="All sets"><i class="ph ph-arrow-left"></i></a>
      <h2>${esc(set.name)}</h2>
      <span class="page-header-meta">${esc(set.code)} · ${esc(set.release_date || '')}</span>
    </div>
    ${optionsBar()}
    <div class="sc-stats">
      <div class="sc-stat sc-stat-wide"><span class="sc-stat-label">Complete</span><strong>${summary.owned}/${summary.total}</strong> <span class="muted">${summary.percent}%</span>${bar(summary.owned, summary.total)}</div>
      <div class="sc-stat"><span class="sc-stat-label">Your cards from this set</span><strong>${money(summary.value)}</strong></div>
      <div class="sc-stat"><span class="sc-stat-label">Cost to complete</span><strong>${money(summary.costToComplete)}</strong>${summary.unpriced ? ` <span class="muted">+ ${summary.unpriced} unpriced</span>` : ''}<span class="muted sc-stat-note">cheapest provider${prefs.match === 'card' ? ', any printing' : ''}</span></div>
      <div class="sc-stat"><span class="sc-stat-label">Most valuable missing</span>${top ? `<button type="button" class="link-btn" data-card="${top.card_id}">${esc(top.name)}</button> <span class="muted">${money(top.price)}</span>` : '<span class="muted">—</span>'}</div>
    </div>
    <div class="sc-rarity-row">${RARITIES.filter((r) => summary.byRarity[r]).map((r) => {
      const v = summary.byRarity[r];
      return `<button type="button" class="sc-rarity-card ${prefs.rarity === r ? 'active' : ''}" data-rarity-filter="${r}">
        <span class="sc-rarity" data-rarity="${r}">${r}</span> <strong>${v.owned}/${v.total}</strong>${bar(v.owned, v.total)}</button>`;
    }).join('')}</div>
    <div class="ex-toolbar">
      <div class="seg" role="group" aria-label="Show">${[['all', 'All'], ['owned', 'Owned'], ['missing', 'Missing']].map(([v, l]) => `<button type="button" class="seg-btn ${prefs.show === v ? 'active' : ''}" data-show="${v}">${l}</button>`).join('')}</div>
      <span class="page-header-meta">${plural(shown.length, 'card')}</span>
      <button type="button" class="btn btn-primary btn-sm sc-shop-btn" data-act="shop" ${summary.missing ? '' : 'disabled'}><i class="ph ph-shopping-cart-simple"></i> Add missing to shopping list</button>
    </div>
    <div class="sc-grid">${shown.map((s) => `
      <button type="button" class="sc-card ${s.owned ? 'is-owned' : 'is-missing'}" data-card="${s.card_id}" title="${esc(s.name)} #${esc(s.collector_number)}${s.owned ? ` · ${s.copies || s.card_copies} owned` : s.price != null ? ` · ${money(s.price)}` : ''}">
        ${s.image_url ? `<img src="${esc(small(s.image_url))}" alt="${esc(s.name)}" loading="lazy" decoding="async">` : `<span class="inv-noimg">${esc(s.name)}</span>`}
        <span class="sc-card-num">#${esc(s.collector_number)}</span>
        ${s.owned ? `<span class="sc-card-own"><i class="ph-fill ph-check-circle"></i></span>` : s.price != null ? `<span class="sc-card-price">${money(s.price)}</span>` : ''}
      </button>`).join('') || '<p class="muted ex-empty">Nothing to show with these filters.</p>'}</div>`;

  const rerender = () => show();
  wireOptions(root, rerender);
  root.addEventListener('click', onSetClick);
  function onSetClick(e) {
    const nav = e.target.closest('[data-nav]');
    if (nav) {
      if (e.metaKey || e.ctrlKey) return;
      e.preventDefault();
      root.removeEventListener('click', onSetClick);
      window.dispatchEvent(new CustomEvent('navigate', { detail: { path: nav.getAttribute('href') } }));
      return;
    }
    const card = e.target.closest('[data-card]');
    if (card) return showCardDetail(Number(card.dataset.card));
    const showBtn = e.target.closest('[data-show]');
    const rarity = e.target.closest('[data-rarity-filter]');
    if (showBtn || rarity) {
      if (showBtn) prefs.show = showBtn.dataset.show;
      if (rarity) prefs.rarity = prefs.rarity === rarity.dataset.rarityFilter ? '' : rarity.dataset.rarityFilter;
      savePrefs();
      root.removeEventListener('click', onSetClick);
      rerender();
      return;
    }
    if (e.target.closest('[data-act="shop"]')) addToShopping(set, slots);
  }
}

async function addToShopping(set, slots) {
  const missing = slots.filter((s) => !s.owned);
  const present = RARITIES.filter((r) => missing.some((s) => s.rarity === r));
  const result = await formDialog({
    title: 'Add missing cards to shopping',
    className: 'modal-md',
    body: `
      <p class="ex-hint">Your shopping list is built from your decks, so the cards go into a deck called "${esc(set.name)} · set completion" (made if needed). It shows on the Shopping page and in the binder planner like any other deck. Shopping counts a card you own in any printing as owned.</p>
      <fieldset class="ex-field ex-field-wide"><legend>Rarities</legend>
        <div class="sc-rarity-picks">${present.map((r) => `<label class="ex-inline"><input type="checkbox" name="r_${r}" checked> ${r} <span class="muted">(${missing.filter((s) => s.rarity === r).length})</span></label>`).join('')}</div>
      </fieldset>
      <label class="ex-field"><span>Only cards under ${currencySymbol()} each <em class="muted">optional</em></span><input type="number" name="maxPrice" min="0" step="0.5" placeholder="Any price"></label>
      <p class="sc-preview muted"></p>`,
    submitText: 'Add to shopping',
    onOpen(form) {
      const read = () => {
        const v = Object.fromEntries(new FormData(form).entries());
        return { rarities: present.filter((r) => v[`r_${r}`]), maxPrice: v.maxPrice === '' ? null : Number(v.maxPrice) };
      };
      const preview = () => {
        const picked = pickMissing(slots, read());
        form.querySelector('.sc-preview').textContent = `${plural(picked.length, 'card')}, ${money(picked.reduce((n, s) => n + (s.price || 0), 0))}`;
      };
      form.addEventListener('input', preview);
      preview();
      form._onSubmit = () => {
        const f = read();
        if (!f.rarities.length) throw new Error('Pick at least one rarity');
        return exchangeApi.addMissingToShopping(set.code, { ...options(), ...f });
      };
    },
  });
  if (!result) return;
  if (!result.deck) return showToast('No missing cards match those filters', 'info');
  showToast(`${plural(result.added, 'card')} added to "${result.deck.name}"${result.skipped ? ` (${result.skipped} already there)` : ''}`, 'success', 4000);
}
