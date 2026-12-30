/**
 * The "Prices" tab of the card detail modal: the selected printing's price history with finish
 * and store toggles, the key numbers, every printing side by side, and reprint risk.
 */
import { esc } from '../utils/escape.js';
import { priceHistoryApi } from '../services/priceHistoryApi.js';
import { lineChart, sparkline } from '../utils/charts.js';
import { currentSource } from '../utils/priceSource.js';
import { formatMoney, formatPct, formatDay } from '../utils/chartMath.js';
import { densify, priceStats, pickSeries, PROVIDER_LABELS } from '../../../shared/priceHistory.js';
import '../styles/prices.css';

const FINISH_LABELS = { normal: 'Normal', foil: 'Foil', etched: 'Etched' };
const PROVIDER_COLORS = { tcgplayer: '--primary', cardkingdom: '--info', manapool: '--success', cardmarket: '--primary' };
// The price source's stores first, then the others in its currency (the server sends no others)
const storeOrder = () => [...new Set([...currentSource().providers, ...Object.keys(PROVIDER_COLORS)])];

let view = null; // { cardId, data, printingId, finish, providers:Set, chart, showAll, range }

/** The printing's series, or the other face's row of the same physical printing. */
function seriesOf(data, printingId) {
  const row = data.printings.find((p) => p.printing_id === printingId);
  if (!row) return { row: null, series: [] };
  if (row.series.length) return { row, series: row.series };
  const twin = data.printings.find((p) => p !== row && p.set_code === row.set_code && p.collector_number === row.collector_number && p.series.length);
  return { row, series: twin?.series || [] };
}

function statCell(label, value, tone = '') {
  return `<div class="cp-stat ${tone}"><span>${label}</span><strong>${value}</strong></div>`;
}
const changeCell = (label, change) => statCell(label, change ? formatPct(change.pct) : '—', change ? (change.pct > 0 ? 'is-up' : change.pct < 0 ? 'is-down' : '') : '');

function render(panel) {
  const { data } = view;
  const today = data.today;
  const { row, series } = seriesOf(data, view.printingId);
  const finishes = ['normal', 'foil', 'etched'].filter((f) => series.some((s) => s.finish === f));
  if (!finishes.includes(view.finish)) view.finish = finishes[0] || 'normal';
  const providers = storeOrder().filter((p) => series.some((s) => s.provider === p && s.finish === view.finish));
  if (!view.providers || ![...view.providers].some((p) => providers.includes(p))) view.providers = new Set(providers.slice(0, 1));

  const main = pickSeries(series.filter((s) => view.providers.has(s.provider)), view.finish, storeOrder());
  const daily = main ? densify(main.points, today - 364, today, main.lastDay) : [];
  const stats = main ? priceStats(daily, main.points) : null;
  const cover = data.coverage;

  panel.innerHTML = `
    <div class="cp">
      ${!cover.days ? `<div class="cp-note"><i class="ph ph-info"></i> No price history ${currentSource().currency === 'EUR' ? 'from Cardmarket ' : ''}has been recorded yet. An admin can backfill 90 days from Settings → Card data.</div>` : ''}
      <div class="cp-tools">
        <div class="seg" role="group" aria-label="Finish">${finishes.map((f) => `<button type="button" class="seg-btn ${f === view.finish ? 'active' : ''}" data-cp-finish="${f}" aria-pressed="${f === view.finish}">${FINISH_LABELS[f]}</button>`).join('') || '<span class="muted cp-empty-seg">No prices</span>'}</div>
        <div class="cp-providers" role="group" aria-label="Stores">${providers.map((p) => `
          <button type="button" class="cp-provider ${view.providers.has(p) ? 'active' : ''}" data-cp-provider="${p}" aria-pressed="${view.providers.has(p)}">
            <span class="chart-swatch" style="background:var(${PROVIDER_COLORS[p]})"></span>${PROVIDER_LABELS[p]}</button>`).join('')}</div>
      </div>
      ${stats ? `<div class="cp-stats">
        ${statCell('Now', formatMoney(stats.latest))}
        ${changeCell('30 days', stats.change30)}
        ${changeCell('90 days', stats.change90)}
        ${statCell('90-day low', formatMoney(stats.low90))}
        ${statCell('90-day high', formatMoney(stats.high90))}
        ${statCell('Lowest we have', stats.allTimeLow ? `${formatMoney(stats.allTimeLow.cents)}<small>${formatDay(stats.allTimeLow.day, { withYear: true })}</small>` : '—')}
      </div>` : ''}
      <div class="cp-chart"></div>
      <h4 class="cd-sub">Across printings</h4>
      <div class="cp-compare">${compareRows(data, today)}</div>
      <h4 class="cd-sub">Reprint risk</h4>
      ${reprintHtml(data.reprint, cover)}
    </div>`;

  const lines = series.filter((s) => s.finish === view.finish && view.providers.has(s.provider))
    .sort((a, b) => storeOrder().indexOf(a.provider) - storeOrder().indexOf(b.provider))
    .map((s) => ({
      name: PROVIDER_LABELS[s.provider],
      color: PROVIDER_COLORS[s.provider],
      area: view.providers.size === 1,
      points: densify(s.points, Math.max(s.points[0]?.[0] ?? today, today - 3649), Math.min(today, s.lastDay), s.lastDay)
        .map((v, i, arr) => [Math.min(today, s.lastDay) - arr.length + 1 + i, v]),
    }));
  const setLabel = row ? `${row.set_name || row.set_code.toUpperCase()} #${row.collector_number}` : 'this printing';
  view.chart = lineChart(panel.querySelector('.cp-chart'), {
    series: lines,
    range: view.range || '3M',
    height: 200,
    onRange: (r) => { view.range = r; },
    empty: `No ${FINISH_LABELS[view.finish].toLowerCase()} price history for ${setLabel} yet`,
    summary: (visible) => {
      if (!visible.length || !stats) return `No price history for ${setLabel}.`;
      return `${FINISH_LABELS[view.finish]} ${setLabel}, ${visible.map((s) => s.name).join(', ')}. ${formatMoney(stats.latest)} now${stats.change30 ? `, ${formatPct(stats.change30.pct)} over 30 days` : ''}${stats.low90 != null ? `; 90-day range ${formatMoney(stats.low90)} to ${formatMoney(stats.high90)}` : ''}.`;
    },
  });
}

