/**
 * Small SVG charts, hand-rolled, no dependencies. Shared by every page that draws one.
 *
 * Colours are CSS custom properties (pass a token name like '--primary'), so every theme in
 * shared/themes.js styles them, and a theme switch restyles a chart without redrawing it.
 * The pure parts (scales, ticks, paths, downsampling) live in chartMath.js and are tested there.
 *
 * API
 * ---
 * lineChart(container, options) -> { update(options), destroy() }
 *   Draws a time-series line (or area) chart with any number of series, a hover crosshair and
 *   tooltip, and optional range chips. Options:
 *     series:   [{ name, points: [[day, value], ...], color: '--primary', area: false, dashed: false }]
 *               day = whole days since 1970-01-01 UTC; a null value breaks the line
 *     ranges:   true for 1M/3M/6M/1Y/All chips (default), false for none, or a list of ids
 *     range:    the chip selected at first (default '3M'); onRange(id) is called when it changes
 *     height:   pixels (default 220)
 *     formatY:  value -> label (default formatMoney, values in cents)
 *     summary:  text for screen readers and the caption under the chart; a function gets
 *               (visibleSeries) and returns text. Charts always have a summary.
 *     empty:    message when no series has a point
 *   Keyboard: the plot is focusable; arrow keys move the crosshair a day (Shift: a week),
 *   Home/End jump to the ends, and the tooltip text is announced.
 *
 * sparkline(values, options) -> SVG markup string
 *   A tiny inline trend for tables and headers. values: numbers (nulls skipped), oldest first.
 *   Options: width (80), height (24), color (token; default by direction: --success up,
 *   --danger down), label (aria-label; required for meaning), area (true).
 *
 * barChart(container, options) -> { update(options), destroy() }
 *   Horizontal bars with labels and values, for breakdowns. Options:
 *     bars: [{ label, value, color?: token, note?: string }], formatValue, summary, max (default
 *     the largest value).
 */
import {
  linearScale, niceTicks, extent, timeTicks, linePath, areaPath, downsample, nearestIndex, RANGES,
  clipToRange, formatMoney, formatDay,
} from './chartMath.js';
import '../styles/charts.css';

const SVG_NS = 'http://www.w3.org/2000/svg';
const PAD = { top: 12, right: 12, bottom: 26, left: 56 };
const MAX_POINTS = 400; // per series, after downsampling
let uid = 0;

const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const cssVar = (token) => (token?.startsWith('--') ? `var(${token})` : token || 'var(--primary)');

// ---------------------------------------------------------------------------------------------
// Line chart
// ---------------------------------------------------------------------------------------------

