/**
 * Collection value (/inventory/value): what your collection is worth over time, two ways, plus
 * movers, breakdowns and per-deck value; and a market movers tab.
 *
 * The two lines answer different questions, so both are labelled:
 *  - "Recorded value": snapshots taken after each price capture, of the collection you had then.
 *  - "Today's cards at past prices": the collection you have now, priced on each past day from
 *    price history. Available as far back as history goes, even before you started recording.
 */
import { esc } from '../utils/escape.js';
import { priceHistoryApi } from '../services/priceHistoryApi.js';
import { lineChart, sparkline, barChart } from '../utils/charts.js';
import { currentSource } from '../utils/priceSource.js';
import { formatMoney, formatPct, formatDay } from '../utils/chartMath.js';
import { changeOver } from '../../../shared/priceHistory.js';
import { showCardDetail } from './cardDetail.js';
import { loadCostReport } from './collectionValue.js';
import { loadCopyFeatures, copyFeatures } from '../utils/copyFeatures.js';
import '../styles/prices.css';

const FORMATS = [['', 'Any format'], ['commander', 'Commander'], ['modern', 'Modern'], ['pioneer', 'Pioneer'], ['standard', 'Standard'], ['legacy', 'Legacy'], ['vintage', 'Vintage'], ['pauper', 'Pauper']];
const COLOR_TOKENS = { White: '--warning', Blue: '--info', Black: '--text-muted', Red: '--danger', Green: '--success', Multicolor: '--brand-pink', Colorless: '--border-strong' };
const RARITY_TOKENS = { mythic: '--danger', rare: '--warning', uncommon: '--info', common: '--text-muted' };

const state = { tab: 'collection', moverWindow: 7, moverBy: 'cents', market: { window: 7, by: 'cents', format: '', mine: false }, deckId: null };
let charts = [];
let loadSeq = 0;

const page = () => document.getElementById('value-page');

function shell() {
  page().innerHTML = `
    <div class="page-header">
      <h2>Collection value</h2>
      <div class="seg val-tabs" role="tablist" aria-label="View">
        <button type="button" class="seg-btn" role="tab" data-val-tab="collection">My collection</button>
        <button type="button" class="seg-btn" role="tab" data-val-tab="market">Market movers</button>
        <button type="button" class="seg-btn hidden" role="tab" data-val-tab="cost">Cost &amp; gains</button>
      </div>
      <a href="/inventory" class="btn btn-ghost btn-sm" data-val-nav><i class="ph ph-arrow-left"></i> Inventory</a>
    </div>
    <div class="val-body" aria-live="polite"></div>`;
}

const body = () => page().querySelector('.val-body');

function destroyCharts() {
  charts.forEach((c) => c.destroy());
  charts = [];
}

function setTabs() {
  // Cost & gains needs purchase prices (an optional copy detail feature)
  const costOn = !!copyFeatures().trackPurchasePrice;
  if (!costOn && state.tab === 'cost') state.tab = 'collection';
  page().querySelector('[data-val-tab="cost"]')?.classList.toggle('hidden', !costOn);
  page().querySelectorAll('[data-val-tab]').forEach((b) => {
    const on = b.dataset.valTab === state.tab;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', on);
  });
}

async function load() {
  const seq = ++loadSeq;
  destroyCharts();
  setTabs();
  body().innerHTML = '<div class="val-loading"><div class="spinner"></div></div>';
  try {
    if (state.tab === 'cost') {
      body().innerHTML = '<div id="value-body"></div>';
      await loadCostReport(body().firstElementChild);
    } else if (state.tab === 'market') {
      const data = await priceHistoryApi.movers(state.market);
      if (seq === loadSeq) renderMarket(data);
    } else {
      const [collection, decks] = await Promise.all([priceHistoryApi.collection(3650), priceHistoryApi.decks(365)]);
      if (seq === loadSeq) renderCollection(collection, decks);
    }
    if (seq === loadSeq && state.tab !== 'cost' && currentSource().id !== 'market') {
      body().insertAdjacentHTML('afterbegin', `<p class="val-small muted">History is kept at US market prices, in dollars, so these values differ from the ${esc(currentSource().label)} prices on other pages.</p>`);
    }
  } catch (error) {
    if (seq === loadSeq) body().innerHTML = `<div class="grid-message"><i class="ph ph-warning"></i><h3>Couldn't load values</h3><p>${esc(error.message)}</p></div>`;
  }
}

// ---------------------------------------------------------------------------------------------
// My collection
// ---------------------------------------------------------------------------------------------

