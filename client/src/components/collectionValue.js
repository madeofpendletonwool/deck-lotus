/**
 * The "Cost & gains" tab of Inventory → Value (valuePage.js): cost basis against today's value,
 * the best and worst positions, and spending by month, deck and set. The tab only shows with
 * purchase prices turned on.
 *
 * The month chart is a minimal local SVG bar chart. Workstream 1 (price history) owns the shared
 * chart utility; this should move onto it once both are merged.
 */
import { formatMoneyIn } from '../../../shared/currency.js';
import { currencySymbol, currentSource } from '../utils/priceSource.js';
import { esc } from '../utils/escape.js';
import api from '../services/api.js';
import { loadCopyFeatures } from '../utils/copyFeatures.js';

const money = (n) => `${currencySymbol()}${Number(n || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const signed = (n) => `${n >= 0 ? '+' : '−'}${money(Math.abs(n))}`;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthLabel = (key) => `${MONTHS[Number(key.slice(5, 7)) - 1]} ${key.slice(2, 4)}`;

/** Render the report into `container` (valuePage.js gives it an element with id value-body). */
export async function loadCostReport(container) {
  const body = container;
  body.innerHTML = '<div class="grid-message"><div class="spinner"></div></div>';
  try {
    const settings = await loadCopyFeatures();
    if (!settings.trackPurchasePrice) {
      body.innerHTML = '<div class="grid-message"><i class="ph ph-currency-dollar"></i><h3>Purchase prices are off</h3><p>Turn on <strong>Track purchase prices</strong> in <a href="/settings" data-nav>Settings → Features</a>.</p></div>';
      return;
    }
    render(await api.request('/copies/report'));
  } catch (error) {
    body.innerHTML = `<div class="grid-message"><i class="ph ph-warning"></i><h3>Couldn't load the report</h3><p>${esc(error.message)}</p></div>`;
  }
}

/** Vertical bars, one per entry: [{ label, value }]. Sized by viewBox, colored by theme tokens. */
export function barChartSvg(entries, { height = 160, format = money } = {}) {
  if (!entries.length) return '';
  const max = Math.max(...entries.map((e) => e.value), 0) || 1;
  const w = 36;
  const gap = 10;
  const width = entries.length * (w + gap) + gap;
  const chartH = height - 34;
  return `<svg class="mini-chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="Spending by month" preserveAspectRatio="xMinYMid meet">
    <line x1="0" x2="${width}" y1="${chartH + 4}" y2="${chartH + 4}" class="mini-chart-axis"/>
    ${entries.map((e, i) => {
      const h = Math.max(2, (e.value / max) * (chartH - 14));
      const x = gap + i * (w + gap);
      return `<g><title>${esc(e.label)}: ${esc(format(e.value))}</title>
        <rect x="${x}" y="${chartH + 4 - h}" width="${w}" height="${h}" rx="3" class="mini-chart-bar"/>
        <text x="${x + w / 2}" y="${chartH - h}" class="mini-chart-value" text-anchor="middle">${esc(e.short ?? '')}</text>
        <text x="${x + w / 2}" y="${height - 8}" class="mini-chart-label" text-anchor="middle">${esc(e.label)}</text></g>`;
    }).join('')}
  </svg>`;
}

function exchangeNote({ day, converted, missing }, legacy) {
  const copies = (n) => `${n.toLocaleString()} ${n === 1 ? 'copy' : 'copies'}`;
  const notes = [
    converted ? `${copies(converted)} bought in another currency, converted at the European Central Bank's rate of ${esc(day)}.` : '',
    missing ? `${copies(missing)} bought in another currency left out: there is no exchange rate for it yet.` : '',
    legacy.copies && !legacy.legacyCurrency && currentSource().currency !== 'USD'
      ? `${copies(legacy.copies)} have a price without a currency and count as dollars. Change that in <a href="/settings" data-nav>Settings → Prices</a>.` : '',
  ].filter(Boolean);
  return notes.length ? `<p class="muted val-note">${notes.join(' ')}</p>` : '';
}