export function lineChart(container, initial) {
  const id = `chart-${++uid}`;
  let opts = {};
  let range = initial.range || '3M';
  let layout = null; // what the last draw computed, for hover
  let cursor = -1;

  container.classList.add('chart');
  container.innerHTML = `
    <div class="chart-ranges" role="group" aria-label="Time range"></div>
    <div class="chart-plot" tabindex="0" role="img" aria-describedby="${id}-summary">
      <svg class="chart-svg" xmlns="${SVG_NS}" aria-hidden="true"></svg>
      <div class="chart-tooltip hidden" aria-hidden="true"></div>
    </div>
    <p class="chart-summary" id="${id}-summary"></p>
    <div class="sr-only" aria-live="polite" data-live></div>`;
  const rangesEl = container.querySelector('.chart-ranges');
  const plot = container.querySelector('.chart-plot');
  const svg = container.querySelector('svg');
  const tooltip = container.querySelector('.chart-tooltip');
  const live = container.querySelector('[data-live]');
  const summaryEl = container.querySelector('.chart-summary');

  const rangeIds = () => {
    if (opts.ranges === false) return [];
    if (Array.isArray(opts.ranges)) return opts.ranges;
    return RANGES.map(([r]) => r);
  };

  function renderRanges() {
    const ids = rangeIds();
    rangesEl.classList.toggle('hidden', !ids.length);
    rangesEl.innerHTML = ids.map((r) => `<button type="button" class="chart-range ${r === range ? 'active' : ''}" aria-pressed="${r === range}" data-range="${r}">${r}</button>`).join('');
  }

  function visibleSeries() {
    const all = (opts.series || []).filter((s) => s.points?.length);
    const end = Math.max(...all.map((s) => s.points[s.points.length - 1][0]), -Infinity);
    const days = rangeIds().length ? RANGES.find(([r]) => r === range)?.[1] ?? Infinity : Infinity;
    return all.map((s) => ({ ...s, points: clipToRange(s.points, days, end) })).filter((s) => s.points.some(([, y]) => y != null));
  }

  function draw() {
    const width = Math.max(240, plot.clientWidth || container.clientWidth || 480);
    const height = opts.height || 220;
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    svg.setAttribute('width', width);
    svg.setAttribute('height', height);
    const series = visibleSeries();
    const formatY = opts.formatY || ((v) => formatMoney(v, { compact: true }));

    const summary = typeof opts.summary === 'function' ? opts.summary(series) : opts.summary;
    summaryEl.textContent = summary || '';
    summaryEl.classList.toggle('hidden', !summary);
    plot.setAttribute('aria-label', summary || 'Chart');

    if (!series.length) {
      svg.innerHTML = '';
      layout = null;
      tooltip.classList.add('hidden');
      plot.classList.add('is-empty');
      plot.dataset.empty = opts.empty || 'No data yet';
      return;
    }
    plot.classList.remove('is-empty');

    const xs = series.flatMap((s) => s.points.map(([x]) => x));
    const x0 = Math.min(...xs);
    const x1 = Math.max(...xs);
    const [lo, hi] = extent(series.map((s) => s.points));
    // Prices are read for their movement, so the axis fits the data rather than starting at zero
    const yTicks = niceTicks(lo, hi, 4);
    const x = linearScale([x0, x1], [PAD.left, width - PAD.right]);
    const y = linearScale([yTicks.min, yTicks.max], [height - PAD.bottom, PAD.top]);

    const grid = yTicks.ticks.map((t) => `
      <line class="chart-grid" x1="${PAD.left}" x2="${width - PAD.right}" y1="${y(t)}" y2="${y(t)}"></line>
      <text class="chart-axis" x="${PAD.left - 6}" y="${y(t)}" dy="0.32em" text-anchor="end">${esc(formatY(t))}</text>`).join('');
    const xTicks = timeTicks(x0, x1, Math.max(2, Math.floor(width / 90))).map((t) => `
      <text class="chart-axis" x="${x(t.day)}" y="${height - 8}" text-anchor="middle">${esc(t.label)}</text>`).join('');

    const lines = series.map((s, i) => {
      const pts = downsample(s.points, MAX_POINTS).map(([d, v]) => [x(d), y(v)]);
      // downsample drops nulls; draw gaps from the raw points when they're few enough
      const raw = s.points.length <= MAX_POINTS ? s.points.map(([d, v]) => [x(d), v == null ? null : y(v)]) : pts;
      const color = cssVar(s.color || ['--primary', '--info', '--success', '--warning', '--brand-pink'][i % 5]);
      // A point with no neighbour draws no line, so mark it (a series that has only begun, say)
      const lone = raw.filter(([, v], k) => v != null && raw[k - 1]?.[1] == null && raw[k + 1]?.[1] == null);
      return `
        ${s.area ? `<path class="chart-area" d="${areaPath(raw, y(yTicks.min))}" fill="${color}"></path>` : ''}
        <path class="chart-line${s.dashed ? ' is-dashed' : ''}" d="${linePath(raw)}" stroke="${color}"></path>
        ${lone.map(([px, py]) => `<circle class="chart-point" cx="${px}" cy="${py}" r="3.5" fill="${color}"></circle>`).join('')}`;
    }).join('');

    svg.innerHTML = `${grid}${xTicks}${lines}
      <line class="chart-cursor hidden" y1="${PAD.top}" y2="${height - PAD.bottom}"></line>
      <g class="chart-dots"></g>`;

    const days = [...new Set(xs)].sort((a, b) => a - b);
    layout = { x, y, days, series, formatY, width };
    if (cursor >= days.length) cursor = days.length - 1;
    if (cursor >= 0) showCursor(cursor, false);
  }

  function valueOn(points, day) {
    // Step back to the latest point at or before the day (series may be sparse)
    let found = null;
    for (const [d, v] of points) {
      if (d > day) break;
      found = v;
    }
    return found;
  }

  function showCursor(index, announce) {
    if (!layout) return;
    cursor = index;
    const day = layout.days[index];
    const cx = layout.x(day);
    const line = svg.querySelector('.chart-cursor');
    line.setAttribute('x1', cx);
    line.setAttribute('x2', cx);
    line.classList.remove('hidden');
    const rows = layout.series.map((s, i) => ({ s, i, v: valueOn(s.points, day) }));
    svg.querySelector('.chart-dots').innerHTML = rows.filter((r) => r.v != null).map(({ s, i, v }) => `
      <circle class="chart-dot" cx="${cx}" cy="${layout.y(v)}" r="3.5" fill="${cssVar(s.color || ['--primary', '--info', '--success', '--warning', '--brand-pink'][i % 5])}"></circle>`).join('');
    const value = (v) => (opts.formatTooltip || ((n) => formatMoney(n)))(v);
    tooltip.innerHTML = `<div class="chart-tooltip-date">${esc(formatDay(day, { withYear: true }))}</div>${rows.map(({ s, i, v }) => `
      <div class="chart-tooltip-row"><span class="chart-swatch" style="background:${cssVar(s.color || ['--primary', '--info', '--success', '--warning', '--brand-pink'][i % 5])}"></span>
      <span>${esc(s.name)}</span><strong>${v != null ? esc(value(v)) : '—'}</strong></div>`).join('')}`;
    tooltip.classList.remove('hidden');
    const tipWidth = tooltip.offsetWidth || 160;
    const left = cx + 12 + tipWidth > layout.width ? cx - 12 - tipWidth : cx + 12;
    tooltip.style.left = `${Math.max(0, left)}px`;
    if (announce) live.textContent = `${formatDay(day, { withYear: true })}: ${rows.map(({ s, v }) => `${s.name} ${v != null ? value(v) : 'no price'}`).join(', ')}`;
  }

  function hideCursor() {
    cursor = -1;
    tooltip.classList.add('hidden');
    svg.querySelector('.chart-cursor')?.classList.add('hidden');
    const dots = svg.querySelector('.chart-dots');
    if (dots) dots.innerHTML = '';
  }

  plot.addEventListener('pointermove', (e) => {
    if (!layout) return;
    const rect = svg.getBoundingClientRect();
    const px = ((e.clientX - rect.left) / rect.width) * layout.width;
    showCursor(nearestIndex(layout.days, layout.x.invert(px)), false);
  });
  plot.addEventListener('pointerleave', () => {
    if (document.activeElement !== plot) hideCursor();
  });
  plot.addEventListener('focus', () => {
    if (layout && cursor < 0) showCursor(layout.days.length - 1, true);
  });
  plot.addEventListener('blur', hideCursor);
  plot.addEventListener('keydown', (e) => {
    if (!layout) return;
    const last = layout.days.length - 1;
    const step = e.shiftKey ? 7 : 1;
    const moves = { ArrowLeft: -step, ArrowRight: step, Home: -Infinity, End: Infinity };
    if (!(e.key in moves)) return;
    e.preventDefault();
    const next = Math.min(last, Math.max(0, (cursor < 0 ? last : cursor) + moves[e.key]));
    showCursor(next, true);
  });
  rangesEl.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-range]');
    if (!btn || btn.dataset.range === range) return;
    range = btn.dataset.range;
    cursor = -1;
    renderRanges();
    draw();
    opts.onRange?.(range);
  });

  const resize = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => draw()) : null;
  resize?.observe(plot);

  function update(next) {
    opts = { ...opts, ...next };
    if (next.range) range = next.range;
    renderRanges();
    draw();
  }
  update(initial);

  return {
    update,
    get range() {
      return range;
    },
    destroy() {
      resize?.disconnect();
      container.innerHTML = '';
      container.classList.remove('chart');
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Sparkline
// ---------------------------------------------------------------------------------------------

export function sparkline(values, { width = 80, height = 24, color = null, label = '', area = true } = {}) {
  const points = (values || []).map((v, i) => [i, v]).filter(([, v]) => v != null);
  if (points.length < 2) return `<span class="sparkline is-empty" style="width:${width}px;height:${height}px" role="img" aria-label="${esc(label || 'Not enough history')}"></span>`;
  const [lo, hi] = extent([points]);
  const x = linearScale([points[0][0], points[points.length - 1][0]], [1, width - 1]);
  const y = linearScale([lo, hi], [height - 2, 2]);
  const pts = downsample(points, Math.max(8, width)).map(([i, v]) => [x(i), y(v)]);
  const first = points[0][1];
  const last = points[points.length - 1][1];
  const stroke = cssVar(color || (last > first ? '--success' : last < first ? '--danger' : '--text-muted'));
  return `<svg class="sparkline" xmlns="${SVG_NS}" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(label)}">
    ${area ? `<path class="sparkline-area" d="${areaPath(pts, height)}" fill="${stroke}"></path>` : ''}
    <path class="sparkline-line" d="${linePath(pts)}" stroke="${stroke}"></path>
  </svg>`;
}

// ---------------------------------------------------------------------------------------------
// Bar chart
// ---------------------------------------------------------------------------------------------

export function barChart(container, initial) {
  let opts = {};
  container.classList.add('chart', 'chart-bars-wrap');

  function draw() {
    const bars = opts.bars || [];
    const format = opts.formatValue || ((v) => formatMoney(v));
    const max = opts.max ?? Math.max(1, ...bars.map((b) => Math.abs(b.value)));
    const summary = typeof opts.summary === 'function' ? opts.summary(bars) : opts.summary;
    container.innerHTML = `
      <ul class="chart-bars" aria-label="${esc(summary || 'Bar chart')}">
        ${bars.map((b) => `
          <li class="chart-bar" tabindex="0" aria-label="${esc(`${b.label}: ${format(b.value)}${b.note ? `, ${b.note}` : ''}`)}">
            <span class="chart-bar-label" title="${esc(b.label)}">${esc(b.label)}</span>
            <span class="chart-bar-track"><span class="chart-bar-fill" style="width:${Math.max(0.5, (Math.abs(b.value) / max) * 100)}%;background:${cssVar(b.color || '--primary')}"></span></span>
            <span class="chart-bar-value">${esc(format(b.value))}${b.note ? `<small>${esc(b.note)}</small>` : ''}</span>
          </li>`).join('')}
      </ul>
      ${summary ? `<p class="chart-summary">${esc(summary)}</p>` : ''}`;
  }

  function update(next) {
    opts = { ...opts, ...next };
    draw();
  }
  update(initial);
  return {
    update,
    destroy() {
      container.innerHTML = '';
      container.classList.remove('chart', 'chart-bars-wrap');
    },
  };
}
