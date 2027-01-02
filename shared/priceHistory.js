/**
 * Price history: how it's stored, and the arithmetic done on it. Pure functions, shared by the
 * server (capture, value snapshots, watch alerts) and the client (charts, buy signals).
 *
 * Storage model
 * -------------
 * A *series* is one printing's retail price from one provider in one finish, e.g. "tcgplayer
 * foil for printing X". Its history is stored as *change points*: a point [day, cents] is kept
 * only when the price differs from the previous stored point. The price on any day is the latest
 * point at or before it (a step function), up to the series' `lastDay`, the last day a price was
 * seen. After that the series is unknown, not flat.
 *
 * Most prices don't move day to day, so this keeps about 1 point in 7 (measured on MTGJSON's
 * AllPrices.json, December 2026: 41M daily USD points over 90 days became 6M change points).
 *
 * Days are whole days since 1970-01-01 UTC. Prices are integer cents.
 */
import { formatMoneyIn } from './currency.js';

export const DAY_MS = 86_400_000;

// Small integer codes keep the history table compact. Never renumber these.
export const PROVIDER_CODES = { tcgplayer: 1, cardkingdom: 2, manapool: 3, cardmarket: 4 };
export const PROVIDER_NAMES = { 1: 'tcgplayer', 2: 'cardkingdom', 3: 'manapool', 4: 'cardmarket' };
export const PROVIDER_LABELS = { tcgplayer: 'TCGplayer', cardkingdom: 'Card Kingdom', manapool: 'Mana Pool', cardmarket: 'Cardmarket' };
// Dollar providers in the order the app prefers them, matching the default price source on the server
export const USD_PROVIDERS = ['tcgplayer', 'cardkingdom', 'manapool'];

// MTGJSON price types. owned_printings calls the plain finish 'nonfoil'; prices call it 'normal'.
export const FINISH_CODES = { normal: 0, foil: 1, etched: 2 };
export const FINISH_NAMES = { 0: 'normal', 1: 'foil', 2: 'etched' };
export const finishCode = (finish) => FINISH_CODES[finish === 'nonfoil' ? 'normal' : finish] ?? 0;

// --------------------------------------------------------------------------------------------
// Days and cents
// --------------------------------------------------------------------------------------------

/** 'YYYY-MM-DD' (or a Date, or a timestamp) to a day number. */
export function dayFromDate(value) {
  if (typeof value === 'string') {
    const [y, m, d] = value.slice(0, 10).split('-').map(Number);
    return Math.floor(Date.UTC(y, m - 1, d) / DAY_MS);
  }
  const ms = value instanceof Date ? value.getTime() : Number(value);
  return Math.floor(ms / DAY_MS);
}

/** A day number to 'YYYY-MM-DD'. */
export function dateFromDay(day) {
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}

export const todayDay = (now = Date.now()) => dayFromDate(now);

/** Dollars to whole cents. Null, zero, negative or non-numbers give null: no price. */
export function toCents(price) {
  const n = Number(price);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.round(n * 100);
}

// --------------------------------------------------------------------------------------------
// Step series
// --------------------------------------------------------------------------------------------

/** Index of the last point at or before `day`, or -1. Points are [day, cents], sorted by day. */
function indexAtOrBefore(points, day) {
  let lo = 0;
  let hi = points.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid][0] <= day) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found;
}

/**
 * The price on a day: the latest point at or before it. Null before the first point and after
 * `lastDay` (when given), because then we simply don't know.
 */
export function valueAt(points, day, lastDay = Infinity) {
  if (!points?.length || day > lastDay) return null;
  const i = indexAtOrBefore(points, day);
  return i === -1 ? null : points[i][1];
}

