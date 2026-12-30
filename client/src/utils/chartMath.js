/**
 * The arithmetic behind client/src/utils/charts.js: scales, ticks, SVG paths and downsampling.
 * No DOM here, so it's unit tested (chartMath.test.js).
 *
 * The x axis is in whole days (days since 1970-01-01 UTC, as in shared/priceHistory.js); y is any
 * number, prices being cents.
 */

import { currencySymbol } from './priceSource.js';

const DAY_MS = 86_400_000;

/** A linear scale from a domain to a range, with invert. A flat domain maps to the range's middle. */
export function linearScale([d0, d1], [r0, r1]) {
  const span = d1 - d0;
  const scale = (v) => (span === 0 ? (r0 + r1) / 2 : r0 + ((v - d0) / span) * (r1 - r0));
  scale.invert = (r) => (r1 === r0 ? d0 : d0 + ((r - r0) / (r1 - r0)) * span);
  scale.domain = [d0, d1];
  scale.range = [r0, r1];
  return scale;
}

/** A "nice" step near span / count: 1, 2, 2.5 or 5 times a power of ten. */
export function niceStep(span, count = 5) {
  if (!(span > 0)) return 1;
  const raw = span / Math.max(1, count);
  const power = 10 ** Math.floor(Math.log10(raw));
  const unit = raw / power;
  const nice = unit <= 1 ? 1 : unit <= 2 ? 2 : unit <= 2.5 ? 2.5 : unit <= 5 ? 5 : 10;
  return nice * power;
}

/** Round tick values covering [min, max], with the domain widened to the outer ticks. */
export function niceTicks(min, max, count = 5) {
  if (min === max) {
    const pad = Math.abs(min) * 0.1 || 1;
    min -= pad;
    max += pad;
  }
  const step = niceStep(max - min, count);
  const start = Math.floor(min / step) * step;
  const end = Math.ceil(max / step) * step;
  const ticks = [];
  for (let v = start; v <= end + step / 2; v += step) ticks.push(Math.round(v * 1e6) / 1e6);
  return { ticks, min: start, max: end, step };
}

