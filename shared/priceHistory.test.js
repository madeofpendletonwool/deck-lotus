import test from 'node:test';
import assert from 'node:assert/strict';
import {
  dayFromDate, dateFromDay, toCents, valueAt, densify, compactPoints, pointsFromDaily, mergeSeries,
  diffPoints, pickSeries, cheapestDaily, sumDaily, changeOver, rangeOver, priceStats, buySignal,
  evaluateMoveRule, topMovers, reprintRisk, finishCode,
} from './priceHistory.js';

/** Expand points to daily values again, the way charts read them. */
const expand = (points, from, to, lastDay) => densify(points, from, to, lastDay);

test('days round-trip through dates in UTC', () => {
  assert.equal(dayFromDate('1970-01-02'), 1);
  assert.equal(dateFromDay(dayFromDate('2026-12-03')), '2026-12-03');
  assert.equal(dayFromDate(new Date('2026-12-03T23:59:00Z')), dayFromDate('2026-12-03'));
});

test('cents are whole and only positive prices count', () => {
  assert.equal(toCents(8.620000000000001), 862);
  assert.equal(toCents(0.1 + 0.2), 30);
  assert.equal(toCents(0), null);
  assert.equal(toCents(null), null);
  assert.equal(toCents('abc'), null);
});

test('finish codes accept the collection name for nonfoil', () => {
  assert.equal(finishCode('nonfoil'), 0);
  assert.equal(finishCode('normal'), 0);
  assert.equal(finishCode('foil'), 1);
  assert.equal(finishCode('etched'), 2);
});

test('a step series carries its last price forward until it stops being seen', () => {
  const points = [[10, 100], [13, 150]];
  assert.equal(valueAt(points, 9), null);
  assert.equal(valueAt(points, 10), 100);
  assert.equal(valueAt(points, 12), 100);
  assert.equal(valueAt(points, 13), 150);
  assert.equal(valueAt(points, 20, 15), null);
  assert.deepEqual(densify(points, 9, 16, 15), [null, 100, 100, 100, 150, 150, 150, null]);
});

test('compacting drops only repeats', () => {
  assert.deepEqual(compactPoints([[1, 5], [2, 5], [3, 6], [4, 5]]), [[1, 5], [3, 6], [4, 5]]);
  assert.deepEqual(pointsFromDaily([5, 5, null, 6, 6], 100), [[100, 5], [103, 6]]);
});

test('merging a first capture into an empty series', () => {
  const merged = mergeSeries([], [[50, 300]], null);
  assert.deepEqual(merged, { points: [[50, 300]], lastDay: 50 });
});

test('a daily capture at the same price only moves lastDay', () => {
  const merged = mergeSeries([[50, 300]], [[51, 300]], 50);
  assert.deepEqual(merged, { points: [[50, 300]], lastDay: 51 });
});

test('a backfill under existing history keeps the days after it right', () => {
  // We captured $9 on day 50 and saw it unchanged through day 120.
  const existing = [[50, 900]];
  // A backfill says days 40-100 were $5 (MTGJSON's own history disagrees with an old capture).
  const incoming = [];
  for (let d = 40; d <= 100; d++) incoming.push([d, 500]);
  const { points, lastDay } = mergeSeries(existing, incoming, 120);
  assert.equal(lastDay, 120);
  const daily = expand(points, 40, 120, lastDay);
  assert.ok(daily.slice(0, 61).every((v) => v === 500), 'backfilled days take the backfill');
  assert.ok(daily.slice(61).every((v) => v === 900), 'days after the backfill keep what we saw');
});

test('a backfill fills in before the first capture without disturbing it', () => {
  const existing = [[100, 200], [105, 250]];
  const incoming = [[90, 180], [91, 180], [92, 190], [99, 200]];
  const { points, lastDay } = mergeSeries(existing, incoming, 110);
  assert.deepEqual(points, [[90, 180], [92, 190], [99, 200], [105, 250]]);
  assert.equal(lastDay, 110);
});

test('merging is idempotent', () => {
  const incoming = [[1, 100], [2, 100], [3, 120], [4, 110]];
  const once = mergeSeries([], incoming, null);
  const twice = mergeSeries(once.points, incoming, once.lastDay);
  assert.deepEqual(twice, once);
});