/** One value per day from `fromDay` to `toDay` inclusive, null where unknown. */
export function densify(points, fromDay, toDay, lastDay = Infinity) {
  const out = new Array(Math.max(0, toDay - fromDay + 1)).fill(null);
  if (!points?.length || !out.length) return out;
  let i = indexAtOrBefore(points, fromDay);
  let current = i === -1 ? null : points[i][1];
  i += 1;
  for (let d = fromDay; d <= toDay; d++) {
    while (i < points.length && points[i][0] <= d) {
      current = points[i][1];
      i++;
    }
    out[d - fromDay] = d > lastDay ? null : current;
  }
  return out;
}

/** Drop points that repeat the price before them. They change nothing in a step series. */
export function compactPoints(points) {
  const out = [];
  for (const point of points) {
    if (out.length && out[out.length - 1][1] === point[1]) continue;
    out.push(point);
  }
  return out;
}

/** Daily values (oldest first, nulls for missing days) as change points from `fromDay`. */
export function pointsFromDaily(values, fromDay) {
  const points = [];
  values.forEach((cents, i) => {
    if (cents != null) points.push([fromDay + i, cents]);
  });
  return compactPoints(points);
}

/**
 * Merge newly observed prices into a stored series.
 *
 * `existing` are the stored change points and `lastDay` the last day the series was seen.
 * `incoming` are observations [day, cents] sorted by day: a whole backfill, or just today.
 * Observations win on their own days. The danger is the days just after the last observation,
 * which an older stored point was covering: writing an observation in front of it would
 * silently change them. So when the series is known past the observations, the price on the
 * next day is pinned with an explicit point first.
 *
 * Returns the full new list of points (compacted) and the new lastDay.
 */
export function mergeSeries(existing, incoming, lastDay = null) {
  if (!incoming.length) return { points: existing.slice(), lastDay };
  const byDay = new Map(existing.map(([day, cents]) => [day, cents]));
  const last = incoming[incoming.length - 1][0];

  if (lastDay != null && lastDay > last && !byDay.has(last + 1)) {
    const carried = valueAt(existing, last + 1, lastDay);
    if (carried != null) byDay.set(last + 1, carried);
  }
  for (const [day, cents] of incoming) byDay.set(day, cents);

  const points = compactPoints([...byDay.entries()].sort((a, b) => a[0] - b[0]));
  return { points, lastDay: lastDay == null ? last : Math.max(lastDay, last) };
}

/** What to write to turn stored points into new ones: days to delete and points to upsert. */
export function diffPoints(oldPoints, newPoints) {
  const before = new Map(oldPoints.map(([day, cents]) => [day, cents]));
  const after = new Map(newPoints.map(([day, cents]) => [day, cents]));
  const remove = [];
  const upsert = [];
  for (const day of before.keys()) if (!after.has(day)) remove.push(day);
  for (const [day, cents] of after) if (before.get(day) !== cents) upsert.push([day, cents]);
  return { remove, upsert };
}

// --------------------------------------------------------------------------------------------
// Choosing a series
// --------------------------------------------------------------------------------------------

// Finish fallbacks match ownedPriceSql: a foil copy with no foil price is valued at the printing's
// plain price, an etched one at etched, then foil, then plain.
const FINISH_FALLBACKS = {
  normal: ['normal', 'foil', 'etched'],
  nonfoil: ['normal', 'foil', 'etched'],
  foil: ['foil', 'normal', 'etched'],
  etched: ['etched', 'foil', 'normal'],
};

/**
 * The series that prices a copy: the preferred finish first, and within a finish the first
 * provider in the order given (the price source's). `series` is a list of { provider, finish, ... } with names.
 */
export function pickSeries(series, finish = 'normal', providers = USD_PROVIDERS) {
  for (const f of FINISH_FALLBACKS[finish] || FINISH_FALLBACKS.normal) {
    for (const provider of providers) {
      const hit = series.find((s) => s.provider === provider && s.finish === f);
      if (hit) return hit;
    }
  }
  return null;
}

/**
 * Per day, the cheapest of several daily value arrays (e.g. every printing of a card): what the
 * cheapest copy cost that day. Null on days none of them has a price.
 */