function render(r) {
  const body = document.getElementById('value-body');
  if (!body) return; // the tab was left while the report loaded
  const s = r.summary;
  const tile = (label, value, sub = '', cls = '') => `<div class="inv-stat ${cls}"><span class="inv-stat-label">${label}</span><span class="inv-stat-value">${value}</span>${sub ? `<span class="inv-stat-sub">${sub}</span>` : ''}</div>`;
  const position = (p) => `<li class="val-pos">
    <span class="val-pos-name">${esc(p.name)} <span class="muted">${esc(p.set_code.toUpperCase())}${p.finish !== 'nonfoil' ? ' foil' : ''}${p.quantity > 1 ? ` ×${p.quantity}` : ''}</span></span>
    <span class="muted">${formatMoneyIn(p.purchase_currency, p.purchase_price)} → ${money(p.value_each)}</span>
    <strong class="${p.gain >= 0 ? 'is-gain' : 'is-loss'}">${signed(p.gain)}${p.gainPct != null ? ` <span class="muted">${p.gainPct > 0 ? '+' : ''}${p.gainPct}%</span>` : ''}</strong></li>`;
  const table = (rows, keyLabel, key) => rows.length ? `<table class="loc-table val-table">
    <thead><tr><th>${keyLabel}</th><th class="num">Copies</th><th class="num">Spent</th></tr></thead>
    <tbody>${rows.map((g) => `<tr><td>${key(g)}</td><td class="num">${g.copies.toLocaleString()}</td><td class="num">${money(g.spent)}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">Nothing yet.</p>';
  const months = r.byMonth.slice(-18);

  body.innerHTML = `
    <div class="inv-stats">
      ${tile('Cost basis', money(s.cost), `${s.pricedCopies.toLocaleString()} priced ${s.pricedCopies === 1 ? 'copy' : 'copies'}`)}
      ${tile('Worth now', money(s.value), 'the same copies')}
      ${tile('Unrealized', signed(s.gain), s.gainPct != null ? `${s.gainPct > 0 ? '+' : ''}${s.gainPct}%` : '', s.gain >= 0 ? 'is-gain' : 'is-loss')}
      ${tile('Whole collection', money(s.totalValue), s.unpricedCopies ? `${s.unpricedCopies.toLocaleString()} copies have no purchase price` : 'every copy priced')}
    </div>
    ${exchangeNote(r.exchange, r.legacy)}
    ${r.settings.trackCondition ? '<p class="muted val-note">Played copies are valued with your condition multipliers, so values are estimates.</p>' : ''}
    ${!s.pricedCopies ? '<div class="grid-message"><i class="ph ph-receipt"></i><h3>No purchase prices yet</h3><p>Add what you paid when adding cards in Inventory (quick add, Bulk add, or a CSV with a price column), or later from a card\'s Edit copies.</p></div>' : `
    <div class="val-grid">
      <section class="val-card"><h3>Best positions</h3>${r.best.length ? `<ul class="val-list">${r.best.map(position).join('')}</ul>` : '<p class="muted">Nothing has gained yet.</p>'}</section>
      <section class="val-card"><h3>Worst positions</h3>${r.worst.length ? `<ul class="val-list">${r.worst.map(position).join('')}</ul>` : '<p class="muted">Nothing has lost value.</p>'}</section>
      <section class="val-card val-wide"><h3>Spending by month</h3>
        <div class="val-chart">${barChartSvg(months.map((m) => ({ label: monthLabel(m.key), value: m.spent, short: m.spent >= 1000 ? `${Math.round(m.spent / 100) / 10}k` : String(Math.round(m.spent)) })))}</div>
        <p class="muted">By the date you acquired each copy, or the day you added it.</p></section>
      <section class="val-card"><h3>By deck</h3><p class="muted">What the copies each deck holds cost.</p>
        ${table(r.byDeck, 'Deck', (g) => `<a href="/decks/${g.deck_id}" data-nav>${esc(g.key)}</a>`)}</section>
      <section class="val-card"><h3>By set</h3>${table(r.bySet.slice(0, 25), 'Set', (g) => `${esc(g.name)} <span class="muted">${esc(g.key.toUpperCase())}</span>`)}</section>
    </div>`}`;
}
