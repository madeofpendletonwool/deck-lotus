/**
 * The value sparkline next to a deck's (or cube's) price total: this list priced on each of the
 * last 90 days, maybeboard left out like the total, and its 30-day change.
 */
import { priceHistoryApi } from '../services/priceHistoryApi.js';
import { sparkline } from '../utils/charts.js';
import { currentSource } from '../utils/priceSource.js';
import { formatMoney, formatPct } from '../utils/chartMath.js';
import '../styles/prices.css';

let seq = 0;

export async function showDeckTrend(deckId) {
  const priceEl = document.getElementById('deck-total-price');
  if (!priceEl) return;
  let el = document.getElementById('deck-price-trend');
  if (!el) {
    el = document.createElement('span');
    el.id = 'deck-price-trend';
    el.className = 'deck-trend';
    priceEl.after(el);
  }
  const mine = ++seq;
  try {
    const trend = await priceHistoryApi.deckTrend(deckId);
    if (mine !== seq) return;
    const known = trend.values.filter((v) => v != null && v > 0);
    if (known.length < 7) {
      el.innerHTML = '';
      return;
    }
    const change = trend.change30 || trend.change7;
    const span = trend.change30 ? '30 days' : '7 days';
    const at = currentSource().id === 'market' ? '' : ' at US market prices, in dollars';
    const label = change
      ? `This list's value over the last 90 days${at}. ${formatPct(change.pct)} over ${span}, ${formatMoney(change.from)} to ${formatMoney(change.to)}.`
      : `This list's value over the last 90 days${at}.`;
    el.title = label;
    el.innerHTML = `${sparkline(trend.values, { width: 64, height: 20, label })}${change ? `<span class="${change.cents > 0 ? 'is-up' : change.cents < 0 ? 'is-down' : 'muted'}">${formatPct(change.pct)}</span>` : ''}`;
  } catch {
    if (mine === seq) el.innerHTML = '';
  }
}
