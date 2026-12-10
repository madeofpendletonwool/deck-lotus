import test from 'node:test';
import assert from 'node:assert/strict';
import {
  linearScale, niceStep, niceTicks, extent, timeTicks, linePath, areaPath, downsample, nearestIndex,
  clipToRange, formatMoney, formatPct, formatDay,
} from './chartMath.js';

const day = (iso) => Math.floor(Date.parse(`${iso}T00:00:00Z`) / 86_400_000);

test('linear scales map and invert', () => {
  const s = linearScale([0, 100], [200, 0]);
  assert.equal(s(0), 200);
  assert.equal(s(25), 150);
  assert.equal(s.invert(150), 25);
  assert.equal(linearScale([5, 5], [0, 10])(5), 5);
});

test('nice steps and ticks land on round numbers', () => {
  assert.equal(niceStep(100, 5), 20);
  assert.equal(niceStep(7, 5), 2);
  assert.equal(niceStep(1200, 4), 500);
  const { ticks, min, max } = niceTicks(1234, 1789, 5);
  assert.equal(min, 1200);
  assert.equal(max, 1800);
  assert.deepEqual(ticks, [1200, 1400, 1600, 1800]);
  // A flat series still gets a range
  assert.ok(niceTicks(500, 500).ticks.length >= 2);
});

test('extent skips nulls and handles empty series', () => {
  assert.deepEqual(extent([[[1, 5], [2, null], [3, 9]], [[1, 2]]]), [2, 9]);
  assert.equal(extent([[[1, null]]]), null);
});

test('time ticks pick days, weeks or month starts by span', () => {
  const end = day('2026-12-03');
  assert.equal(timeTicks(end - 4, end).length, 5);
  const weekly = timeTicks(end - 29, end, 6);
  assert.ok(weekly.length <= 6 && weekly.length >= 4);
  assert.equal(weekly[weekly.length - 1].day, end);
  const monthly = timeTicks(day('2026-03-15'), end, 6);
  assert.ok(monthly.every((t) => formatDay(t.day).endsWith(' 1')), 'month starts');
  assert.ok(monthly.length <= 6);
  const yearly = timeTicks(day('2020-06-01'), end, 6);
  assert.ok(yearly.every((t) => /^\d{4}$/.test(t.label)));
});

test('paths break at nulls and areas close to the baseline', () => {
  assert.equal(linePath([[0, 10], [1, 20], [2, null], [3, 5]]), 'M0,10L1,20M3,5');
  assert.equal(areaPath([[0, 10], [1, 20]], 50), 'M0,50L0,10L1,20L1,50Z');
  assert.equal(areaPath([[0, null]], 50), '');
});

test('downsampling keeps the ends and the spike', () => {
  const points = Array.from({ length: 1000 }, (_, i) => [i, i === 500 ? 1000 : 10]);
  const out = downsample(points, 50);
  assert.equal(out.length, 50);
  assert.deepEqual(out[0], [0, 10]);
  assert.deepEqual(out[49], [999, 10]);
  assert.ok(out.some(([x]) => x === 500), 'the spike survives');
  assert.equal(downsample(points.slice(0, 10), 50).length, 10);
});

test('nearest index finds the closest x', () => {
  const xs = [0, 10, 20, 30];
  assert.equal(nearestIndex(xs, 14), 1);
  assert.equal(nearestIndex(xs, 16), 2);
  assert.equal(nearestIndex(xs, -5), 0);
  assert.equal(nearestIndex(xs, 99), 3);
  assert.equal(nearestIndex([], 3), -1);
});

test('clipping keeps the last n days', () => {
  const points = [[1, 1], [5, 5], [10, 10]];
  assert.deepEqual(clipToRange(points, 6, 10), [[5, 5], [10, 10]]);
  assert.deepEqual(clipToRange(points, Infinity, 10), points);
});

test('money and percent formatting', () => {
  assert.equal(formatMoney(123456), '$1,234.56');
  assert.equal(formatMoney(-250), '-$2.50');
  assert.equal(formatMoney(123456, { compact: true }), '$1.2k');
  assert.equal(formatMoney(null), '—');
  assert.equal(formatPct(12.34), '+12%');
  assert.equal(formatPct(-3.5), '-3.5%');
  assert.equal(formatPct(0), '0%');
});
