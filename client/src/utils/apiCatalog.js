/**
 * The hand-maintained catalog behind Settings → API. Every entry is a real route; the test
 * beside this file reads src/server.js and src/routes/*.js and fails if one disappears or moves.
 * `example` fills the path's :params, `query` is an example query string, `body` an example
 * JSON body. Keep entries to what an integration would actually use.
 */

export const API_GROUPS = [
  {
    id: 'decks',
    title: 'Decks',
    endpoints: [
      { method: 'GET', path: '/api/decks', summary: 'List your decks and cubes with card counts and prices.' },
      { method: 'GET', path: '/api/decks/:id', example: { id: 12 }, summary: 'One deck with every card, its board, printing and ownership.' },
      { method: 'POST', path: '/api/decks', summary: 'Create an empty deck.', body: { name: 'Mono-Red Goblins', format: 'modern', description: 'Budget build' } },
      {
        method: 'POST', path: '/api/decks/import', summary: 'Create a deck from a pasted list (Arena, MTGO, Moxfield text or CSV).',
        body: { name: 'Burn', format: 'modern', deckList: '4 Lightning Bolt\n4 Goblin Guide (ZEN) 126\n\nSideboard\n2 Smash to Smithereens' },
      },
      {
        method: 'POST', path: '/api/import/deck', summary: 'Create a deck from an Archidekt, Moxfield, MTGGoldfish or TappedOut link (or pasted text). Sites behind bot protection answer 502 with code "blocked": paste the export text instead.',
        body: { source: 'https://archidekt.com/decks/1585124/baby_lasagna', name: 'Baby Lasagna' },
      },
      { method: 'POST', path: '/api/decks/:id/cards', example: { id: 12 }, summary: 'Add a printing to a deck. boardType is mainboard, sideboard or maybeboard.', body: { printingId: 48213, quantity: 2, boardType: 'mainboard' } },
      { method: 'PUT', path: '/api/decks/:id/cards/:cardId', example: { id: 12, cardId: 301 }, summary: 'Change a deck row (quantity, board, printing, tags). cardId is the row id from GET /api/decks/:id.', body: { quantity: 3 } },
      { method: 'DELETE', path: '/api/decks/:id/cards/:cardId', example: { id: 12, cardId: 301 }, summary: 'Remove a row from a deck.' },
      { method: 'GET', path: '/api/decks/:id/price', example: { id: 12 }, summary: 'What the deck costs, in total and per card.' },
    ],
  },
  {
    id: 'inventory',
    title: 'Collection',
    endpoints: [
      { method: 'GET', path: '/api/inventory', query: 'name=bolt&finish=foil&sort=value&page=1&limit=50', summary: 'Your collection, a page at a time, with filters (name, colors, type, sets, finish, availability) and sorts.' },
      { method: 'GET', path: '/api/inventory/index', summary: 'The whole collection in one compact response, for searching on your side.' },
      { method: 'GET', path: '/api/inventory/stats', summary: 'Totals: cards, copies, value.' },
      {
        method: 'POST', path: '/api/inventory/bulk-add', summary: 'Add copies by name (and optional set code), or by exact printingId. finish is nonfoil, foil or etched.',
        body: { items: [{ cardName: 'Sol Ring', setCode: 'CMR', quantity: 1, finish: 'foil' }, { printingId: 48213, quantity: 2 }] },
      },
      { method: 'POST', path: '/api/inventory/quick-add', summary: 'Set how many copies of one printing and finish you own. quantity 0 removes it.', body: { printingId: 48213, quantity: 0, finish: 'nonfoil' } },
      { method: 'POST', path: '/api/import/collection/preview', summary: 'Start importing a collection CSV (ManaBox, Dragon Shield, Moxfield, TCGplayer, Delver Lens, Deckbox, Archidekt, Collectr). Returns a job to poll.', body: { text: 'Name,Set code,Collector number,Quantity\nSol Ring,CMR,472,1', fileName: 'collection.csv' } },
      { method: 'GET', path: '/api/import/collection/jobs/:id', example: { id: 'JOB_ID' }, summary: 'Import progress and the matched / ambiguous / unmatched summary.' },
      { method: 'POST', path: '/api/import/collection/jobs/:id/commit', example: { id: 'JOB_ID' }, summary: 'Write a previewed import. mode merge adds to your collection; replace swaps it out (a backup is saved first).', body: { mode: 'merge', picks: { 14: 48213 }, exclude: [22] } },
    ],
  },
  {
    id: 'cards',
    title: 'Cards and prices',
    endpoints: [
      { method: 'GET', path: '/api/cards/search', query: 'q=lightning%20bolt&limit=10', summary: 'Search cards by name (at least 2 characters).' },
      { method: 'GET', path: '/api/cards/name/:name', example: { name: 'Sol%20Ring' }, summary: 'A card by its exact name.' },
      { method: 'GET', path: '/api/cards/:id', example: { id: 1234 }, summary: 'A card with every printing and its normal, foil and etched prices (price_normal, price_foil, price_etched).' },
      { method: 'GET', path: '/api/cards/printing/:uuid', example: { uuid: 'MTGJSON_UUID' }, summary: 'One printing by its MTGJSON uuid, with prices.' },
      { method: 'POST', path: '/api/cards/resolve', summary: 'Card data and prices for a pasted list or for names.', body: { names: ['Sol Ring', 'Arcane Signet'] } },
    ],
  },
  {
    id: 'shopping',
    title: 'Shopping and price watches',
    endpoints: [
      { method: 'GET', path: '/api/shopping', query: 'deckIds=12,15', summary: 'Cards your decks need that you don’t own, with prices. Leave deckIds out for every deck.' },
      { method: 'GET', path: '/api/price-monitoring', summary: 'Your price watches with their latest prices.' },
      { method: 'POST', path: '/api/price-monitoring', summary: 'Watch a card. Leave max_price out to be told about every new low.', body: { card_name: 'Ragavan, Nimble Pilferer', max_price: 45, condition: 'nm' } },
      { method: 'GET', path: '/api/wants', query: 'status=wanted', summary: 'Your want list, cards and sealed products. status is wanted or ordered; leave it out for both.' },
      { method: 'POST', path: '/api/wants', summary: 'Want a card (card_id) or a sealed product (sealed_uuid). A target_price opens a price alert; status ordered puts it straight in the ordered pile.', body: { card_id: 1024, quantity: 1, target_price: 12.5 } },
      { method: 'POST', path: '/api/wants/:id/transition', example: { id: 7 }, summary: 'Move a want along: ordered, received (adds it to your collection), failed or wanted.', body: { status: 'received', quantity: 1 } },
      { method: 'DELETE', path: '/api/wants/:id', example: { id: 7 }, summary: 'Take something off the want list.' },
    ],
  },
  {
    id: 'notifications',
    title: 'Notifications',
    endpoints: [
      { method: 'GET', path: '/api/notifications/events', summary: 'Every event type a channel can subscribe to, with an example payload.' },
      { method: 'GET', path: '/api/notifications/channels', summary: 'Your notification channels.' },
      { method: 'POST', path: '/api/notifications/channels', summary: 'Add a channel. kind is ntfy, discord or webhook. A webhook’s signing secret is in this response only.', body: { kind: 'webhook', name: 'Home Assistant', config: { url: 'https://example.com/hook' }, event_types: ['price.watch_hit'] } },
      { method: 'POST', path: '/api/notifications/channels/:id/test', example: { id: 3 }, summary: 'Send a test message now and get the result.' },
      { method: 'GET', path: '/api/notifications/channels/:id/deliveries', example: { id: 3 }, summary: 'The last 50 deliveries with status codes.' },
    ],
  },
  {
    id: 'phase',
    title: 'Phase',
    needsPhase: true, // These answer 404, and the docs page leaves them out, without PHASE_URL
    endpoints: [
      { method: 'GET', path: '/api/phase/feed', summary: 'Your private deck feed for Phase: its path and how many decks it has.' },
      { method: 'POST', path: '/api/phase/feed', summary: 'Create the feed, or return the one there is.' },
      { method: 'POST', path: '/api/phase/feed/regenerate', summary: 'Replace the feed’s token. The old URL stops working.' },
      { method: 'DELETE', path: '/api/phase/feed', summary: 'Turn the feed off.' },
      { method: 'GET', path: '/api/phase/feed/:token', example: { token: 'FEED_TOKEN' }, query: 'format=commander', summary: 'Your decks as a Phase feed, for one format if you like. The token is the credential, no key needed. 409 when there are no decks with cards.' },
      { method: 'GET', path: '/api/phase/feed/:token/decks/:id', example: { token: 'FEED_TOKEN', id: 12 }, summary: 'One deck in Phase’s feed deck format. No key needed.' },
      { method: 'GET', path: '/api/phase/coverage/decks', summary: 'For each deck, how many of its different cards Phase doesn’t fully support.' },
      { method: 'GET', path: '/api/phase/coverage/decks/:id', example: { id: 12 }, summary: 'The cards of a deck that Phase doesn’t fully support, and why.' },
    ],
  },
  {
    id: 'simulations',
    title: 'Simulations',
    needs: 'phase-sim', // Left out of the docs unless the server has a simulation runner
    endpoints: [
      { method: 'GET', path: '/api/phase/sims', query: 'deckId=12', summary: 'A deck’s simulations, newest first, with win rates, 95% intervals and, for two versions, whether they differ.' },
      { method: 'GET', path: '/api/phase/sims/options', query: 'deckId=12', summary: 'What a simulation of this deck can use: saved versions, opponents and limits.' },
      {
        method: 'POST', path: '/api/phase/sims', summary: 'Have Phase’s AI play a deck. versions takes "now" or version ids; give two to compare them over the same games. You can have three going at once.',
        body: { deckId: 12, versions: ['now'], opponents: [{ type: 'deck', id: 15 }, { type: 'feed', feed: 'mtggoldfish-commander', name: 'Sauron, the Dark Lord' }], pod: true, rounds: 20, difficulty: 'Easy' },
      },
      { method: 'GET', path: '/api/phase/sims/:id', example: { id: 7 }, summary: 'One simulation. Poll it until state is done, failed or cancelled.' },
      { method: 'POST', path: '/api/phase/sims/:id/cancel', example: { id: 7 }, summary: 'Stop a simulation. The games already played are kept.' },
    ],
  },
];