function headline(data) {
  const values = data.historical.map(([, v]) => v);
  const latestSnap = data.snapshots[data.snapshots.length - 1];
  const now = latestSnap?.value_cents ?? values[values.length - 1] ?? 0;
  const change = (days) => {
    const c = changeOver(values, days);
    return c ? `<span class="${c.cents > 0 ? 'is-up' : c.cents < 0 ? 'is-down' : ''}">${c.cents > 0 ? '+' : ''}${formatMoney(c.cents)} (${formatPct(c.pct)})</span>` : '<span class="muted">—</span>';
  };
  return `
    <div class="val-headline">
      <div class="val-big"><span>Worth today</span><strong>${formatMoney(now)}</strong>
        <small>${data.copies.toLocaleString()} copies${latestSnap ? ` · ${formatMoney(latestSnap.foil_cents)} of it foil` : ''}</small></div>
      <div class="val-change"><span>7 days</span>${change(7)}</div>
      <div class="val-change"><span>30 days</span>${change(30)}</div>
      <div class="val-change"><span>90 days</span>${change(90)}</div>
    </div>`;
}

function moverList(list, empty) {
  if (!list.length) return `<p class="muted val-small">${empty}</p>`;
  return `<ol class="val-movers">${list.map((m) => `
    <li><button type="button" class="val-mover" data-card="${m.card_id}">
      <span class="val-mover-name"><strong>${esc(m.name)}</strong><small>${esc((m.set_code || '').toUpperCase())}${m.finish && m.finish !== 'nonfoil' ? ` · ${esc(m.finish)}` : ''}${m.quantity > 1 ? ` · ×${m.quantity}` : ''}</small></span>
      <span class="val-mover-prices">${formatMoney(m.from)} → ${formatMoney(m.to)}</span>
      <span class="val-mover-delta ${m.each > 0 ? 'is-up' : 'is-down'}">${state.moverBy === 'pct' ? formatPct(m.pct) : `${m.total > 0 ? '+' : ''}${formatMoney(m.total)}`}</span>
    </button></li>`).join('')}</ol>`;
}

function renderMovers(data) {
  const el = body().querySelector('.val-movers-wrap');
  if (!el) return;
  const movers = data.movers[state.moverWindow][state.moverBy];
  el.innerHTML = `
    <div class="val-section-head">
      <h3>Biggest moves in your collection</h3>
      <div class="val-controls">
        <div class="seg" role="group" aria-label="Window">${[7, 30].map((w) => `<button type="button" class="seg-btn ${state.moverWindow === w ? 'active' : ''}" data-mover-window="${w}">${w} days</button>`).join('')}</div>
        <div class="seg" role="group" aria-label="Rank by">${[['cents', '$'], ['pct', '%']].map(([v, l]) => `<button type="button" class="seg-btn ${state.moverBy === v ? 'active' : ''}" data-mover-by="${v}">${l}</button>`).join('')}</div>
      </div>
    </div>
    <div class="val-grid-2">
      <div><h4>Gainers</h4>${moverList(movers.gainers, 'Nothing went up.')}</div>
      <div><h4>Losers</h4>${moverList(movers.losers, 'Nothing went down.')}</div>
    </div>`;
}

function breakdownBars(container, rows, tokens, label) {
  const bars = rows.filter((r) => r.now > 0).slice(0, 12).map((r) => {
    const pct = r.then > 0 ? ((r.now - r.then) / r.then) * 100 : null;
    return { label: label(r.key), value: r.now, color: tokens?.[r.key] || '--primary', note: pct != null && Math.abs(pct) >= 0.5 ? `${formatPct(pct)} 30d` : '' };
  });
  charts.push(barChart(container, {
    bars,
    summary: bars.length ? `Largest: ${bars[0].label}, ${formatMoney(bars[0].value)}.` : 'Nothing priced yet.',
  }));
}

