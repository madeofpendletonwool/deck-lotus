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