export const ALL_ENDPOINTS = API_GROUPS.flatMap((g) => g.endpoints.map((e) => ({ ...e, group: g.id })));

/** The path with its :params filled from `example`. */
export function examplePath(endpoint) {
  return endpoint.path.replace(/:(\w+)/g, (m, name) => (endpoint.example && endpoint.example[name] != null ? String(endpoint.example[name]) : m));
}

const shellQuote = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

/** A curl command for an endpoint. `key` is shown as given (a placeholder by default). */
export function curlFor(endpoint, { baseUrl = 'http://localhost:3000', key = '$DECK_LOTUS_KEY' } = {}) {
  const url = `${baseUrl.replace(/\/+$/, '')}${examplePath(endpoint)}${endpoint.query ? `?${endpoint.query}` : ''}`;
  const parts = ['curl'];
  if (endpoint.method !== 'GET') parts.push(`-X ${endpoint.method}`);
  parts.push(`-H "X-API-Key: ${key}"`);
  if (endpoint.body) {
    parts.push(`-H 'Content-Type: application/json'`);
    parts.push(`-d ${shellQuote(JSON.stringify(endpoint.body))}`);
  }
  parts.push(`"${url}"`);
  return parts.join(' \\\n  ');
}

/** Webhook headers, for the docs page. */
export const WEBHOOK_HEADERS = [
  ['X-DeckLotus-Event', 'The event type, e.g. price.watch_hit'],
  ['X-DeckLotus-Delivery', 'A unique id for this delivery (the same as the body’s id); retries reuse it'],
  ['X-DeckLotus-Timestamp', 'Unix time in seconds when the request was signed'],
  ['X-DeckLotus-Signature', 'sha256= followed by the hex HMAC-SHA256 of "<timestamp>.<raw body>", keyed with the channel’s secret'],
  ['User-Agent', 'DeckLotus/1.0'],
];

export const VERIFY_NODE = `import crypto from 'node:crypto';

// rawBody: the request body exactly as received (a string or Buffer), before JSON parsing
function verify(rawBody, headers, secret) {
  const timestamp = headers['x-decklotus-timestamp'];
  const given = headers['x-decklotus-signature'] || '';
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false; // replay window
  const expected = 'sha256=' + crypto.createHmac('sha256', secret)
    .update(\`\${timestamp}.\${rawBody}\`).digest('hex');
  return given.length === expected.length &&
    crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}`;

export const VERIFY_PYTHON = `import hmac, hashlib, time

def verify(raw_body: bytes, headers, secret: str) -> bool:
    h = {k.lower(): v for k, v in headers.items()}  # header names in any case
    timestamp = h.get("x-decklotus-timestamp", "0")
    given = h.get("x-decklotus-signature", "")
    if abs(time.time() - int(timestamp)) > 300:  # replay window
        return False
    mac = hmac.new(secret.encode(), f"{timestamp}.".encode() + raw_body, hashlib.sha256)
    return hmac.compare_digest(given, "sha256=" + mac.hexdigest())`;
