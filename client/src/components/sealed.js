// Sealed product page (Collection → Sealed): your lots with value, cost and gain; browsing the
// MTGJSON catalog; a product drawer with contents, decklists and booster EV; opening products
// into your collection and decks; and the log of what you opened against what it was worth.
import { esc } from '../utils/escape.js';
import sealedApi from '../services/sealedApi.js';
import { showToast, confirmDialog, debounce } from '../utils/ui.js';
import { showCardDetail } from './cardDetail.js';
import { currencySymbol, currentSource } from '../utils/priceSource.js';
import { CURRENCY_SYMBOLS, formatMoneyIn } from '../../../shared/currency.js';
import { costOf } from '../../../shared/copies.js';
import { PRODUCT_KINDS, categoryLabel, subtypeLabel, lotGain } from '../../../shared/sealed.js';
import * as wants from '../services/wantsStore.js';

const money = (v) => (v == null ? '—' : `${currencySymbol()}${Number(v).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const priceName = () => (currentSource().currency === 'EUR' ? 'Cardmarket trend' : 'Card Kingdom retail');
/** What a lot cost, marked when it was converted. */
const lotCost = (l) => (costOf(l) == null ? `<span class="muted">${l.purchase_price == null ? '—' : formatMoneyIn(l.currency, l.purchase_price * l.quantity)}</span>`
  : l.currency === currentSource().currency ? money(costOf(l) * l.quantity)
    : `<span title="${formatMoneyIn(l.currency, l.purchase_price * l.quantity)}, converted at today's exchange rate">≈ ${money(costOf(l) * l.quantity)}</span>`);
const signed = (v) => (v == null ? '—' : `${v >= 0 ? '+' : '−'}${money(Math.abs(v))}`);
const pct = (v) => (v == null ? '' : `${v >= 0 ? '+' : '−'}${Math.abs(v * 100).toFixed(0)}%`);
const gainClass = (v) => (v == null ? '' : v >= 0 ? 'is-up' : 'is-down');
const today = () => new Date().toISOString().slice(0, 10);

const KIND_ICONS = {
  booster_box: 'ph-package', booster_pack: 'ph-cards', commander: 'ph-crown-simple', deck: 'ph-stack',
  secret_lair: 'ph-diamond', bundle: 'ph-gift', case: 'ph-archive-box', other: 'ph-cube',
};
const thumb = (p, size = '') => `<span class="sealed-thumb ${size}">${p.image_url ? `<img src="${esc(p.image_url)}" alt="" loading="lazy" data-on-error="remove">` : ''}<i class="ph ${KIND_ICONS[p.kind] || 'ph-cube'}"></i></span>`;

const OWNED_SORTS = [
  ['value', 'Value'],
  ['gain', 'Gain'],
  ['gain_pct', 'Gain %'],
  ['cost', 'Cost'],
  ['name', 'Name'],
  ['acquired', 'Acquired'],
];

const state = {
  tab: 'owned',
  owned: null,
  ownedSort: localStorage.getItem('sealedSort') || 'value',
  ownedQuery: '',
  browse: { q: '', set: '', kind: '', sort: 'release', offset: 0 },
  browseResult: null,
  sets: null,
  openings: null,
  status: null,
  product: null,
  evMin: 0,
};

let page;

export function setupSealed() {
  page = document.getElementById('sealed-page');
  if (!page) return;
  page.innerHTML = `
    <div class="page-header inv-header">
      <div class="seg collection-switch" role="tablist" aria-label="Collection">
        <a href="/inventory" class="seg-btn" data-nav="/inventory">Cards</a>
        <a href="/sealed" class="seg-btn active" aria-current="page">Sealed</a>
      </div>
      <h2>Sealed</h2>
      <div class="page-header-actions">
        <button type="button" class="btn btn-primary" data-action="browse"><i class="ph ph-plus btn-icon"></i><span class="btn-text">Add product</span></button>
      </div>
    </div>
    <div id="sealed-status"></div>
    <div id="sealed-stats" class="inv-stats"></div>
    <div class="seg sealed-tabs" role="tablist">
      <button type="button" class="seg-btn" data-tab="owned">My sealed</button>
      <button type="button" class="seg-btn" data-tab="browse">Browse products</button>
      <button type="button" class="seg-btn" data-tab="opened">Opened</button>
    </div>
    <div id="sealed-body"></div>`;

  page.addEventListener('click', onPageClick);
  page.addEventListener('input', debounce(onPageInput, 250));
  page.addEventListener('change', onPageChange);
  window.addEventListener('page:sealed', () => load());

  // The Cards | Sealed switch on the Inventory page
  document.querySelector('[data-sealed-link]')?.addEventListener('click', (e) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    window.dispatchEvent(new CustomEvent('navigate', { detail: { path: '/sealed' } }));
  });

  // Settings → Features: count sealed in the collection value (per user, off by default)
  const toggle = document.getElementById('feature-sealed-value');
  if (toggle) {
    window.addEventListener('page:settings', async () => {
      try {
        toggle.checked = !!(await sealedApi.summary()).include_in_value;
      } catch { /* leave it */ }
    });
    toggle.addEventListener('change', async () => {
      try {
        await sealedApi.setInclude(toggle.checked);
        showToast(toggle.checked ? 'Sealed product now counts towards your collection value' : 'Sealed product no longer counts towards your collection value');
      } catch (err) {
        toggle.checked = !toggle.checked;
        showToast(err.message, 'error');
      }
    });
  }
}

async function load() {
  renderTabs();
  try {
    if (!state.status) state.status = await sealedApi.status();
    renderStatus();
    if (state.tab === 'owned' || !state.owned) state.owned = await sealedApi.owned();
    renderStats();
    await renderTab();
  } catch (e) {
    document.getElementById('sealed-body').innerHTML = `<p class="muted">Couldn't load sealed products: ${esc(e.message)}</p>`;
  }
}

