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
 *   price.pct_move      a card moved more than the user's threshold       (priceHistoryService)
 *   inventory.added     a collection import finished                       (collectionImportService)
 *   deck.updated        a deck was edited                                  (planned)
 *   game.logged         a game was recorded against a deck                 (playLogService)
 *   newcards.fit_decks  cards from a new set fit the user's decks           (newCardService)
 *   loan.overdue        a loaned card is past due                          (loanService)
 *   sync.completed      card data refreshed                                (planned)
 *   test.ping           the "Send test" button                             (notificationChannelService)
 *
 * Generic webhooks receive { id, type, created_at, user_id, data } where data is the payload
 * passed to emit. Add new types to shared/notificationEvents.js (with a describeEvent case) so
 * channels can subscribe to them and push messages read well.
 *
 * The global NTFY_TOPIC env var is still honoured as a fallback: when the user has no channel that
 * takes a price watch hit, price move, overdue loan or new-cards event, it goes to the server-wide
 * topic as it always did.
 */
import { dispatchEvent, newEvent } from './notificationChannelService.js';
import db from '../db/connection.js';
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
/**
 * `fallback`, when given, runs when no channel of the user's took the event and the server-wide
 * NTFY_TOPIC is set: the alert that topic has always received for this kind of event.
 */
export function emit(userId, type, data = {}, { fallback = null } = {}) {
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
  // The topic is the server owner's, and often readable by anyone who knows its name, so other
  // people's cards and loans don't go there
  const toTopic = channels === 0 && globalNtfyConfigured() && !!db.get('SELECT is_admin FROM users WHERE id = ?', [userId])?.is_admin;
  if (toTopic && fallback) {
    Promise.resolve().then(fallback).catch((err) => console.error(`Global ntfy alert failed: ${err.message}`));
  } else if (toTopic && type === 'price.watch_hit') {
    sendPriceAlert({
      cardName: data.card_name,
      foundPrice: data.found_price,
      threshold: data.threshold ?? null,
      condition: data.condition || 'any',
      currency: data.currency,
    }).catch((err) => console.error(`Global ntfy alert failed: ${err.message}`));
  }
  return { event, channels };
}
