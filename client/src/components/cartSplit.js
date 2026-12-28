/**
 * Split cart: buy what's left on the shopping list across online stores for the least money in
 * all, shipping included. Opened from the shopping page as a drawer, so the list itself is
 * untouched.
 *
 * The server sends each card's cheapest acceptable printing at each store; the split
 * (shared/cartSplit.js) runs here, so every knob answers instantly. Store costs are saved to the
 * account; the knobs are remembered in this browser like the shopping list's own options.
 */
import api from '../services/api.js';
import { showToast, openDrawer, copyText } from '../utils/ui.js';
import { manaPoolListUrl } from '../utils/manaPool.js';
import { splitCart, cartText, VENDOR_ENTRY_URLS } from '../../../shared/cartSplit.js';
import { shoppingSelection } from './shopping.js';

const PREFS_KEY = 'cartsplit:prefs';
const DEFAULT_PREFS = { printings: 'any', finish: 'nonfoil', maxVendors: 3, preferred: '', preferUnless: 5 };

let prefs = { ...DEFAULT_PREFS, ...readPrefs() };
let vendors = null;
let offers = null; // { key, items }
let result = null;
let openCarts = new Set();
let saveTimer = null;

const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (n) => `$${Number(n || 0).toFixed(2)}`;
const plural = (n, word, many = `${word}s`) => `${n.toLocaleString()} ${n === 1 ? word : many}`;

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

export function setupCartSplit() {
  const open = document.getElementById('shop-split-open');
  if (!open) return;
  open.addEventListener('click', openSplit);
  const body = document.getElementById('cart-split-body');
  body.addEventListener('click', onClick);
  body.addEventListener('change', onChange);
  body.addEventListener('input', onInput);
}

async function openSplit() {
  const body = document.getElementById('cart-split-body');
  openDrawer('cart-split-drawer');
  const { items } = shoppingSelection();
  if (!items.length) {
    body.innerHTML = '<div class="grid-message"><i class="ph ph-check-circle"></i><h3>Nothing to buy</h3><p>Everything on the list is checked off or filtered out.</p></div>';
    return;
  }
  body.innerHTML = '<div class="grid-message"><div class="spinner"></div><p>Pricing the list at each store…</p></div>';
  try {
    if (!vendors) vendors = (await api.getCartVendors()).vendors;
    await loadOffers(items);
    compute();
    render();
  } catch (error) {
    body.innerHTML = `<div class="shop-opt-error"><i class="ph ph-warning"></i> Couldn't price the list: ${esc(error.message)}</div>`;
  }
}

async function loadOffers(items = shoppingSelection().items) {
  const cards = items.map((i) => ({ card_id: i.card_id, qty: i.need, printing_ids: (i.printings || []).map((p) => p.printing_id) }));
  const key = JSON.stringify([prefs.printings, prefs.finish, cards.map((c) => [c.card_id, c.qty])]);
  if (offers?.key === key) return;
  const res = await api.getCartOffers(cards, { printings: prefs.printings, finish: prefs.finish });
  vendors = res.vendors;
  offers = { key, items: res.items };
}

function compute() {
  result = splitCart(offers.items, vendors, {
    maxVendors: Number(prefs.maxVendors) || 3,
    preferred: prefs.preferred || null,
    preferUnless: Number(prefs.preferUnless) || 0,
  });
}

// ---- Rendering --------------------------------------------------------------------------------

function seg(name, value, options) {
  return `<div class="seg" role="group" data-seg="${name}">${options.map(([v, label, title]) =>
    `<button type="button" class="seg-btn ${String(value) === String(v) ? 'active' : ''}" data-value="${v}"${title ? ` title="${esc(title)}"` : ''}>${label}</button>`).join('')}</div>`;
}

