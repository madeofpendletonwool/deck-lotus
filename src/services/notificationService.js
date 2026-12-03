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
