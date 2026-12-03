/**
 * The internal event bus. Anything that happens to a user that they might want to hear about is
 * emitted here once, and the bus fans it out to in-process listeners and to the user's
 * notification channels (ntfy, Discord, signed webhooks).
 *
 *   import { emit } from './eventBus.js';
 *   emit(userId, 'price.watch_hit', { watch_id, card_name, ... });
 *
 * emit never throws and never waits on the network: a broken webhook must not break the request
 * or job that raised the event.
 *
 * Event catalog (types, descriptions and example payloads live in shared/notificationEvents.js,
 * which the Settings page and the API page read too):
 *
 *   price.watch_hit     a price watch reached its target or a new low      (priceMonitoringService)
 *   price.pct_move      a card moved more than the user's threshold       (planned: price history)
 *   inventory.added     a collection import finished                       (collectionImportService)
 *   deck.updated        a deck was edited                                  (planned)
 *   game.logged         a game was recorded against a deck                 (planned: play logs)
 *   newcards.fit_decks  cards from a new set fit the user's decks           (planned: smart shopping)
 *   loan.overdue        a loaned card is past due                          (planned: collection exchange)
 *   sync.completed      card data refreshed                                (planned)
 *   test.ping           the "Send test" button                             (notificationChannelService)
 *
 * Generic webhooks receive { id, type, created_at, user_id, data } where data is the payload
 * passed to emit. Add new types to shared/notificationEvents.js (with a describeEvent case) so
 * channels can subscribe to them and push messages read well.
 *
 * The global NTFY_TOPIC env var is still honoured as a fallback for price events: when the user
 * has no channel that takes a price.* event, it goes to the server-wide topic as it always did.
 */
import { dispatchEvent, newEvent } from './notificationChannelService.js';
import { sendPriceAlert, isConfigured as globalNtfyConfigured } from './notificationService.js';

const listeners = new Map(); // type ('*' for all) -> Set of handlers

/** Listen for events in-process. Returns a function that stops listening. */
export function on(type, handler) {
  if (!listeners.has(type)) listeners.set(type, new Set());
  listeners.get(type).add(handler);
  return () => listeners.get(type)?.delete(handler);
}

/** Where in the app an event points, for "open" links in push messages (needs PUBLIC_URL). */
function pathFor(type, data) {
  if (type.startsWith('price.')) return '/price-monitoring';
  if (type === 'inventory.added' || type === 'loan.overdue') return '/inventory';
  if (data?.deck_id) return `/decks/${data.deck_id}`;
  return null;
}

/**
 * Emit an event for a user. Returns the event (with its delivery id) and how many channels it
 * was sent to; delivery itself happens in the background.
 */
export function emit(userId, type, data = {}) {
  const event = newEvent(userId, type, data, pathFor(type, data));
  for (const handler of [...(listeners.get(type) || []), ...(listeners.get('*') || [])]) {
    try {
      handler(event);
    } catch (err) {
      console.error(`Event listener for ${type} failed: ${err.message}`);
    }
  }
  let channels = 0;
  try {
    channels = dispatchEvent(event);
  } catch (err) {
    console.error(`Could not dispatch ${type}: ${err.message}`);
  }
  if (channels === 0 && type === 'price.watch_hit' && globalNtfyConfigured()) {
    sendPriceAlert({
      cardName: data.card_name,
      foundPrice: data.found_price,
      threshold: data.threshold ?? null,
      condition: data.condition || 'any',
    }).catch((err) => console.error(`Global ntfy alert failed: ${err.message}`));
  }
  return { event, channels };
}