function render() {
  const body = document.getElementById('cart-split-body');
  const enabled = vendors.filter((v) => v.enabled);
  body.innerHTML = `
    <div class="cs-controls">
      <label class="cs-field"><span>Printings</span>${seg('printings', prefs.printings, [['any', 'Cheapest', 'Any printing you could play, cheapest at each store'], ['listed', 'As listed', 'Only the printings your decks list']])}</label>
      <label class="cs-field"><span>Finish</span>${seg('finish', prefs.finish, [['nonfoil', 'Nonfoil'], ['foil', 'Foil'], ['any', 'Either']])}</label>
      <label class="cs-field"><span>Most stores</span>${seg('maxVendors', prefs.maxVendors, [1, 2, 3].map((n) => [n, String(n)]))}</label>
      <div class="cs-field cs-prefer">
        <span>Prefer</span>
        <select class="filter-select" data-pref="preferred" aria-label="Preferred store">
          <option value="">No store</option>
          ${vendors.map((v) => `<option value="${v.id}" ${prefs.preferred === v.id ? 'selected' : ''} ${v.enabled ? '' : 'disabled'}>${esc(v.name)}</option>`).join('')}
        </select>
        <span class="cs-unless ${prefs.preferred ? '' : 'is-off'}">unless splitting saves more than
          <span class="cs-money"><span aria-hidden="true">$</span><input type="number" min="0" step="1" inputmode="decimal" data-pref="preferUnless" value="${esc(prefs.preferUnless)}" aria-label="Saving needed to split away from the preferred store"></span>
        </span>
      </div>
    </div>
    <div id="cs-result" class="cs-result"></div>
    ${vendorTableHtml()}`;
  renderResult();
}

/** Just the plan, so typing in a field never loses focus. */
function renderResult() {
  const el = document.getElementById('cs-result');
  if (!el) return;
  el.innerHTML = vendors.some((v) => v.enabled) ? resultHtml() : '<p class="cs-empty">Turn on at least one store under Store costs.</p>';
}

function resultHtml() {
  const r = result;
  const parts = [`cards ${money(r.subtotal)}`, `shipping ${money(r.shipping)}`];
  if (r.fees) parts.push(`extras ${money(r.fees)}`);
  let compare = '';
  if (r.baseline && r.savings != null) {
    compare = r.savings > 0.004
      ? `<span class="cs-save">Saves <strong>${money(r.savings)}</strong> against buying everything at ${esc(r.baseline.name)} (${money(r.baseline.total)})</span>`
      : `<span class="muted">Same as buying everything at ${esc(r.baseline.name)}</span>`;
  }
  let preferred = '';
  if (r.preferred) {
    preferred = r.preferred.kept
      ? `<p class="cs-note"><i class="ph ph-push-pin"></i> Kept at ${esc(r.preferred.name)} where it sells the card: splitting would only save ${money(r.preferred.extra)}.</p>`
      : `<p class="cs-note"><i class="ph ph-arrows-split"></i> Split away from ${esc(r.preferred.name)}: that saves ${money(r.preferred.extra)}, more than your ${money(r.preferred.threshold)}.</p>`;
  }
  const missing = r.unavailable.length + r.uncovered.length;
  return `
    <div class="cs-summary">
      <div class="cs-total"><strong>${money(r.total)}</strong> from ${plural(r.carts.length, 'store')}<small>${parts.join(' + ')}</small></div>
      ${compare}
    </div>
    ${preferred}
    ${r.exact ? '' : '<p class="cs-note"><i class="ph ph-info"></i> The list is large, so this is the best split found rather than a proven best.</p>'}
    <div class="cs-carts">${r.carts.map(cartHtml).join('')}</div>
    ${missing ? missingHtml() : ''}
    ${singlesHtml()}
    <p class="cs-foot muted">Prices are MTGJSON's daily retail prices for each store (TCGplayer's is its market price, so sellers' listings vary). Shipping figures are estimates: check them under Store costs.</p>`;
}