export function cheapestDaily(arrays) {
  if (!arrays.length) return [];
  const length = Math.max(...arrays.map((a) => a.length));
  const out = new Array(length).fill(null);
  for (const values of arrays) {
    values.forEach((v, i) => {
      if (v != null && (out[i] == null || v < out[i])) out[i] = v;
    });
  }
  return out;
}

/**
 * Sum holdings into one value per day. Each holding is { quantity, daily } with daily values
 * aligned to the same days. A holding with no price on a day adds nothing that day.
 */
export function sumDaily(holdings, length) {
  const out = new Array(length).fill(0);
  const priced = new Array(length).fill(0);
  for (const { quantity, daily } of holdings) {
    for (let i = 0; i < length; i++) {
      const v = daily[i];
      if (v != null) {
        out[i] += v * quantity;
        priced[i] += quantity;
      }
    }
  }
  return { values: out, priced };
}

// --------------------------------------------------------------------------------------------
// Statistics
// --------------------------------------------------------------------------------------------

const lastKnown = (values) => {
  for (let i = values.length - 1; i >= 0; i--) if (values[i] != null) return { value: values[i], index: i };
  return null;
};

/** Change from `days` ago to the latest value, in cents and percent. Null if either is unknown. */
export function changeOver(values, days) {
  const latest = lastKnown(values);
  if (!latest) return null;
  const then = values[latest.index - days];
  if (then == null || then <= 0) return null;
  const cents = latest.value - then;
  return { from: then, to: latest.value, cents, pct: (cents / then) * 100 };
}

/** Lowest and highest known value in the last `days` entries, with how many days back each was. */
export function rangeOver(values, days = values.length) {
  const start = Math.max(0, values.length - days);
  let low = null;
  let high = null;
  for (let i = start; i < values.length; i++) {
    const v = values[i];
    if (v == null) continue;
    if (!low || v < low.value) low = { value: v, daysAgo: values.length - 1 - i };
    if (!high || v > high.value) high = { value: v, daysAgo: values.length - 1 - i };
  }
  return low ? { low, high } : null;
}

/** How many entries have a value. */
export const knownDays = (values) => values.reduce((n, v) => n + (v != null ? 1 : 0), 0);

/**
 * The numbers shown next to a price chart. `daily` runs oldest to newest and ends today.
 * `allPoints` are the series' stored points, for the all-time low we have.
 */
export function priceStats(daily, allPoints = []) {
  let allTimeLow = null;
  for (const [day, cents] of allPoints) {
    if (!allTimeLow || cents < allTimeLow.cents) allTimeLow = { cents, day };
  }
  const range90 = rangeOver(daily, 90);
  return {
    latest: lastKnown(daily)?.value ?? null,
    change7: changeOver(daily, 7),
    change30: changeOver(daily, 30),
    change90: changeOver(daily, 90),
    low90: range90?.low.value ?? null,
    high90: range90?.high.value ?? null,
    allTimeLow,
    knownDays: knownDays(daily),
  };
}

// --------------------------------------------------------------------------------------------
// Buy signals
// --------------------------------------------------------------------------------------------

// Below these, a move is noise: a 10 cent card going to 13 cents is "up 30%".
const MIN_SIGNAL_PRICE = 50; // cents
const MIN_SIGNAL_MOVE = 25; // cents
const MIN_HISTORY_DAYS = 21;

/**
 * Whether now looks like a good time to buy, from a card's daily prices (oldest first, ending
 * today, ideally 90 days). Returns null when there isn't enough history to say anything.
 *
 * kind: 'low' (at its lowest in the window), 'down' (fell over 30 days), 'rising' (climbed over
 * 14 days), or 'steady'. `score` orders a "best time to buy" sort: higher is better.
 */
