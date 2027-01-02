import { formatMoneyIn } from '../../shared/currency.js';
// ntfy.sh push notification integration
// Requires NTFY_TOPIC env var. NTFY_URL defaults to https://ntfy.sh

function getNtfyUrl() {
  const base = (process.env.NTFY_URL || 'https://ntfy.sh').replace(/\/$/, '');
  const topic = process.env.NTFY_TOPIC;
  if (!topic) return null;
  return `${base}/${topic}`;
}

export function isConfigured() {
  return !!process.env.NTFY_TOPIC;
}

export async function sendPriceAlert({ cardName, foundPrice, threshold, condition, currency }) {
  const url = getNtfyUrl();
  if (!url) {
    console.warn('ntfy not configured (NTFY_TOPIC missing), skipping notification');
    return;
  }

  const money = (n) => formatMoneyIn(currency || 'USD', n, 'en-US');
  const condLabel = { nm: 'NM', lp: 'LP', mp: 'MP', hp: 'HP', dm: 'DM', any: 'Any' }[condition] || condition.toUpperCase();
  const title = `Price Alert: ${String(cardName).normalize('NFKD').replace(/[^\x20-\x7E]/g, '')}`; // headers must be ASCII
  const message = threshold != null
    ? `${cardName} (${condLabel}) is now ${money(foundPrice)} — below your ${money(threshold)} threshold!`
    : `${cardName} (${condLabel}) hit a new low: ${money(foundPrice)}!`;

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'User-Agent': 'DeckLotus/1.0',
      Title: title,
      Priority: 'default',
      Tags: 'moneybag,card_index',
      'Content-Type': 'text/plain',
    },
    body: message,
  });

  if (!res.ok) {
    throw new Error(`ntfy notification failed: ${res.status}`);
  }
}

/** "12 new cards may fit your decks", after a card data sync finds new cards. */
export async function sendNewCardsAlert({ username, count, decks = [], sets = [] }) {
  const url = getNtfyUrl();
  if (!url) return;
  const title = `${count} new card${count === 1 ? '' : 's'} may fit your decks`;
  const lines = [];
  if (decks.length) lines.push(`Mostly for ${decks.join(', ')}.`);
  if (sets.length) lines.push(`New sets: ${sets.join(', ')}.`);
  lines.push(`Open New cards in Deck Lotus${username ? ` (${username})` : ''} to look through them.`);
  const res = await fetch(url, {
    method: 'POST',
    headers: { Title: title, Priority: 'low', Tags: 'sparkles,card_index', 'Content-Type': 'text/plain' },
    body: lines.join(' '),
  });
  if (!res.ok) throw new Error(`ntfy notification failed: ${res.status}`);
}

/** A loan has gone past its due date. Sent once per loan (see loanService.remindOverdueLoans). */
export async function sendLoanReminder({ cardName, quantity, borrower, dueAt, deckName, username }) {
  const url = getNtfyUrl();
  if (!url) return;
  const what = `${quantity > 1 ? `${quantity}× ` : ''}${cardName}${deckName ? ` (from ${deckName})` : ''}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      // Header values must be plain ASCII ("Æther Vial" would throw); the body carries the real name
      Title: `Loan overdue: ${String(cardName).normalize('NFKD').replace(/[^\x20-\x7E]/g, '')}`,
      Priority: 'default',
      Tags: 'handshake,hourglass',
      'Content-Type': 'text/plain',
    },
    body: `${what} lent to ${borrower} was due back ${dueAt}${username ? ` (${username}'s collection)` : ''}.`,
  });
  if (!res.ok) throw new Error(`ntfy notification failed: ${res.status}`);
}

/**
 * A percent-move or new-low watch fired, judged from price history.
 * rule: { type: 'pct'|'new_low', pct, windowDays }; result: { latest, reference, pct } in cents.
 */
export async function sendPriceMoveAlert({ cardName, rule, result, currency }) {
  const url = getNtfyUrl();
  if (!url) {
    console.warn('ntfy not configured (NTFY_TOPIC missing), skipping notification');
    return;
  }
  const money = (cents) => formatMoneyIn(currency || 'USD', cents / 100, 'en-US');
  const days = rule.windowDays === 1 ? 'a day' : `${rule.windowDays} days`;
  const message = rule.type === 'new_low'
    ? `${cardName} is at ${money(result.latest)}, its lowest in ${days} (was at least ${money(result.reference)}).`
    : `${cardName} ${result.pct < 0 ? 'dropped' : 'rose'} ${Math.abs(Math.round(result.pct))}% within ${days}: ${money(result.reference)} to ${money(result.latest)}.`;

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      // Header values must be plain ASCII ("Æther Vial" would throw); the body carries the real name
      Title: `Price move: ${String(cardName).normalize('NFKD').replace(/[^\x20-\x7E]/g, '')}`,
      Priority: 'default',
      Tags: result.pct < 0 ? 'chart_with_downwards_trend' : 'chart_with_upwards_trend',
      'Content-Type': 'text/plain',
    },
    body: message,
  });
  if (!res.ok) throw new Error(`ntfy notification failed: ${res.status}`);
}