function renderStatus() {
  const el = document.getElementById('sealed-status');
  el.innerHTML = state.status?.products ? '' : `<div class="sealed-note"><i class="ph ph-info"></i> Sealed product data arrives with the next card data sync (Settings → Card data). Until then there's nothing to browse.</div>`;
}

function renderTabs() {
  page.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('active', b.dataset.tab === state.tab));
}

function renderStats() {
  const t = state.owned?.totals;
  if (!t) return;
  const tile = (label, value, sub = '', cls = '') => `<div class="inv-stat ${cls}"><span class="inv-stat-label">${label}</span><span class="inv-stat-value">${value}</span>${sub ? `<span class="inv-stat-sub">${sub}</span>` : ''}</div>`;
  document.getElementById('sealed-stats').innerHTML = `
    ${tile('Items', t.items.toLocaleString(), `${state.owned.lots.length} ${state.owned.lots.length === 1 ? 'lot' : 'lots'}`)}
    ${tile('Value', money(t.value), t.unpriced ? `${t.unpriced} without a price` : priceName())}
    ${tile('Cost', money(t.cost), t.uncosted ? `${t.uncosted} with no cost entered` : 'what you paid')}
    ${tile('Gain', signed(t.cost ? t.gain : null), t.cost ? pct(t.gainPct) : 'enter what you paid', `sealed-gain ${gainClass(t.cost ? t.gain : null)}`)}`;
}

async function renderTab() {
  const body = document.getElementById('sealed-body');
  if (state.tab === 'owned') renderOwned(body);
  else if (state.tab === 'browse') await renderBrowse(body);
  else await renderOpened(body);
}

// ---------------------------------------------------------------------------
// My sealed
// ---------------------------------------------------------------------------

function sortLots(lots) {
  const by = {
    value: (l) => -(l.unit_value ?? -1) * l.quantity,
    gain: (l) => -(lotGain(l)?.gain ?? -Infinity),
    gain_pct: (l) => -(lotGain(l)?.pct ?? -Infinity),
    cost: (l) => -(costOf(l) ?? -1) * l.quantity,
    acquired: (l) => -(Date.parse(l.acquired_at || l.created_at) || 0),
  }[state.ownedSort];
  const list = [...lots];
  if (by) list.sort((a, b) => by(a) - by(b) || a.name.localeCompare(b.name));
  else list.sort((a, b) => a.name.localeCompare(b.name));
  return list;
}

