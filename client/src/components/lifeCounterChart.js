/**
 * Life over time as a small SVG line chart: one stepped line per player, from a life log
 * (shared/lifeCounter.js lifeLog(), or a logged game's life_log). Used on the counter's end screen
 * and a logged game's details.
 */
import { lifeSeries } from '../../../shared/lifeCounter.js';

const escapeHtml = (text) => String(text ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/**
 * colors: a CSS color per player (same order as log.players). Options: highlight (player index
 * drawn on top and thicker), width/height of the drawing in SVG units.
 */
export function lifeChart(log, colors, { highlight = -1, width = 320, height = 120 } = {}) {
  const { series, end } = lifeSeries(log);
  if (!series.length) return '';
  const pad = { l: 26, r: 8, t: 8, b: 16 };
  const all = series.flat().map(([, v]) => v);
  const max = Math.max(1, ...all);
  const min = Math.min(0, ...all);
  const span = Math.max(1, end);
  const x = (sec) => pad.l + ((width - pad.l - pad.r) * sec) / span;
  const y = (v) => pad.t + ((height - pad.t - pad.b) * (max - v)) / (max - min || 1);
  const path = (points) => {
    // Stepped: a total holds until it changes, then carries on to the end
    let d = `M${x(points[0][0]).toFixed(1)} ${y(points[0][1]).toFixed(1)}`;
    for (let k = 1; k < points.length; k++) d += `H${x(points[k][0]).toFixed(1)}V${y(points[k][1]).toFixed(1)}`;
    return `${d}H${x(span).toFixed(1)}`;
  };
  const order = series.map((_, i) => i).sort((a, b) => (a === highlight) - (b === highlight));
  const lines = order.map((i) => `<path d="${path(series[i])}" fill="none" stroke="${escapeHtml(colors[i] || 'currentColor')}" stroke-width="${i === highlight ? 2.6 : 1.6}" stroke-linejoin="round" stroke-linecap="round" opacity="${highlight < 0 || i === highlight ? 1 : 0.7}"><title>${escapeHtml(log.players[i] || '')}</title></path>`).join('');
  const minutes = Math.round(span / 60);
  return `<svg class="lc-chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="Life over the game">
    <line x1="${pad.l}" x2="${width - pad.r}" y1="${y(0).toFixed(1)}" y2="${y(0).toFixed(1)}" class="lc-chart-zero"/>
    <text x="${pad.l - 4}" y="${(y(max) + 4).toFixed(1)}" text-anchor="end" class="lc-chart-label">${max}</text>
    <text x="${pad.l - 4}" y="${(y(0) + 4).toFixed(1)}" text-anchor="end" class="lc-chart-label">0</text>
    <text x="${width - pad.r}" y="${height - 2}" text-anchor="end" class="lc-chart-label">${minutes ? `${minutes} min` : `${span} s`}</text>
    ${lines}
  </svg>`;
}