test('diffing says what to write', () => {
  const { remove, upsert } = diffPoints([[1, 5], [2, 6], [3, 7]], [[1, 5], [3, 8], [4, 9]]);
  assert.deepEqual(remove, [2]);
  assert.deepEqual(upsert, [[3, 8], [4, 9]]);
});

test('series are picked by finish, then provider preference', () => {
  const series = [
    { provider: 'manapool', finish: 'normal' },
    { provider: 'cardkingdom', finish: 'normal' },
    { provider: 'tcgplayer', finish: 'foil' },
  ];
  assert.deepEqual(pickSeries(series, 'normal'), { provider: 'cardkingdom', finish: 'normal' });
  assert.deepEqual(pickSeries(series, 'foil'), { provider: 'tcgplayer', finish: 'foil' });
  // Etched copies fall back to foil, as the inventory values them
  assert.deepEqual(pickSeries(series, 'etched'), { provider: 'tcgplayer', finish: 'foil' });
  assert.equal(pickSeries([], 'normal'), null);
});

test('the cheapest copy and sums handle missing days', () => {
  assert.deepEqual(cheapestDaily([[5, null, 7], [6, 4, null]]), [5, 4, 7]);
  const { values, priced } = sumDaily([{ quantity: 2, daily: [100, null] }, { quantity: 1, daily: [50, 60] }], 2);
  assert.deepEqual(values, [250, 60]);
  assert.deepEqual(priced, [3, 1]);
});

test('changes compare against the value that many days before the latest', () => {
  const daily = [100, 110, 120, 130, 150];
  assert.deepEqual(changeOver(daily, 4), { from: 100, to: 150, cents: 50, pct: 50 });
  assert.equal(changeOver(daily, 10), null);
  assert.deepEqual(rangeOver(daily, 3), { low: { value: 120, daysAgo: 2 }, high: { value: 150, daysAgo: 0 } });
});

test('price stats include the all-time low from stored points', () => {
  const stats = priceStats([200, 210, 190, 205], [[1, 150], [5, 200]]);
  assert.equal(stats.latest, 205);
  assert.equal(stats.low90, 190);
  assert.equal(stats.high90, 210);
  assert.deepEqual(stats.allTimeLow, { cents: 150, day: 1 });
  assert.equal(stats.change30, null);
});

const series = (n, f) => Array.from({ length: n }, (_, i) => f(i));

test('no buy signal without three weeks of history', () => {
  assert.equal(buySignal(series(10, () => 500)), null);
  assert.equal(buySignal([]), null);
});

test('a card at the bottom of its range is at a low', () => {
  const daily = series(90, (i) => 1000 - i * 3); // slid from $10 to $7.33
  const signal = buySignal(daily);
  assert.equal(signal.kind, 'low');
  assert.equal(signal.label, 'At 90-day low');
  assert.ok(signal.score > 0);
});

test('a monthly drop shows as down when it is not at its low', () => {
  const daily = [...series(59, () => 1000), ...series(30, (i) => 1000 - i * 10), 800];
  daily[70] = 700; // dipped lower mid-month, so today isn't the low
  const signal = buySignal(daily);
  assert.equal(signal.kind, 'down');
  assert.equal(signal.label, 'Down 20% this month');
});

test('a sharp two-week climb shows as rising', () => {
  const daily = [...series(76, () => 1000), ...series(14, (i) => 1000 + (i + 1) * 18)];
  const signal = buySignal(daily);
  assert.equal(signal.kind, 'rising');
  assert.match(signal.label, /^Rising, up 25% in 2 weeks$/);
  assert.ok(signal.score < 0);
});

test('pennies moving are not signals', () => {
  const daily = [...series(60, () => 10), ...series(30, () => 20)];
  assert.equal(buySignal(daily).kind, 'steady');
});

test('percent-drop rules measure from the high in the window', () => {
  const daily = [1000, 1000, 1200, 1100, 1000, 990, 1010, 1000];
  assert.equal(evaluateMoveRule({ type: 'pct', pct: -15, windowDays: 7 }, daily).hit, true);
  assert.equal(evaluateMoveRule({ type: 'pct', pct: -25, windowDays: 7 }, daily).hit, false);
  // Outside a 2-day window the spike doesn't count
  assert.equal(evaluateMoveRule({ type: 'pct', pct: -15, windowDays: 2 }, daily).hit, false);
});