function cartHtml(cart) {
  const open = openCarts.has(cart.vendor);
  const ship = cart.shipping
    ? `${money(cart.shipping)} shipping${cart.toFree != null && cart.toFree <= 15 ? ` <span class="cs-near">${money(cart.toFree)} more ships free</span>` : ''}`
    : '<span class="cs-free">free shipping</span>';
  return `
    <section class="cs-cart ${open ? 'is-open' : ''}" data-vendor="${cart.vendor}">
      <header class="cs-cart-head">
        <button type="button" class="cs-cart-toggle" data-action="toggle-cart" aria-expanded="${open}">
          <i class="ph ph-caret-right"></i>
          <span class="cs-cart-name">${esc(cart.name)}</span>
          <span class="cs-cart-meta">${plural(cart.cards, 'card')} · ${money(cart.subtotal)} + ${ship}${cart.fee ? ` + ${money(cart.fee)} extra` : ''}</span>
        </button>
        <strong class="cs-cart-total">${money(cart.total)}</strong>
      </header>
      <div class="cs-cart-actions">
        <button type="button" class="btn btn-secondary btn-sm" data-action="copy-cart"><i class="ph ph-clipboard-text"></i> Copy for ${esc(cart.name)}</button>
        <a class="btn btn-ghost btn-sm" href="${cart.vendor === 'manapool' ? manaPoolListUrl(cartText(cart, { exact: prefs.printings === 'listed' }), { exact: prefs.printings === 'listed' }) : VENDOR_ENTRY_URLS[cart.vendor]}" target="_blank" rel="noopener">Open ${cart.vendor === 'cardkingdom' ? 'deck builder' : 'mass entry'} <i class="ph ph-arrow-square-out"></i></a>
      </div>
      ${open ? `<table class="cs-items">
        ${cart.items.map((i) => `<tr>
          <td class="cs-qty">${i.qty}×</td>
          <td class="cs-name">${i.offer.url ? `<a href="${esc(i.offer.url)}" target="_blank" rel="noopener">${esc(i.name)}</a>` : esc(i.name)}
            <small>${esc(String(i.offer.set_code || '').toUpperCase())}${i.offer.collector_number ? ` #${esc(i.offer.collector_number)}` : ''}${i.offer.finish && i.offer.finish !== 'nonfoil' ? ` · ${esc(i.offer.finish)}` : ''}</small></td>
          <td class="cs-price">${money(i.price)}</td>
          <td class="cs-price">${money(i.cost)}</td>
        </tr>`).join('')}
      </table>` : ''}
    </section>`;
}

function missingHtml() {
  const r = result;
  const list = (items) => items.map((i) => `${i.qty > 1 ? `${i.qty}× ` : ''}${esc(i.name)}`).join(', ');
  return `<div class="cs-missing">
    ${r.unavailable.length ? `<p><strong>${plural(r.unavailable.length, 'card')} with no price at your stores:</strong> ${list(r.unavailable)}</p>` : ''}
    ${r.uncovered.length ? `<p><strong>${plural(r.uncovered.length, 'card')} left out to stay within ${plural(Number(prefs.maxVendors), 'store')}:</strong> ${list(r.uncovered)}</p>` : ''}
  </div>`;
}

function singlesHtml() {
  if (result.singles.length < 2) return '';
  return `<details class="cs-singles"><summary>Each store on its own</summary>
    <table class="an-table">${result.singles.map((s) => `<tr><th>${esc(s.name)}</th><td>${money(s.total)}</td><td class="muted">${s.missing ? `${s.missing} not sold` : 'has everything'}</td></tr>`).join('')}</table>
  </details>`;
}

function vendorTableHtml() {
  return `<details class="cs-vendors" ${vendors.some((v) => !v.enabled) ? 'open' : ''}>
    <summary>Store costs <span class="muted">(estimates you can change)</span></summary>
    <table class="cs-vendor-table">
      <tr><th>Store</th><th>Shipping</th><th>Free at</th><th>Extra per order</th></tr>
      ${vendors.map((v) => `<tr data-vendor="${v.id}">
        <td><label class="cs-vendor-name" title="${esc(v.note)}"><input type="checkbox" data-vfield="enabled" ${v.enabled ? 'checked' : ''}> ${esc(v.name)}</label></td>
        <td><span class="cs-money"><span aria-hidden="true">$</span><input type="number" min="0" step="0.01" data-vfield="shipping" value="${v.shipping}" aria-label="${esc(v.name)} shipping"></span></td>
        <td><span class="cs-money"><span aria-hidden="true">$</span><input type="number" min="0" step="1" data-vfield="freeAt" value="${v.freeAt ?? ''}" placeholder="never" aria-label="${esc(v.name)} free shipping threshold"></span></td>
        <td><span class="cs-money"><span aria-hidden="true">$</span><input type="number" min="0" step="0.01" data-vfield="fee" value="${v.fee}" aria-label="${esc(v.name)} extra per order"></span></td>
      </tr>`).join('')}
    </table>
    <ul class="cs-vendor-notes">${vendors.map((v) => `<li><strong>${esc(v.name)}:</strong> ${esc(v.note)}</li>`).join('')}</ul>
    <button type="button" class="btn btn-ghost btn-sm" data-action="reset-vendors"><i class="ph ph-arrow-counter-clockwise"></i> Back to the estimates</button>
  </details>`;
}

// ---- Interaction ------------------------------------------------------------------------------

async function rerun({ refetch = false, full = true } = {}) {
  savePrefs();
  try {
    if (refetch) await loadOffers();
    compute();
  } catch (error) {
    showToast(`Couldn't price the list: ${error.message}`, 'error');
  }
  if (!full) {
    renderResult();
    return;
  }
  const content = document.querySelector('#cart-split-drawer .modal-content');
  const scroll = content?.scrollTop;
  render();
  if (content && scroll != null) content.scrollTop = scroll;
}