export function buySignal(daily) {
  const latest = lastKnown(daily);
  if (!latest || knownDays(daily) < MIN_HISTORY_DAYS) return null;
  const price = latest.value;
  const month = changeOver(daily, 30);
  const fortnight = changeOver(daily, 14);
  const range = rangeOver(daily);
  const meaningful = (change) => change && Math.abs(change.cents) >= MIN_SIGNAL_MOVE && price >= MIN_SIGNAL_PRICE;

  // Score: how far below its recent average it is, in percent. Positive means cheaper than usual.
  const known = daily.filter((v) => v != null);
  const average = known.reduce((a, b) => a + b, 0) / known.length;
  const score = ((average - price) / average) * 100;
  const base = { price, score, change30: month, change14: fortnight, low: range.low.value, high: range.high.value, days: known.length };

  const spread = range.high.value - range.low.value;
  if (price <= range.low.value && spread >= MIN_SIGNAL_MOVE && spread / range.high.value >= 0.05 && price >= MIN_SIGNAL_PRICE) {
    return { ...base, kind: 'low', label: `At ${known.length >= 80 ? '90' : known.length}-day low` };
  }
  if (meaningful(month) && month.pct <= -10) {
    return { ...base, kind: 'down', label: `Down ${Math.round(-month.pct)}% this month` };
  }
  if (meaningful(fortnight) && fortnight.pct >= 15) {
    return { ...base, kind: 'rising', label: `Rising, up ${Math.round(fortnight.pct)}% in 2 weeks` };
  }
  return { ...base, kind: 'steady', label: 'Steady' };
}

// --------------------------------------------------------------------------------------------
// Percent-move watches
// --------------------------------------------------------------------------------------------

/**
 * Check a movement rule against daily prices (oldest first, ending today).
 *
 * - { type: 'pct', pct: -15, windowDays: 7 }: alert when the latest price is at least 15% below
 *   the highest price in the last 7 days (a negative pct watches drops, a positive one rises,
 *   measured from the lowest price in the window).
 * - { type: 'new_low', windowDays: 30 }: alert when the latest price is lower than every price
 *   in the 30 days before it.
 *
 * Returns { hit, latest, reference, pct } or null when there's no price to judge.
 */
export function evaluateMoveRule(rule, daily) {
  const latest = lastKnown(daily);
  if (!latest) return null;
  const window = Math.max(1, Math.round(rule.windowDays || 7));
  const before = daily.slice(Math.max(0, latest.index - window), latest.index).filter((v) => v != null);
  if (!before.length) return { hit: false, latest: latest.value, reference: null, pct: null };

  if (rule.type === 'new_low') {
    const reference = Math.min(...before);
    return { hit: latest.value < reference, latest: latest.value, reference, pct: ((latest.value - reference) / reference) * 100 };
  }

  const pct = Number(rule.pct);
  if (!Number.isFinite(pct) || pct === 0) return null;
  const reference = pct < 0 ? Math.max(...before) : Math.min(...before);
  const moved = ((latest.value - reference) / reference) * 100;
  const hit = pct < 0 ? moved <= pct : moved >= pct;
  return { hit, latest: latest.value, reference, pct: moved };
}

// --------------------------------------------------------------------------------------------
// Movers
// --------------------------------------------------------------------------------------------

/**
 * Biggest gains and losses over a window. Each holding is { key, quantity, daily, ...rest }
 * with daily values ending today. Moves are per holding (price change times quantity).
 * Returns { gainers, losers }, each sorted biggest first, by dollars or by percent.
 */
export function topMovers(holdings, windowDays, { by = 'cents', limit = 10, minPrice = MIN_SIGNAL_PRICE } = {}) {
  const moves = [];
  for (const holding of holdings) {
    const change = changeOver(holding.daily, windowDays);
    if (!change || change.cents === 0) continue;
    if (Math.max(change.from, change.to) < minPrice) continue;
    const { daily, ...rest } = holding;
    moves.push({ ...rest, from: change.from, to: change.to, pct: change.pct, each: change.cents, total: change.cents * (holding.quantity || 1) });
  }
  const metric = by === 'pct' ? (m) => m.pct : (m) => m.total;
  return {
    gainers: moves.filter((m) => m.each > 0).sort((a, b) => metric(b) - metric(a)).slice(0, limit),
    losers: moves.filter((m) => m.each < 0).sort((a, b) => metric(a) - metric(b)).slice(0, limit),
  };
}