function compareRows(data, today) {
  const seen = new Set();
  const rows = [];
  for (const p of data.printings) {
    const key = `${p.set_code}|${p.collector_number}`;
    if (seen.has(key) || !p.series.length) continue;
    seen.add(key);
    const s = pickSeries(p.series, 'normal', storeOrder());
    const daily = densify(s.points, today - 89, today, s.lastDay);
    const stats = priceStats(daily);
    if (stats.latest == null) continue;
    rows.push({ p, s, daily, stats });
  }
  if (!rows.length) return '<p class="muted cp-small">No printing has price history yet.</p>';
  rows.sort((a, b) => a.stats.latest - b.stats.latest);
  const shown = view.showAll ? rows : rows.slice(0, 8);
  return `
    <div class="cp-rows">${shown.map(({ p, s, daily, stats }) => `
      <button type="button" class="cp-row ${p.printing_id === view.printingId ? 'is-selected' : ''}" data-cp-select="${p.printing_id}">
        <span class="cp-row-set"><strong>${esc(p.set_name || p.set_code.toUpperCase())}</strong><small>${esc(p.set_code.toUpperCase())} #${esc(p.collector_number)}${s.finish !== 'normal' ? ` · ${FINISH_LABELS[s.finish]}` : ''}</small></span>
        ${sparkline(daily, { width: 72, height: 22, label: `${p.set_name}: last 90 days`, color: stats.change30 ? (stats.change30.pct > 0 ? '--success' : stats.change30.pct < 0 ? '--danger' : '--text-muted') : '--text-muted' })}
        <span class="cp-row-price">${formatMoney(stats.latest)}</span>
        <span class="cp-row-change ${stats.change30?.pct > 0 ? 'is-up' : stats.change30?.pct < 0 ? 'is-down' : ''}">${stats.change30 ? formatPct(stats.change30.pct) : '—'}</span>
      </button>`).join('')}</div>
    ${rows.length > 8 ? `<button type="button" class="link-btn cp-more" data-cp-more>${view.showAll ? 'Show fewer' : `Show all ${rows.length}`}</button>` : ''}
    <p class="muted cp-small">Cheapest first. 30-day change; normal finish where there is one.</p>`;
}

function reprintHtml(risk, cover) {
  if (!risk) return '';
  const facts = [
    `${risk.printings} paper ${risk.printings === 1 ? 'printing' : 'printings'}`,
    risk.latest ? `latest ${esc(risk.latest.setName)} (${esc(risk.latest.releaseDate.slice(0, 7))})` : null,
    risk.recentReprints ? `${risk.recentReprints} in the last 2 years` : null,
  ].filter(Boolean).join(' · ');
  return `
    <div class="cp-risk" data-level="${risk.level}">
      <div class="cp-risk-label"><i class="ph ${risk.level === 'none' ? 'ph-lock-simple' : risk.level === 'high' ? 'ph-warning' : 'ph-info'}"></i> ${esc(risk.label)}</div>
      <div class="cp-small">${facts}</div>
      ${risk.history ? `<p class="cp-small">${esc(risk.history)}</p>` : ''}
      ${cover.days ? `<p class="muted cp-small">Price history here runs from ${formatDay(cover.firstDay, { withYear: true })} (${cover.days} days captured).</p>` : ''}
    </div>`;
}

/** Fill the panel for a card. Safe to call again when the selected printing changes. */
export async function mountCardPrices(panel, cardId, printingId) {
  if (view?.cardId !== cardId) view = { cardId, data: null, printingId, finish: 'normal', providers: null, showAll: false, range: '3M' };
  view.printingId = printingId;
  view.panel = panel;
  if (!view.data) {
    panel.innerHTML = '<div class="cd-loading"><div class="spinner"></div></div>';
    try {
      view.data = await priceHistoryApi.card(cardId);
    } catch (error) {
      panel.innerHTML = `<div class="cd-empty"><p>Couldn't load price history: ${esc(error.message)}</p></div>`;
      return;
    }
    if (view.cardId !== cardId || view.panel !== panel || !panel.isConnected) return;
  }
  render(panel);
  if (!panel.dataset.cpBound) {
    panel.dataset.cpBound = '1';
    panel.addEventListener('click', (e) => {
      if (!view?.data || !panel.querySelector('.cp')) return;
      const finish = e.target.closest('[data-cp-finish]');
      const provider = e.target.closest('[data-cp-provider]');
      const more = e.target.closest('[data-cp-more]');
      const select = e.target.closest('[data-cp-select]');
      if (finish) {
        view.finish = finish.dataset.cpFinish;
        view.providers = null;
      } else if (provider) {
        const p = provider.dataset.cpProvider;
        if (view.providers.has(p) && view.providers.size > 1) view.providers.delete(p);
        else view.providers.add(p);
      } else if (more) {
        view.showAll = !view.showAll;
      } else if (select) {
        e.stopPropagation();
        panel.dispatchEvent(new CustomEvent('cp-select', { bubbles: true, detail: { printingId: Number(select.dataset.cpSelect) } }));
        return;
      } else {
        return;
      }
      render(panel);
    });
  }
}