test('percent-rise rules measure from the low in the window', () => {
  const daily = [100, 90, 95, 120];
  const result = evaluateMoveRule({ type: 'pct', pct: 25, windowDays: 3 }, daily);
  assert.equal(result.hit, true);
  assert.equal(result.reference, 90);
});

test('new-low rules need a strictly lower price', () => {
  assert.equal(evaluateMoveRule({ type: 'new_low', windowDays: 3 }, [500, 400, 450, 399]).hit, true);
  assert.equal(evaluateMoveRule({ type: 'new_low', windowDays: 3 }, [500, 400, 450, 400]).hit, false);
  assert.equal(evaluateMoveRule({ type: 'new_low', windowDays: 3 }, [null, null]), null);
});

test('movers rank by dollars or percent and skip pennies', () => {
  const holdings = [
    { key: 'a', quantity: 4, daily: [100, 200] }, // +$4 total, +100%
    { key: 'b', quantity: 1, daily: [1000, 1300] }, // +$3, +30%
    { key: 'c', quantity: 1, daily: [2000, 1500] }, // -$5
    { key: 'd', quantity: 10, daily: [5, 10] }, // pennies
  ];
  const byDollars = topMovers(holdings, 1);
  assert.deepEqual(byDollars.gainers.map((m) => m.key), ['a', 'b']);
  assert.deepEqual(byDollars.losers.map((m) => m.key), ['c']);
  assert.equal(byDollars.gainers[0].total, 400);
  assert.deepEqual(topMovers(holdings, 1, { by: 'pct' }).gainers.map((m) => m.key), ['a', 'b']);
});

test('reprint risk respects the reserved list', () => {
  const risk = reprintRisk({ printings: [{ setName: 'Alpha', releaseDate: '1993-08-05' }], isReserved: true });
  assert.equal(risk.level, 'none');
  assert.match(risk.label, /Reserved List/);
});

test('reprint risk counts recent reprints and says when history is too short', () => {
  const today = dayFromDate('2026-12-03');
  const risk = reprintRisk({
    printings: [
      { setName: 'Alpha', releaseDate: '1993-08-05' },
      { setName: 'Commander 2021', releaseDate: '2021-04-23' },
      { setName: 'Foundations', releaseDate: '2025-11-14' },
      { setName: 'Commander Masters', releaseDate: '2026-01-10' },
    ],
    daily: new Array(90).fill(100),
    today,
  });
  assert.equal(risk.level, 'high');
  assert.equal(risk.recentReprints, 2);
  assert.match(risk.label, /Reprinted 2× in the last 2 years/);
  assert.match(risk.history, /doesn't include a reprint/);
});

test('reprint risk describes a reprint inside the history with real prices', () => {
  const today = dayFromDate('2026-12-03');
  const release = '2026-10-15';
  const releaseDay = dayFromDate(release);
  const daily = Array.from({ length: 90 }, (_, i) => (today - 89 + i < releaseDay ? 1000 : 600));
  const risk = reprintRisk({
    printings: [{ setName: 'Old', releaseDate: '2010-01-01' }, { setName: 'New Set', releaseDate: release }],
    daily,
    today,
  });
  assert.equal(risk.observed.length, 1);
  assert.match(risk.history, /from \$10\.00 to \$6\.00 \(-40%\)/);

  const euros = reprintRisk({
    printings: [{ setName: 'Old', releaseDate: '2010-01-01' }, { setName: 'New Set', releaseDate: release }],
    daily,
    today,
    currency: 'EUR',
  });
  assert.match(euros.history, /from €10\.00 to €6\.00 \(-40%\)/);
});

test('an upcoming printing is flagged', () => {
  const risk = reprintRisk({
    printings: [{ setName: 'Old', releaseDate: '2010-01-01' }, { setName: 'Next', releaseDate: '2027-02-01' }],
    today: dayFromDate('2026-12-03'),
  });
  assert.equal(risk.level, 'high');
  assert.match(risk.label, /Being reprinted in Next/);
});