async function onClick(e) {
  const segBtn = e.target.closest('[data-seg] [data-value]');
  if (segBtn) {
    const name = segBtn.closest('[data-seg]').dataset.seg;
    prefs[name] = name === 'maxVendors' ? Number(segBtn.dataset.value) : segBtn.dataset.value;
    await rerun({ refetch: name === 'printings' || name === 'finish' });
    return;
  }
  const action = e.target.closest('[data-action]')?.dataset.action;
  if (!action) return;
  const vendor = e.target.closest('[data-vendor]')?.dataset.vendor;
  if (action === 'toggle-cart') {
    if (openCarts.has(vendor)) openCarts.delete(vendor);
    else openCarts.add(vendor);
    renderResult();
  } else if (action === 'copy-cart') {
    const cart = result.carts.find((c) => c.vendor === vendor);
    const ok = await copyText(cartText(cart, { exact: prefs.printings === 'listed' }));
    showToast(ok ? `Copied ${plural(cart.cards, 'card')} for ${cart.name}` : 'Couldn\'t copy to the clipboard', ok ? 'success' : 'error');
  } else if (action === 'reset-vendors') {
    vendors = (await api.saveCartVendors({ reset: true })).vendors;
    await rerun();
    showToast('Store costs are back to the estimates', 'success');
  }
}

function onChange(e) {
  const pref = e.target.dataset.pref;
  if (pref === 'preferred') {
    prefs.preferred = e.target.value;
    document.querySelector('.cs-unless')?.classList.toggle('is-off', !prefs.preferred);
    rerun({ full: false });
    return;
  }
  if (e.target.dataset.vfield === 'enabled') updateVendor(e.target);
}

function onInput(e) {
  if (e.target.dataset.pref === 'preferUnless') {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      prefs.preferUnless = Math.max(0, Number(e.target.value) || 0);
      rerun({ full: false });
    }, 300);
    return;
  }
  if (e.target.dataset.vfield && e.target.dataset.vfield !== 'enabled') updateVendor(e.target);
}

/** Apply an edited store cost straight away, and save it shortly after typing stops. */
function updateVendor(input) {
  const id = input.closest('[data-vendor]').dataset.vendor;
  const v = vendors.find((x) => x.id === id);
  const field = input.dataset.vfield;
  if (field === 'enabled') v.enabled = input.checked;
  else if (field === 'freeAt') v.freeAt = input.value.trim() === '' ? null : Math.max(0, Number(input.value) || 0);
  else v[field] = Math.max(0, Number(input.value) || 0);
  rerun({ full: field === 'enabled' });
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    try {
      vendors = (await api.saveCartVendors({ vendors })).vendors;
    } catch (error) {
      showToast(`Couldn't save store costs: ${error.message}`, 'error');
    }
  }, field === 'enabled' ? 0 : 500);
}