// --------------------------------------------------------------------------------------------
// Reprint risk
// --------------------------------------------------------------------------------------------

const monthYear = (date) => new Date(`${date.slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });

/**
 * A plain-language read on reprints for one card.
 *
 * `printings`: [{ setName, releaseDate 'YYYY-MM-DD' }] for the card's paper printings, one per set.
 * `daily`: the card's cheapest-copy price per day, ending today (may be empty).
 * Says only what the data shows: past reprints inside our price history are described with the
 * actual before/after prices in `currency`, and anything outside it is left unclaimed.
 */
export function reprintRisk({ printings = [], isReserved = false, daily = [], today = todayDay(), currency = 'USD' }) {
  const sets = new Map();
  for (const p of printings) {
    if (!p.releaseDate) continue;
    const existing = sets.get(p.setName);
    if (!existing || p.releaseDate < existing.releaseDate) sets.set(p.setName, p);
  }
  const list = [...sets.values()].sort((a, b) => a.releaseDate.localeCompare(b.releaseDate));
  const released = list.filter((p) => dayFromDate(p.releaseDate) <= today);
  const upcoming = list.filter((p) => dayFromDate(p.releaseDate) > today);
  const latest = released[released.length - 1] || null;
  const twoYearsAgo = today - 730;
  const recent = released.filter((p) => dayFromDate(p.releaseDate) > twoYearsAgo);
  // The first printing isn't a reprint
  const recentReprints = released.length > 1 ? recent.filter((p) => p !== released[0]).length : 0;

  // Reprints that landed inside our history, with two weeks either side to compare
  const historyStart = today - daily.length + 1;
  const observed = [];
  for (const p of released.slice(1)) {
    const day = dayFromDate(p.releaseDate);
    const beforeIdx = day - 14 - historyStart;
    const afterIdx = Math.min(day + 30, today) - historyStart;
    if (beforeIdx < 0 || day + 14 > today) continue;
    const before = daily[beforeIdx];
    const after = daily[afterIdx];
    if (before == null || after == null) continue;
    observed.push({ setName: p.setName, releaseDate: p.releaseDate, before, after, pct: ((after - before) / before) * 100 });
  }

  let level;
  let label;
  if (isReserved) {
    level = 'none';
    label = 'On the Reserved List: Wizards has promised never to reprint it.';
  } else if (upcoming.length) {
    level = 'high';
    label = `Being reprinted in ${upcoming[0].setName} (${monthYear(upcoming[0].releaseDate)}).`;
  } else if (recentReprints >= 2) {
    level = 'high';
    label = `Reprinted ${recentReprints}× in the last 2 years.`;
  } else if (recentReprints === 1) {
    level = 'medium';
    label = 'Reprinted once in the last 2 years.';
  } else if (released.length <= 1) {
    level = 'unknown';
    label = released.length ? 'Printed once so far.' : 'No paper printings.';
  } else {
    level = 'low';
    label = latest ? `Not reprinted since ${monthYear(latest.releaseDate)}.` : 'No recent reprints.';
  }

  const money = (cents) => formatMoneyIn(currency, cents / 100, 'en-US');
  let history;
  if (observed.length) {
    history = observed.map((o) => `After ${o.setName} came out, the cheapest copy went from ${money(o.before)} to ${money(o.after)} (${o.pct >= 0 ? '+' : ''}${Math.round(o.pct)}%).`).join(' ');
  } else if (released.length > 1) {
    history = `Our price history covers ${knownDays(daily)} days, which doesn't include a reprint of this card, so we can't say how its price reacted.`;
  } else {
    history = null;
  }

  return {
    level,
    label,
    history,
    printings: released.length,
    recentReprints,
    latest: latest ? { setName: latest.setName, releaseDate: latest.releaseDate } : null,
    upcoming: upcoming.map((p) => ({ setName: p.setName, releaseDate: p.releaseDate })),
    observed,
  };
}