function renderOwned(body) {
  const lots = state.owned?.lots || [];
  if (!lots.length) {
    body.innerHTML = `<div class="grid-message"><i class="ph ph-package"></i><h3>No sealed product yet</h3><p>Add booster boxes, precons, Secret Lairs and the rest to track what they're worth.</p><button type="button" class="btn btn-primary" data-action="browse">Browse products</button></div>`;
    return;
  }
  const q = state.ownedQuery.toLowerCase();
  const shown = sortLots(lots.filter((l) => !q || `${l.name} ${l.set_code} ${l.set_name} ${l.location_note || ''} ${l.condition_note || ''}`.toLowerCase().includes(q)));
  body.innerHTML = `
    <div class="inv-bar sealed-bar">
      <div class="inv-search"><i class="ph ph-magnifying-glass"></i><input type="search" data-input="owned-q" value="${esc(state.ownedQuery)}" placeholder="Search your sealed product, set or location" aria-label="Search your sealed product"></div>
      <label class="inv-select"><span>Sort</span><select data-change="owned-sort">${OWNED_SORTS.map(([v, l]) => `<option value="${v}" ${v === state.ownedSort ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    </div>
    <div class="sealed-table" role="table">
      <div class="sealed-row sealed-head" role="row"><span>Product</span><span class="num">Qty</span><span class="num">Cost</span><span class="num">Value</span><span class="num">Gain</span><span></span></div>
      ${shown.map(lotRow).join('') || '<p class="muted">Nothing matches.</p>'}
    </div>`;
}

function lotRow(l) {
  const g = lotGain(l);
  const notes = [l.acquired_at && `bought ${l.acquired_at}`, l.condition_note, l.location_note && `in ${l.location_note}`].filter(Boolean).map(esc).join(' · ');
  return `<div class="sealed-row" role="row">
    <button type="button" class="sealed-prod" data-product="${esc(l.sealed_uuid)}">
      ${thumb(l)}
      <span class="sealed-prod-text"><span class="sealed-name">${esc(l.name)}</span>
      <span class="sealed-meta">${esc(l.set_code || '')} · ${esc(categoryLabel(l.category))}${notes ? ` · ${notes}` : ''}</span></span>
    </button>
    <span class="num" data-label="Qty">${l.quantity}</span>
    <span class="num" data-label="Cost">${lotCost(l)}</span>
    <span class="num" data-label="Value">${l.unit_value == null ? '<span class="muted">no price</span>' : `${money(l.unit_value * l.quantity)}${l.manual_value != null ? ' <i class="ph ph-pencil-simple muted" title="Your own value"></i>' : ''}`}${l.quantity > 1 && l.unit_value != null ? `<small>${money(l.unit_value)} each</small>` : ''}</span>
    <span class="num ${gainClass(g?.gain)}" data-label="Gain">${g ? `${signed(g.gain)}<small>${pct(g.pct)}</small>` : '<span class="muted">—</span>'}</span>
    <span class="sealed-actions">
      ${l.has_contents ? `<button type="button" class="btn btn-sm btn-secondary" data-open="${l.id}" title="Open it into your collection"><i class="ph ph-scissors"></i> Open</button>` : ''}
      <button type="button" class="btn btn-sm btn-ghost" data-edit="${l.id}" title="Edit" aria-label="Edit"><i class="ph ph-pencil-simple"></i></button>
    </span>
  </div>`;
}

// ---------------------------------------------------------------------------
// Browse
// ---------------------------------------------------------------------------

async function renderBrowse(body) {
  if (!state.sets) state.sets = (await sealedApi.sets()).sets;
  const b = state.browse;
  body.innerHTML = `
    <div class="inv-bar sealed-bar">
      <div class="inv-search"><i class="ph ph-magnifying-glass"></i><input type="search" data-input="browse-q" value="${esc(b.q)}" placeholder="Search products: duskmourn play box, wretched ranks, secret lair..." aria-label="Search sealed products" autofocus></div>
      <label class="inv-select"><span>Set</span><select data-change="browse-set"><option value="">All sets</option>${state.sets.map((s) => `<option value="${esc(s.code)}" ${s.code === b.set ? 'selected' : ''}>${esc(s.name)} (${s.products})</option>`).join('')}</select></label>
      <label class="inv-select"><span>Sort</span><select data-change="browse-sort">
        ${[['release', 'Newest'], ['price', 'Price, high'], ['price_asc', 'Price, low'], ['name', 'Name']].map(([v, l]) => `<option value="${v}" ${v === b.sort ? 'selected' : ''}>${l}</option>`).join('')}
      </select></label>
    </div>
    <div class="inv-facets sealed-kinds">${PRODUCT_KINDS.map((k) => `<button type="button" class="inv-chip" data-kind="${k.id}" aria-pressed="${b.kind === k.id}"><i class="ph ${KIND_ICONS[k.id]}"></i>${k.label}</button>`).join('')}</div>
    <div id="sealed-results" class="sealed-grid"><p class="muted">Loading…</p></div>`;
  await loadBrowse();
}

async function loadBrowse(append = false) {
  const b = state.browse;
  const res = await sealedApi.products({ q: b.q, set: b.set, kind: b.kind, sort: b.sort, offset: b.offset, limit: 60 });
  state.browseResult = append ? { ...res, products: [...state.browseResult.products, ...res.products] } : res;
  const el = document.getElementById('sealed-results');
  if (!el) return;
  const list = state.browseResult.products;
  el.innerHTML = list.length ? `${list.map(productCard).join('')}
    ${list.length < res.total ? `<button type="button" class="btn btn-secondary sealed-more" data-action="more">Show more (${(res.total - list.length).toLocaleString()} left)</button>` : ''}`
    : '<p class="muted">No products match.</p>';
}

function productCard(p) {
  return `<div class="sealed-card">
    <button type="button" class="sealed-card-main" data-product="${esc(p.uuid)}">
      ${thumb(p, 'is-large')}
      <span class="sealed-name">${esc(p.name)}</span>
      <span class="sealed-meta">${esc(p.set_code)} · ${esc(categoryLabel(p.category))}${subtypeLabel(p.subtype) ? ` · ${esc(subtypeLabel(p.subtype))}` : ''}${p.release_date ? ` · ${esc(p.release_date.slice(0, 4))}` : ''}</span>
    </button>
    <div class="sealed-card-foot">
      <span class="sealed-price">${money(p.price)}</span>
      ${p.owned ? `<span class="sealed-owned" title="You own this">×${p.owned}</span>` : ''}
      <button type="button" class="btn btn-sm btn-secondary" data-add="${esc(p.uuid)}" data-name="${esc(p.name)}" data-price="${p.price ?? ''}"><i class="ph ph-plus"></i> Add</button>
    </div>
  </div>`;
}

// ---------------------------------------------------------------------------
// Opened
// ---------------------------------------------------------------------------

async function renderOpened(body) {
  state.openings = (await sealedApi.openings()).openings;
  const list = state.openings;
  if (!list.length) {
    body.innerHTML = `<div class="grid-message"><i class="ph ph-scissors"></i><h3>Nothing opened yet</h3><p>Open a product from My sealed, and what came out is compared with what it cost and what it was expected to be worth.</p></div>`;
    return;
  }
  const logged = list.filter((o) => o.logged);
  const sum = (k) => logged.reduce((s, o) => s + (o[k] ?? 0), 0);
  body.innerHTML = `
    <p class="an-note">Expected value is an estimate from MTGJSON's booster sheets and today's card prices at the time you opened it. Precons are valued exactly from their decklists.${list.some((o) => o.converted) ? ' Amounts recorded in another currency are converted at today\'s exchange rate.' : ''}</p>
    ${logged.length ? `<div class="sealed-open-sum">Across ${logged.length} logged ${logged.length === 1 ? 'opening' : 'openings'}: paid <strong>${money(sum('cost'))}</strong>, expected <strong>${money(sum('expected_value'))}</strong>, pulled <strong>${money(sum('pulls_value'))}</strong> (worth <strong>${money(sum('current_value'))}</strong> today)</div>` : ''}
    <div class="sealed-table">
      <div class="sealed-row sealed-head sealed-open-row"><span>Opened</span><span class="num">Cost</span><span class="num">Expected</span><span class="num">Pulled</span><span class="num">Now</span><span></span></div>
      ${list.map((o) => {
        // A precon's pulls are its decklist, so "vs EV" only says something when they differ
        const raw = o.logged && o.expected_value != null ? o.pulls_value - o.expected_value : null;
        const delta = raw != null && Math.abs(raw) >= 0.01 ? raw : null;
        return `<div class="sealed-row sealed-open-row">
          <button type="button" class="sealed-prod" data-product="${esc(o.sealed_uuid)}">${thumb(o)}
            <span class="sealed-prod-text"><span class="sealed-name">${esc(o.product_name)}</span>
            <span class="sealed-meta">${esc(String(o.opened_at).slice(0, 10))}${o.logged ? ` · ${o.card_count} cards` : ' · pulls not logged'}${o.best.length ? ` · best: ${o.best.map((b) => `${esc(b.name)} ${money(b.price)}`).join(', ')}` : ''}${o.deck_id ? ` · <a href="/decks/${o.deck_id}" data-nav="/decks/${o.deck_id}">${esc(o.deck_name || 'deck')}</a>` : ''}</span></span>
          </button>
          <span class="num" data-label="Cost">${money(o.cost)}</span>
          <span class="num" data-label="Expected">${money(o.expected_value)}</span>
          <span class="num ${gainClass(delta)}" data-label="Pulled">${o.logged ? money(o.pulls_value) : '—'}${delta != null ? `<small>${signed(delta)} vs EV</small>` : ''}</span>
          <span class="num" data-label="Now">${o.logged ? money(o.current_value) : '—'}</span>
          <span class="sealed-actions"><button type="button" class="btn btn-sm btn-ghost" data-del-opening="${o.id}" title="Remove from the log (your cards stay)" aria-label="Remove from the log"><i class="ph ph-trash"></i></button></span>
        </div>`;
      }).join('')}
    </div>`;
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

function onPageClick(e) {
  const nav = e.target.closest('[data-nav]');
  if (nav) {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    window.dispatchEvent(new CustomEvent('navigate', { detail: { path: nav.dataset.nav } }));
    return;
  }
  const tab = e.target.closest('[data-tab]');
  if (tab) {
    state.tab = tab.dataset.tab;
    load();
    return;
  }
  if (e.target.closest('[data-action="browse"]')) {
    state.tab = 'browse';
    load();
    return;
  }
  if (e.target.closest('[data-action="more"]')) {
    state.browse.offset = state.browseResult.products.length;
    loadBrowse(true);
    return;
  }
  const kind = e.target.closest('[data-kind]');
  if (kind) {
    state.browse.kind = state.browse.kind === kind.dataset.kind ? '' : kind.dataset.kind;
    state.browse.offset = 0;
    page.querySelectorAll('[data-kind]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.kind === state.browse.kind));
    loadBrowse();
    return;
  }
  const add = e.target.closest('[data-add]');
  if (add) {
    lotDialog({ uuid: add.dataset.add, name: add.dataset.name, price: add.dataset.price ? Number(add.dataset.price) : null });
    return;
  }
  const open = e.target.closest('[data-open]');
  if (open) {
    openDialog(state.owned.lots.find((l) => l.id === Number(open.dataset.open)));
    return;
  }
  const edit = e.target.closest('[data-edit]');
  if (edit) {
    const lot = state.owned.lots.find((l) => l.id === Number(edit.dataset.edit));
    lotDialog({ uuid: lot.sealed_uuid, name: lot.name, price: lot.market_price }, lot);
    return;
  }
  const del = e.target.closest('[data-del-opening]');
  if (del) {
    confirmDialog({ title: 'Remove from the log?', message: 'The cards you added stay in your collection.', confirmText: 'Remove', danger: true }).then(async (ok) => {
      if (!ok) return;
      await sealedApi.deleteOpening(del.dataset.delOpening);
      load();
    });
    return;
  }
  const product = e.target.closest('[data-product]');
  if (product) openProduct(product.dataset.product);
}

function onPageInput(e) {
  const which = e.target.dataset.input;
  if (which === 'owned-q') {
    state.ownedQuery = e.target.value;
    const pos = e.target.selectionStart;
    renderOwned(document.getElementById('sealed-body'));
    const input = page.querySelector('[data-input="owned-q"]');
    input.focus();
    input.setSelectionRange(pos, pos);
  } else if (which === 'browse-q') {
    state.browse.q = e.target.value;
    state.browse.offset = 0;
    loadBrowse();
  }
}

function onPageChange(e) {
  const which = e.target.dataset.change;
  if (which === 'owned-sort') {
    state.ownedSort = e.target.value;
    localStorage.setItem('sealedSort', state.ownedSort);
    renderOwned(document.getElementById('sealed-body'));
  } else if (which === 'browse-set' || which === 'browse-sort') {
    state.browse[which === 'browse-set' ? 'set' : 'sort'] = e.target.value;
    state.browse.offset = 0;
    loadBrowse();
  }
}

async function refreshAfterChange() {
  state.owned = await sealedApi.owned();
  renderStats();
  if (state.tab === 'owned') renderOwned(document.getElementById('sealed-body'));
  else if (state.tab === 'browse') loadBrowse();
  else renderTab();
}

// ---------------------------------------------------------------------------
// Dialogs
// ---------------------------------------------------------------------------

function dialog(html, { wide = false, drawer = false } = {}) {
  const overlay = document.createElement('div');
  overlay.className = `modal${drawer ? ' drawer-mode drawer-wide' : ''}`;
  overlay.innerHTML = `<div class="modal-content ${wide ? '' : 'modal-sm'} sealed-dialog"><span class="modal-close" data-close>&times;</span>${html}</div>`;
  document.body.appendChild(overlay);
  const close = () => {
    overlay.remove();
    document.removeEventListener('keydown', onKey);
  };
  const onKey = (e) => {
    if (e.key === 'Escape' && document.body.lastElementChild === overlay) close();
  };
  document.addEventListener('keydown', onKey);
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay || e.target.closest('[data-close]')) close();
  });
  return { el: overlay, close };
}

/** Add a lot, or edit one. */
function lotDialog(product, lot = null) {
  const { el, close } = dialog(`
    <h2>${lot ? 'Edit' : 'Add'} ${esc(product.name)}</h2>
    <form class="sealed-form">
      <div class="sealed-form-grid">
        <label>Quantity<input name="quantity" type="number" min="1" max="10000" value="${lot?.quantity ?? 1}" required></label>
        <label>Price paid, each<input name="purchasePrice" type="number" min="0" step="0.01" value="${lot?.purchase_price ?? ''}" placeholder="unknown"></label>
        <label>Currency<select name="currency">${[...new Set(['USD', 'EUR', lot?.currency || currentSource().currency])].map((c) => `<option value="${c}" ${c === (lot?.currency || currentSource().currency) ? 'selected' : ''}>${CURRENCY_SYMBOLS[c] || c}</option>`).join('')}</select></label>
        <label>Acquired<input name="acquiredAt" type="date" value="${esc(lot ? lot.acquired_at || '' : today())}"></label>
        <label>Your own value, each<input name="manualValue" type="number" min="0" step="0.01" value="${lot?.manual_value ?? ''}" placeholder="${product.price != null ? `market ${money(product.price)}` : 'no market price'}"></label>
        <label class="span-2">Condition<input name="condition" maxlength="200" value="${esc(lot?.condition_note || '')}" placeholder="e.g. shrink torn, sealed case"></label>
        <label class="span-2">Location<input name="location" maxlength="200" value="${esc(lot?.location_note || '')}" placeholder="e.g. closet shelf"></label>
      </div>
      <p class="muted sealed-hint">${product.price != null ? `Market price ${money(product.price)} (${priceName()}).` : 'No market price for this one, so set your own value to count it.'}</p>
      <div class="modal-footer">
        ${lot ? '<button type="button" class="btn btn-sm btn-ghost btn-danger-text" data-act="delete"><i class="ph ph-trash"></i> Remove</button>' : ''}
        <button type="button" class="btn btn-sm btn-ghost" data-close>Cancel</button>
        ${lot ? '' : '<button type="button" class="btn btn-sm btn-secondary" data-act="order"><i class="ph ph-truck"></i> Add to ordered</button>'}
        <button type="submit" class="btn btn-sm btn-primary">${lot ? 'Save' : 'Add to sealed'}</button>
      </div>
    </form>`);
  const form = el.querySelector('form');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(form));
    const body = {
      quantity: Number(f.quantity),
      purchasePrice: f.purchasePrice === '' ? null : Number(f.purchasePrice),
      currency: f.currency,
      acquiredAt: f.acquiredAt || null,
      manualValue: f.manualValue === '' ? null : Number(f.manualValue),
      condition: f.condition,
      location: f.location,
    };
    try {
      if (lot) await sealedApi.updateLot(lot.id, body);
      else await sealedApi.addLot({ uuid: product.uuid, ...body });
      showToast(lot ? 'Saved' : `Added ${product.name}`);
      close();
      await refreshAfterChange();
      if (state.product?.product.uuid === product.uuid) openProduct(product.uuid);
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
  el.querySelector('[data-act="order"]')?.addEventListener('click', async () => {
    const f = Object.fromEntries(new FormData(form));
    const quantity = Math.max(1, Number(f.quantity) || 1);
    try {
      await wants.addSealedOrdered(product.uuid, { quantity });
      showToast(`Added ${product.name} to your incoming pile`);
      close();
      if (state.product?.product.uuid === product.uuid) openProduct(product.uuid);
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
  el.querySelector('[data-act="delete"]')?.addEventListener('click', async () => {
    if (!(await confirmDialog({ title: 'Remove this lot?', message: 'It leaves your sealed collection. Nothing is added to your cards.', confirmText: 'Remove', danger: true }))) return;
    await sealedApi.deleteLot(lot.id);
    close();
    await refreshAfterChange();
  });
  el.querySelector('input[name="purchasePrice"]').focus();
}

/** Open (or unpack) one item of a lot. */
async function openDialog(lot) {
  if (!lot) return;
  let mode = 'open';
  let choices = {};
  let preview;
  try {
    preview = await sealedApi.preview(lot.id, { mode, choices });
  } catch (err) {
    showToast(err.message, 'error');
    return;
  }
  const canUnpack = !!preview.canUnpack;

  const { el, close } = dialog('<div class="sealed-open"></div>', { wide: true });
  const root = el.querySelector('.sealed-open');
  let pulls = '';

  const render = () => {
    const p = preview;
    const deck = p.decks?.find((d) => d.found);
    root.innerHTML = `
      <h2>Open ${esc(lot.name)}</h2>
      ${canUnpack ? `<div class="seg sealed-mode"><button type="button" class="seg-btn ${mode === 'open' ? 'active' : ''}" data-mode="open">Open it</button><button type="button" class="seg-btn ${mode === 'unpack' ? 'active' : ''}" data-mode="unpack">Unpack into sealed items</button></div>` : ''}
      ${mode === 'unpack' ? `
        <p>One ${esc(lot.name)} leaves your sealed collection, and these join it, still sealed${lot.purchase_price != null ? ', with what you paid split between them by price' : ''}:</p>
        <ul class="sealed-list">${p.sealed.map((s) => `<li>${s.count} × ${esc(s.name)} <span class="muted">${money(s.price)}</span>${s.known ? '' : ' <span class="muted">(not in card data, skipped)</span>'}</li>`).join('')}</ul>
      ` : `
        ${(p.variables || []).map((v) => `<label class="sealed-choice">Which one did you get?<select data-variable="${esc(v.path)}">${v.options.map((o, i) => `<option value="${i}" ${Number(choices[v.path] || 0) === i ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select></label>`).join('')}
        <p>One ${esc(lot.name)} leaves your sealed collection${p.cardCount ? `, and <strong>${p.cardCount.toLocaleString()} cards</strong> worth about <strong>${money(p.value)}</strong> go into your collection` : ''}.</p>
        ${p.decks?.length ? `<p class="muted">${p.decks.map((d) => `${esc(d.name)}${d.found ? ` (${d.cards} cards)` : ' (no decklist in the card data)'}`).join(', ')}</p>` : ''}
        ${p.stillSealed?.length ? `<p class="muted">Stays sealed and joins your sealed collection: ${p.stillSealed.map((s) => `${s.count} × ${esc(s.name)}`).join(', ')}</p>` : ''}
        ${p.other?.length ? `<p class="muted">Also inside: ${p.other.map(esc).join(', ')}</p>` : ''}
        ${p.needsPulls ? `
          <label class="sealed-pulls">What did you pull? <span class="muted">One card per line, like <code>2 Lightning Bolt</code> or <code>Sheoldred (DMU) 107 *F*</code>. Cards are matched to ${esc(p.packs.map((x) => x.set).join(', '))} printings unless you name a set. Leave it empty to skip.</span>
            <textarea rows="8" data-pulls placeholder="1 The Wandering Rescuer&#10;1 Overlord of the Hauntwoods *F*&#10;3 Island">${esc(pulls)}</textarea>
          </label>
          ${p.pullCount ? `<p class="muted">${p.pullCount} pulled ${p.pullCount === 1 ? 'card' : 'cards'} recognised.</p>` : ''}
          ${p.unresolved?.length ? `<p class="sealed-warn"><i class="ph ph-warning"></i> Not found: ${p.unresolved.map(esc).join(', ')}</p>` : ''}
        ` : ''}
        ${deck ? `<label class="sealed-check"><input type="checkbox" data-create-deck ${/commander/i.test(deck.type || '') ? 'checked' : ''}> Also make a deck from the decklist <input type="text" data-deck-name value="${esc(deck.name)}" maxlength="100" aria-label="Deck name"></label>` : ''}
        ${p.cards?.length ? `<details class="sealed-preview-cards"><summary>Cards going into your collection</summary><ul>${p.cards.slice(0, 300).map((c) => `<li>${c.count} × ${esc(c.name || 'Unknown card')}${c.finish !== 'nonfoil' ? ` <span class="muted">${c.finish}</span>` : ''} <span class="muted">${esc(c.set_code || '')} ${money(c.price)}</span></li>`).join('')}</ul></details>` : ''}
      `}
      <div class="modal-footer">
        ${mode === 'open' && p.needsPulls ? '<button type="button" class="btn btn-ghost" data-act="check">Check list</button>' : ''}
        <button type="button" class="btn btn-ghost" data-close>Cancel</button>
        <button type="button" class="btn btn-primary" data-act="go">${mode === 'unpack' ? 'Unpack' : 'Open it'}</button>
      </div>`;
  };

  const refresh = async () => {
    pulls = root.querySelector('[data-pulls]')?.value ?? pulls;
    try {
      preview = await sealedApi.preview(lot.id, { mode, choices, pulls });
      render();
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  root.addEventListener('click', async (e) => {
    const m = e.target.closest('[data-mode]');
    if (m) {
      mode = m.dataset.mode;
      await refresh();
      return;
    }
    if (e.target.closest('[data-act="check"]')) {
      await refresh();
      return;
    }
    if (e.target.closest('[data-act="go"]')) {
      pulls = root.querySelector('[data-pulls]')?.value ?? pulls;
      const btn = e.target.closest('[data-act="go"]');
      btn.disabled = true;
      try {
        const res = await sealedApi.open(lot.id, {
          mode, choices, pulls,
          createDeck: !!root.querySelector('[data-create-deck]')?.checked,
          deckName: root.querySelector('[data-deck-name]')?.value,
        });
        close();
        if (res.mode === 'unpack') showToast(`Unpacked into ${res.unpacked.reduce((s, x) => s + x.count, 0)} sealed items`);
        else showToast(`Added ${res.added.toLocaleString()} cards to your collection${res.deck_id ? ' and made a deck' : ''}`);
        await refreshAfterChange();
        if (res.deck_id) {
          const go = await confirmDialog({ title: 'Deck created', message: 'Go to the new deck now?', confirmText: 'Open deck', icon: 'ph-stack' });
          if (go) {
            drawer?.close();
            window.dispatchEvent(new CustomEvent('navigate', { detail: { path: `/decks/${res.deck_id}` } }));
          }
        }
      } catch (err) {
        btn.disabled = false;
        showToast(err.message, 'error');
      }
    }
  });
  root.addEventListener('change', async (e) => {
    if (e.target.dataset.variable != null) {
      choices = { ...choices, [e.target.dataset.variable]: Number(e.target.value) };
      await refresh();
    }
  });
  render();
}

// ---------------------------------------------------------------------------
// Product drawer
// ---------------------------------------------------------------------------

let drawer = null;

async function openProduct(uuid) {
  let data;
  try {
    data = await sealedApi.product(uuid, { min: state.evMin });
  } catch (err) {
    showToast(err.message, 'error');
    return;
  }
  state.product = data;
  if (!drawer || !document.body.contains(drawer.el)) {
    drawer = dialog('<div class="sealed-detail"></div>', { wide: true, drawer: true });
    drawer.el.querySelector('.sealed-detail').addEventListener('click', onDetailClick);
    drawer.el.querySelector('.sealed-detail').addEventListener('change', (e) => {
      if (e.target.dataset.evMin != null) {
        state.evMin = Number(e.target.value);
        openProduct(state.product.product.uuid);
      }
    });
  }
  await wants.ensureLoaded().catch(() => {});
  renderProduct(drawer.el.querySelector('.sealed-detail'), data);
}

async function onDetailClick(e) {
  const card = e.target.closest('[data-card]');
  if (card) {
    showCardDetail(Number(card.dataset.card));
    return;
  }
  const child = e.target.closest('[data-product]');
  if (child) {
    openProduct(child.dataset.product);
    return;
  }
  const p = state.product;
  if (e.target.closest('[data-act="want"]')) {
    if (wants.isOrderedSealed(p.product.uuid)) { showToast('Already ordered: see Shopping → Ordered', 'info'); return; }
    try { await wants.toggleSealed(p.product.uuid); renderProduct(e.target.closest('.sealed-detail'), p); }
    catch (err) { showToast(err.message, 'error'); }
    return;
  }
  if (e.target.closest('[data-act="order"]')) {
    try { await wants.toggleSealedOrdered(p.product.uuid); renderProduct(e.target.closest('.sealed-detail'), p); }
    catch (err) { showToast(err.message, 'error'); }
    return;
  }
  if (e.target.closest('[data-act="add"]')) lotDialog({ uuid: p.product.uuid, name: p.product.name, price: p.price });
  const open = e.target.closest('[data-open]');
  if (open) openDialog(p.lots.find((l) => l.id === Number(open.dataset.open)));
  const edit = e.target.closest('[data-edit]');
  if (edit) {
    const lot = p.lots.find((l) => l.id === Number(edit.dataset.edit));
    lotDialog({ uuid: p.product.uuid, name: p.product.name, price: p.price }, lot);
  }
}

function renderProduct(el, data) {
  const { product: pr, price, buylist, contents, opened_value: ov, lots } = data;
  const delta = price != null && ov.value ? ov.value - price : null;
  el.innerHTML = `
    <div class="sealed-detail-head">
      ${thumb(pr, 'is-xl')}
      <div>
        <h2>${esc(pr.name)}</h2>
        <p class="muted">${esc(pr.set_name)} (${esc(pr.set_code)}) · ${esc(pr.category_label)}${subtypeLabel(pr.subtype) ? ` · ${esc(subtypeLabel(pr.subtype))}` : ''}${pr.release_date ? ` · ${esc(pr.release_date)}` : ''}${pr.card_count ? ` · ${pr.card_count} cards` : ''}</p>
        <div class="sealed-figures">
          <div><span class="inv-stat-label">Price</span><strong>${money(price)}</strong>${buylist ? `<small>buylist ${money(buylist)}</small>` : ''}</div>
          <div><span class="inv-stat-label">${ov.estimated ? 'Expected value opened' : 'Value opened'}</span><strong>${ov.value ? money(ov.value) : '—'}</strong>${delta != null ? `<small class="${gainClass(delta)}">${signed(delta)} vs price</small>` : ''}</div>
        </div>
        ${ov.estimated ? `<p class="sealed-hint"><i class="ph ph-info"></i> An estimate: average pack contents from MTGJSON's booster sheets × today's card prices. Real packs vary a lot.
          <label class="inv-select sealed-evmin"><span>Count cards worth at least</span><select data-ev-min>${[0, 0.5, 1, 2, 5].map((v) => `<option value="${v}" ${v === state.evMin ? 'selected' : ''}>${v ? money(v) : 'any price'}</option>`).join('')}</select></label></p>` : ''}
        ${ov.unknown?.length ? `<p class="muted sealed-hint">No data for: ${ov.unknown.map(esc).join(', ')}</p>` : ''}
        <div class="sealed-links">
          <button type="button" class="btn btn-sm ${wants.isWantedSealed(pr.uuid) ? 'btn-secondary is-wanted' : 'btn-ghost'}" data-act="want"><i class="ph ${wants.isWantedSealed(pr.uuid) ? 'ph-fill ph-heart' : 'ph-heart'}"></i> ${wants.isWantedSealed(pr.uuid) ? 'Wanted' : 'Want'}</button>
          <button type="button" class="btn btn-sm ${wants.isOrderedSealed(pr.uuid) ? 'btn-secondary is-ordered' : 'btn-ghost'}" data-act="order"><i class="ph ${wants.isOrderedSealed(pr.uuid) ? 'ph-fill ph-truck' : 'ph-truck'}"></i> ${wants.isOrderedSealed(pr.uuid) ? 'Incoming' : 'Order'}</button>
          <button type="button" class="btn btn-primary btn-sm" data-act="add"><i class="ph ph-plus"></i> Add to my sealed</button>
          ${pr.tcgplayer_url ? `<a class="btn btn-ghost btn-sm" href="${esc(pr.tcgplayer_url)}" target="_blank" rel="noopener">TCGplayer <i class="ph ph-arrow-square-out"></i></a>` : ''}
        </div>
      </div>
    </div>
    ${lots.length ? `<section class="sealed-section"><h3>You own</h3>${lots.map((l) => {
      const g = lotGain(l);
      return `<div class="sealed-lot"><span>${l.quantity} × ${l.purchase_price != null ? `paid ${formatMoneyIn(l.currency, l.purchase_price)} each` : 'cost unknown'}${l.acquired_at ? `, ${esc(l.acquired_at)}` : ''}${l.condition_note ? ` · ${esc(l.condition_note)}` : ''}${l.location_note ? ` · in ${esc(l.location_note)}` : ''}</span>
        <span class="${gainClass(g?.gain)}">${g ? `${signed(g.gain)} ${pct(g.pct)}` : ''}</span>
        <span class="sealed-actions"><button type="button" class="btn btn-sm btn-secondary" data-open="${l.id}"><i class="ph ph-scissors"></i> Open</button><button type="button" class="btn btn-sm btn-ghost" data-edit="${l.id}" aria-label="Edit"><i class="ph ph-pencil-simple"></i></button></span></div>`;
    }).join('')}</section>` : ''}
    ${contentsHtml(contents)}
    ${data.openings.length ? `<section class="sealed-section"><h3>You opened</h3>${data.openings.map((o) => `<div class="sealed-lot"><span>${esc(String(o.opened_at).slice(0, 10))}</span><span>cost ${money(o.cost)} · expected ${money(o.expected_value)} · pulled ${money(o.pulls_value)}</span></div>`).join('')}</section>` : ''}`;
}

function contentsHtml(c, depth = 0) {
  if (!c) return '';
  const parts = [];
  if (c.sealed.length) {
    parts.push(`<section class="sealed-section"><h3>Inside</h3>${c.sealed.map((s) => `<button type="button" class="sealed-child" ${s.known ? `data-product="${esc(s.uuid)}"` : 'disabled'}>${s.count} × ${esc(s.name)} <span class="muted">${s.price != null ? `${money(s.price)} each` : ''}</span></button>`).join('')}</section>`);
  }
  for (const pack of c.packs) parts.push(boosterHtml(pack));
  if (c.cards.length) parts.push(`<section class="sealed-section"><h3>Cards</h3><div class="sealed-cards">${c.cards.map(cardTile).join('')}</div></section>`);
  for (const deck of c.decks) parts.push(deckHtml(deck));
  for (const v of c.variable) {
    parts.push(`<section class="sealed-section"><h3>One of these</h3>${v.options.map((o) => `<div class="sealed-variant">${contentsHtml(o.contents, depth + 1)}</div>`).join('')}</section>`);
  }
  if (c.other.length) parts.push(`<section class="sealed-section"><h3>Also inside</h3><p class="muted">${c.other.map(esc).join(' · ')}</p></section>`);
  return parts.join('');
}

function cardTile(c) {
  return `<button type="button" class="sealed-card-tile" ${c.card_id ? `data-card="${c.card_id}"` : 'disabled'} title="${esc(c.name)}">
    ${c.image_url ? `<img src="${esc(c.image_url.replace('/normal/', '/small/'))}" alt="${esc(c.name)}" loading="lazy">` : `<span class="sealed-card-noimg">${esc(c.name)}</span>`}
    <span class="sealed-card-cap">${c.count > 1 ? `${c.count}× ` : ''}${c.finish && c.finish !== 'nonfoil' ? '<i class="ph ph-sparkle"></i>' : c.foil ? '<i class="ph ph-sparkle"></i>' : ''}${money(c.price)}</span>
  </button>`;
}

function deckHtml(d) {
  if (d.missing) return `<section class="sealed-section"><h3>${esc(d.name)}</h3><p class="muted">MTGJSON has no decklist for this deck.</p></section>`;
  const groups = [['commander', 'Commander'], ['mainboard', 'Main deck'], ['sideboard', 'Sideboard']];
  return `<section class="sealed-section"><h3>${esc(d.name)} <span class="muted">${d.count} cards · ${money(d.value)}</span></h3>
    ${groups.map(([b, label]) => {
      const cards = d.cards.filter((c) => c.board === b);
      return cards.length ? `<h4 class="sealed-board">${label} <span class="muted">${cards.reduce((s, c) => s + c.count, 0)}</span></h4><div class="sealed-cards">${cards.map(cardTile).join('')}</div>` : '';
    }).join('')}
  </section>`;
}

function boosterHtml(b) {
  if (b.missing) return `<section class="sealed-section"><h3>${esc(b.set)} ${esc(b.code)} booster</h3><p class="muted">No booster sheet data, so no expected value.</p></section>`;
  return `<section class="sealed-section"><h3>${esc(b.set)} ${esc(b.code)} booster <span class="muted">EV ${money(b.ev)} a pack · ~${b.cardsPerPack.toFixed(1)} cards</span></h3>
    <table class="sealed-sheets"><thead><tr><th>Slot</th><th class="num">Cards per pack</th><th class="num">Avg card</th><th class="num">EV</th></tr></thead><tbody>
      ${b.sheets.map((s) => `<tr><td>${esc(s.name)}${s.foil ? ' <i class="ph ph-sparkle" title="Foil"></i>' : ''} <span class="muted">${s.cards} cards</span></td><td class="num">${s.picks.toFixed(2)}</td><td class="num">${money(s.perPick)}</td><td class="num">${money(s.ev)}</td></tr>`).join('')}
    </tbody></table>
    ${b.unpriced ? `<p class="muted sealed-hint">${b.unpriced} of ${b.unpriced + b.priced} sheet entries have no price and count as ${currencySymbol()}0.</p>` : ''}
    ${b.top.length ? `<h4 class="sealed-board">Biggest contributors</h4><div class="sealed-cards">${b.top.map((t) => `<button type="button" class="sealed-card-tile" ${t.card_id ? `data-card="${t.card_id}"` : 'disabled'} title="${esc(t.name || '')}: ${(t.copies * 100).toFixed(2)} per 100 packs">
      ${t.image_url ? `<img src="${esc(t.image_url.replace('/normal/', '/small/'))}" alt="${esc(t.name || '')}" loading="lazy">` : `<span class="sealed-card-noimg">${esc(t.name || '')}</span>`}
      <span class="sealed-card-cap">${t.foil ? '<i class="ph ph-sparkle"></i>' : ''}${money(t.price)} · 1 in ${Math.max(1, Math.round(1 / t.copies)).toLocaleString()}</span></button>`).join('')}</div>` : ''}
  </section>`;
}
