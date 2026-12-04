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

export async function sendPriceAlert({ cardName, foundPrice, threshold, condition }) {
  const url = getNtfyUrl();
  if (!url) {
    console.warn('ntfy not configured (NTFY_TOPIC missing), skipping notification');
    return;
  }

  const condLabel = { nm: 'NM', lp: 'LP', mp: 'MP', hp: 'HP', dm: 'DM', any: 'Any' }[condition] || condition.toUpperCase();
  const title = `Price Alert: ${cardName}`;
  const message = threshold != null
    ? `${cardName} (${condLabel}) is now $${foundPrice.toFixed(2)} — below your $${threshold.toFixed(2)} threshold!`
    : `${cardName} (${condLabel}) hit a new low: $${foundPrice.toFixed(2)}!`;

  const res = await fetch(url, {
    method: 'POST',
    headers: {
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

/**
 * A percent-move or new-low watch fired, judged from price history.
 * rule: { type: 'pct'|'new_low', pct, windowDays }; result: { latest, reference, pct } in cents.
 */
export async function sendPriceMoveAlert({ cardName, rule, result }) {
  const url = getNtfyUrl();
  if (!url) {
    console.warn('ntfy not configured (NTFY_TOPIC missing), skipping notification');
    return;
  }
  const dollars = (cents) => `$${(cents / 100).toFixed(2)}`;
  const days = rule.windowDays === 1 ? 'a day' : `${rule.windowDays} days`;
  const message = rule.type === 'new_low'
    ? `${cardName} is at ${dollars(result.latest)}, its lowest in ${days} (was at least ${dollars(result.reference)}).`
    : `${cardName} ${result.pct < 0 ? 'dropped' : 'rose'} ${Math.abs(Math.round(result.pct))}% within ${days}: ${dollars(result.reference)} to ${dollars(result.latest)}.`;

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Title: `Price move: ${cardName}`,
      Priority: 'default',
      Tags: result.pct < 0 ? 'chart_with_downwards_trend' : 'chart_with_upwards_trend',
      'Content-Type': 'text/plain',
    },
    body: message,
  });
  if (!res.ok) throw new Error(`ntfy notification failed: ${res.status}`);
}