function renderCollection(data, decks) {
  const cover = data.coverage;
  const noHistory = !cover.days;
  body().innerHTML = `
    ${noHistory ? '<div class="cp-note"><i class="ph ph-info"></i> No price history yet. Values start filling in after the next price capture; an admin can backfill 90 days from Settings → Card data.</div>' : ''}
    ${headline(data)}
    <section class="val-section">
      <div class="val-chart"></div>
      <p class="val-small muted"><strong>Recorded value</strong> is what your collection was worth on the days we took a snapshot (after each price update), cards you had then.
      <strong>Today's cards at past prices</strong> prices the collection you have now on each past day, as far back as price history goes${cover.days ? ` (from ${formatDay(cover.firstDay, { withYear: true })})` : ''}.</p>
    </section>
    <section class="val-section val-movers-wrap"></section>
    <section class="val-section">
      <h3>Where the value is</h3>
      <div class="val-grid-3">
        <div><h4>By set</h4><div class="val-bars" data-bars="set"></div></div>
        <div><h4>By color</h4><div class="val-bars" data-bars="color"></div></div>
        <div><h4>By rarity</h4><div class="val-bars" data-bars="rarity"></div></div>
      </div>
    </section>
    <section class="val-section">
      <h3>Decks and cubes</h3>
      ${deckTable(decks)}
      <div class="val-deck-chart"></div>
    </section>`;

  const snapshots = data.snapshots.map((s) => [s.day, s.value_cents]);
  charts.push(lineChart(body().querySelector('.val-chart'), {
    series: [
      { name: "Today's cards at past prices", points: data.historical, color: '--info', area: true },
      { name: 'Recorded value', points: snapshots, color: '--primary' },
    ],
    range: '3M',
    height: 240,
    empty: 'No values yet',
    summary: (visible) => visible.length
      ? `Collection value. ${visible.map((s) => `${s.name}: ${formatMoney(s.points[0][1])} on ${formatDay(s.points[0][0])} to ${formatMoney(s.points[s.points.length - 1][1])} on ${formatDay(s.points[s.points.length - 1][0])}`).join('. ')}.`
      : 'No collection value recorded yet.',
  }));
  renderMovers(data);
  breakdownBars(body().querySelector('[data-bars="set"]'), data.bySet, null, (k) => k);
  breakdownBars(body().querySelector('[data-bars="color"]'), data.byColor, COLOR_TOKENS, (k) => k);
  breakdownBars(body().querySelector('[data-bars="rarity"]'), data.byRarity, RARITY_TOKENS, (k) => k.charAt(0).toUpperCase() + k.slice(1));
  state.decks = decks;
  if (state.deckId && decks.decks.some((d) => d.id === state.deckId)) drawDeckChart();
  state.collection = data;
}

function deckTable(decks) {
  if (!decks.decks.length) return '<p class="muted val-small">No decks yet.</p>';
  const rows = decks.decks.map((d) => {
    const values = d.historical.map(([, v]) => v);
    const now = d.snapshots[d.snapshots.length - 1]?.[1] ?? values[values.length - 1] ?? 0;
    return { d, now, last90: values.slice(-90) };
  }).sort((a, b) => b.now - a.now);
  return `<div class="val-decks">${rows.map(({ d, now, last90 }) => `
    <button type="button" class="val-deck ${state.deckId === d.id ? 'is-selected' : ''}" data-deck="${d.id}" aria-pressed="${state.deckId === d.id}">
      <span class="val-deck-name"><strong>${esc(d.name)}</strong><small>${esc(d.format || '')}</small></span>
      ${sparkline(last90, { width: 90, height: 24, label: `${d.name}, last 90 days` })}
      <span class="val-deck-value">${formatMoney(now)}</span>
      <span class="val-deck-change ${d.change30?.cents > 0 ? 'is-up' : d.change30?.cents < 0 ? 'is-down' : ''}">${d.change30 ? formatPct(d.change30.pct) : '—'}</span>
    </button>`).join('')}</div>
    <p class="val-small muted">30-day change of each list at past prices; maybeboards left out, as in the deck's own total. Pick one to chart it.</p>`;
}

function drawDeckChart() {
  const deck = state.decks?.decks.find((d) => d.id === state.deckId);
  const el = body().querySelector('.val-deck-chart');
  if (!el) return;
  const existing = charts.find((c) => c.el === el);
  if (existing) {
    existing.destroy();
    charts = charts.filter((c) => c !== existing);
  }
  body().querySelectorAll('[data-deck]').forEach((b) => {
    const on = Number(b.dataset.deck) === state.deckId;
    b.classList.toggle('is-selected', on);
    b.setAttribute('aria-pressed', on);
  });
  if (!deck) {
    el.innerHTML = '';
    return;
  }
  el.innerHTML = `<h4>${esc(deck.name)}</h4><div></div>`;
  const chart = lineChart(el.lastElementChild, {
    series: [
      { name: 'This list at past prices', points: deck.historical, color: '--info', area: true },
      { name: 'Recorded value', points: deck.snapshots, color: '--primary' },
    ],
    range: '3M',
    height: 200,
    summary: `${deck.name} value over time${deck.change30 ? `, ${formatPct(deck.change30.pct)} over 30 days` : ''}.`,
  });
  chart.el = el;
  charts.push(chart);
}

// ---------------------------------------------------------------------------------------------
// Market movers
// ---------------------------------------------------------------------------------------------