/** The smallest and largest non-null y across series of [x, y] points, or null if none. */
export function extent(seriesList) {
  let min = Infinity;
  let max = -Infinity;
  for (const points of seriesList) {
    for (const [, y] of points) {
      if (y == null) continue;
      if (y < min) min = y;
      if (y > max) max = y;
    }
  }
  return min === Infinity ? null : [min, max];
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dateOf = (day) => new Date(day * DAY_MS);

/** Short date for a day: "Dec 3", or "Dec 3, 2026" with withYear. */
export function formatDay(day, { withYear = false } = {}) {
  const d = dateOf(day);
  const text = `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
  return withYear ? `${text}, ${d.getUTCFullYear()}` : text;
}

/**
 * Date ticks between two days: days, weeks, months or years depending on the span, at most
 * about `max` of them. Returns [{ day, label }].
 */
export function timeTicks(fromDay, toDay, max = 6) {
  const span = toDay - fromDay;
  if (span <= 0) return [{ day: fromDay, label: formatDay(fromDay) }];
  const ticks = [];
  if (span <= max * 7) {
    // Days or weeks
    const step = span <= max ? 1 : 7 * Math.ceil(span / 7 / max);
    for (let d = toDay; d >= fromDay; d -= step) ticks.unshift({ day: d, label: formatDay(d) });
    return ticks;
  }
  // Month starts, every n months
  const months = span / 30.44;
  const every = [1, 2, 3, 6, 12, 24].find((n) => months / n <= max) || 24;
  const start = dateOf(fromDay);
  let y = start.getUTCFullYear();
  let m = start.getUTCMonth() + 1;
  if (m > 11) {
    m = 0;
    y += 1;
  }
  while (true) {
    const day = Math.floor(Date.UTC(y, m, 1) / DAY_MS);
    if (day > toDay) break;
    if (m % every === 0 || every === 1) {
      const label = m === 0 || every >= 12 ? String(y) : MONTHS[m];
      ticks.push({ day, label });
    }
    m += 1;
    if (m > 11) {
      m = 0;
      y += 1;
    }
  }
  return ticks;
}

/** An SVG path through [x, y] pixel points. A null y breaks the line. */
export function linePath(points) {
  let path = '';
  let pen = false;
  for (const [x, y] of points) {
    if (y == null || Number.isNaN(y)) {
      pen = false;
      continue;
    }
    path += `${pen ? 'L' : 'M'}${round(x)},${round(y)}`;
    pen = true;
  }
  return path;
}

/** A closed area under each unbroken run of the line, down to `baseY`. */
export function areaPath(points, baseY) {
  let path = '';
  let run = [];
  const flush = () => {
    if (run.length) {
      path += `M${round(run[0][0])},${round(baseY)}${run.map(([x, y]) => `L${round(x)},${round(y)}`).join('')}L${round(run[run.length - 1][0])},${round(baseY)}Z`;
    }
    run = [];
  };
  for (const point of points) {
    if (point[1] == null || Number.isNaN(point[1])) flush();
    else run.push(point);
  }
  flush();
  return path;
}

const round = (n) => Math.round(n * 10) / 10;

/**
 * Downsample [x, y] points to about `threshold` with Largest-Triangle-Three-Buckets, which keeps
 * peaks and dips that plain striding would skip. Null points are dropped first.
 */
export function downsample(points, threshold) {
  const data = points.filter((p) => p[1] != null);
  if (threshold >= data.length || threshold < 3) return data;
  const out = [data[0]];
  const every = (data.length - 2) / (threshold - 2);
  let a = 0;
  for (let i = 0; i < threshold - 2; i++) {
    const start = Math.floor((i + 1) * every) + 1;
    const end = Math.min(Math.floor((i + 2) * every) + 1, data.length);
    let avgX = 0;
    let avgY = 0;
    for (let j = start; j < end; j++) {
      avgX += data[j][0];
      avgY += data[j][1];
    }
    const n = Math.max(1, end - start);
    avgX /= n;
    avgY /= n;
    const rangeStart = Math.floor(i * every) + 1;
    const rangeEnd = Math.floor((i + 1) * every) + 1;
    let best = rangeStart;
    let bestArea = -1;
    for (let j = rangeStart; j < rangeEnd; j++) {
      const area = Math.abs((data[a][0] - avgX) * (data[j][1] - data[a][1]) - (data[a][0] - data[j][0]) * (avgY - data[a][1]));
      if (area > bestArea) {
        bestArea = area;
        best = j;
      }
    }
    out.push(data[best]);
    a = best;
  }
  out.push(data[data.length - 1]);
  return out;
}

/** Index of the item whose x is nearest to x, in a list sorted by x. */
export function nearestIndex(xs, x) {
  if (!xs.length) return -1;
  let lo = 0;
  let hi = xs.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (xs[mid] <= x) lo = mid;
    else hi = mid;
  }
  return Math.abs(xs[hi] - x) < Math.abs(xs[lo] - x) ? hi : lo;
}

/** The range chips and how many days each covers. */
export const RANGES = [
  ['1M', 30],
  ['3M', 90],
  ['6M', 182],
  ['1Y', 365],
  ['All', Infinity],
];

/** Points inside the last `days` days ending at `end`. */
export function clipToRange(points, days, end) {
  if (!Number.isFinite(days)) return points;
  const from = end - days + 1;
  return points.filter(([x]) => x >= from && x <= end);
}

/** Cents as "$1,234.56", or "$1.2k" when compact; in the price source's currency unless told otherwise. */
export function formatMoney(cents, { compact = false, symbol = currencySymbol() } = {}) {
  if (cents == null || Number.isNaN(cents)) return '—';
  const dollars = cents / 100;
  if (compact && Math.abs(dollars) >= 1000) {
    return `${dollars < 0 ? '-' : ''}${symbol}${(Math.abs(dollars) / 1000).toFixed(Math.abs(dollars) >= 10_000 ? 0 : 1)}k`;
  }
  const abs = Math.abs(dollars).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${dollars < 0 ? '-' : ''}${symbol}${abs}`;
}

/** A signed percent: "+12%", "-3.5%". */
export function formatPct(pct, digits = null) {
  if (pct == null || !Number.isFinite(pct)) return '—';
  const d = digits ?? (Math.abs(pct) < 10 ? 1 : 0);
  const text = Math.abs(pct).toFixed(d).replace(/\.0$/, '');
  return `${pct > 0 ? '+' : pct < 0 ? '-' : ''}${text}%`;
}