function renderMarket(data) {
  const m = state.market;
  const list = (rows, empty) => (rows.length ? `<ol class="val-movers">${rows.map((r) => `
    <li><button type="button" class="val-mover" data-card="${r.card_id}">
      <img src="${esc((r.image_url || '').replace('/normal/', '/small/'))}" alt="" loading="lazy" class="val-thumb">
      <span class="val-mover-name"><strong>${esc(r.name)}</strong><small>${esc(r.set_name || r.set_code.toUpperCase())} #${esc(r.collector_number)}</small></span>
      <span class="val-mover-prices">${formatMoney(r.from)} → ${formatMoney(r.to)}</span>
      <span class="val-mover-delta ${r.cents > 0 ? 'is-up' : 'is-down'}">${m.by === 'pct' ? formatPct(r.pct) : `${r.cents > 0 ? '+' : ''}${formatMoney(r.cents)}`}</span>
    </button></li>`).join('')}</ol>` : `<p class="muted val-small">${empty}</p>`);
  body().innerHTML = `
    <div class="val-controls val-market-controls">
      <div class="seg" role="group" aria-label="Window">${[1, 7, 30].map((w) => `<button type="button" class="seg-btn ${m.window === w ? 'active' : ''}" data-market-window="${w}">${w === 1 ? '1 day' : `${w} days`}</button>`).join('')}</div>
      <div class="seg" role="group" aria-label="Rank by">${[['cents', 'Dollars'], ['pct', 'Percent']].map(([v, l]) => `<button type="button" class="seg-btn ${m.by === v ? 'active' : ''}" data-market-by="${v}">${l}</button>`).join('')}</div>
      <label class="inv-select"><span>Legal in</span><select data-market-format>${FORMATS.map(([v, l]) => `<option value="${v}" ${m.format === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label class="val-check"><input type="checkbox" data-market-mine ${m.mine ? 'checked' : ''}> Only cards in my decks</label>
    </div>
    <p class="val-small muted">TCGplayer nonfoil prices, ${formatDay(data.from, { withYear: true })} to ${formatDay(data.to, { withYear: true })}. Cards under $1 at both ends are left out.</p>
    <div class="val-grid-2">
      <div><h4>Gainers</h4>${list(data.gainers, 'No gainers match.')}</div>
      <div><h4>Losers</h4>${list(data.losers, 'No losers match.')}</div>
    </div>`;
}

// ---------------------------------------------------------------------------------------------

export function setupValuePage() {
  window.addEventListener('page:value', async () => {
    if (!page().firstElementChild) shell();
    await loadCopyFeatures().catch(() => {});
    load();
  });
  window.addEventListener('copy-features:change', () => {
    if (page()?.firstElementChild && !page().classList.contains('hidden')) setTabs();
  });
  document.getElementById('inventory-value-link')?.addEventListener('click', (e) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    window.dispatchEvent(new CustomEvent('navigate', { detail: { path: '/inventory/value' } }));
  });
  document.addEventListener('click', (e) => {
    const root = page();
    if (!root || root.classList.contains('hidden') || !root.contains(e.target)) return;
    const t = e.target;
    const nav = t.closest('[data-val-nav]');
    if (nav) {
      e.preventDefault();
      window.dispatchEvent(new CustomEvent('navigate', { detail: { path: nav.getAttribute('href') } }));
      return;
    }
    const tab = t.closest('[data-val-tab]');
    if (tab && tab.dataset.valTab !== state.tab) {
      state.tab = tab.dataset.valTab;
      load();
      return;
    }
    const card = t.closest('[data-card]');
    if (card) return showCardDetail(Number(card.dataset.card), { tab: 'prices' });
    const deck = t.closest('[data-deck]');
    if (deck) {
      state.deckId = state.deckId === Number(deck.dataset.deck) ? null : Number(deck.dataset.deck);
      return drawDeckChart();
    }
    const mw = t.closest('[data-mover-window]');
    const mb = t.closest('[data-mover-by]');
    if ((mw || mb) && state.collection) {
      if (mw) state.moverWindow = Number(mw.dataset.moverWindow);
      if (mb) state.moverBy = mb.dataset.moverBy;
      return renderMovers(state.collection);
    }
    const kw = t.closest('[data-market-window]');
    const kb = t.closest('[data-market-by]');
    if (kw || kb) {
      if (kw) state.market.window = Number(kw.dataset.marketWindow);
      if (kb) state.market.by = kb.dataset.marketBy;
      load();
    }
  });
  document.addEventListener('change', (e) => {
    if (!page()?.contains(e.target)) return;
    if (e.target.matches('[data-market-format]')) state.market.format = e.target.value;
    else if (e.target.matches('[data-market-mine]')) state.market.mine = e.target.checked;
    else return;
    load();
  });
}
