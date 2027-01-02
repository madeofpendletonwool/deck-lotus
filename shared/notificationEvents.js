/**
 * The event catalog: every event type the server emits through src/services/eventBus.js, with
 * how it reads as a push message. Shared so the client can list the types a channel can pick,
 * and the API page can show example payloads. Pure: no DOM, no database, no network.
 *
 * `sample` is an example `data` object, kept in step with what the emitter sends. Types marked
 * `planned` are reserved for workstreams that wire them up later; they can be subscribed to
 * already and simply never fire until then.
 */
import { CURRENCY_SYMBOLS } from './currency.js';

export const EVENT_TYPES = [
  {
    type: 'price.watch_hit',
    label: 'Price watch hit',
    group: 'Prices',
    description: 'A watched card dropped to your target price, or to a new low.',
    sample: { watch_id: 12, card_name: 'Ragavan, Nimble Pilferer', condition: 'nm', found_price: 41.5, threshold: 45, mode: 'threshold' },
  },
  {
    type: 'price.pct_move',
    label: 'Big price move',
    group: 'Prices',
    description: 'A card you own or watch moved by more than your set percentage.',
    sample: { card_name: 'The One Ring', from_price: 60, to_price: 48, pct: -20 },
  },
  {
    type: 'inventory.added',
    label: 'Cards added to collection',
    group: 'Collection',
    description: 'A collection import (or another bulk add) finished.',
    sample: { source: 'manabox', mode: 'merge', copies: 1240, cards: 811, unmatched: 3 },
  },
  {
    type: 'deck.updated',
    label: 'Deck changed',
    group: 'Decks',
    planned: true,
    description: 'One of your decks was edited.',
    sample: { deck_id: 7, deck_name: 'Mono-Red Goblins', added: 2, removed: 1 },
  },
  {
    type: 'game.logged',
    label: 'Game logged',
    group: 'Decks',
    description: 'A game was recorded against one of your decks.',
    sample: { deck_id: 7, deck_name: 'Mono-Red Goblins', result: 'win', opponent: 'Azorius Control' },
  },
  {
    type: 'newcards.fit_decks',
    label: 'New cards fit your decks',
    group: 'Decks',
    description: 'Cards from a new set look like upgrades for your decks.',
    sample: { set_code: 'FDN', matches: [{ deck_id: 7, deck_name: 'Mono-Red Goblins', cards: ['Goblin Boarders'] }] },
  },
  {
    type: 'loan.overdue',
    label: 'Loan overdue',
    group: 'Collection',
    description: 'A card you lent out is past its return date.',
    sample: { loan_id: 3, borrower: 'Sam', cards: 2, due: '2026-12-01' },
  },
  {
    type: 'sync.completed',
    label: 'Card data updated',
    group: 'Server',
    planned: true,
    description: 'The server finished refreshing card data and prices.',
    sample: { cards: 34120, printings: 106554, took_seconds: 98 },
  },
  {
    type: 'test.ping',
    label: 'Test message',
    group: 'Server',
    description: 'Sent by the "Send test" button. Every channel gets it, whatever it subscribes to.',
    sample: { message: 'Deck Lotus can reach this channel.' },
  },
];

const BY_TYPE = new Map(EVENT_TYPES.map((e) => [e.type, e]));

export const isKnownEventType = (type) => BY_TYPE.has(type);
export const eventInfo = (type) => BY_TYPE.get(type) || null;

/** Does a channel that picked `selected` (types, or ['*']) get an event of `type`? */
export function channelWants(selected, type) {
  if (type === 'test.ping') return true;
  const list = Array.isArray(selected) ? selected : [];
  return list.includes('*') || list.includes(type);
}

/** Keep only known event types; '*' stands for all of them. An empty list means none. */
export function normalizeEventTypes(input) {
  const list = Array.isArray(input) ? input.map(String) : [];
  if (list.includes('*')) return ['*'];
  return [...new Set(list.filter((t) => BY_TYPE.has(t) && t !== 'test.ping'))];
}

const moneyIn = (currency) => (n) => (Number.isFinite(Number(n)) ? `${CURRENCY_SYMBOLS[currency] || '$'}${Number(n).toFixed(2)}` : '?');
const CONDITIONS = { nm: 'NM', lp: 'LP', mp: 'MP', hp: 'HP', dm: 'DM', any: 'any condition' };

// Discord embed colours: gold for money, green for good news, blue for info
const COLORS = { price: 0xd4a72c, good: 0x3fa45b, info: 0x4a7bd0, warn: 0xd0503c };

/**
 * How an event reads as a push message: { title, message, tags (ntfy emoji shortcodes),
 * color (Discord embed), priority (ntfy 1-5), fields ([name, value] pairs for Discord) }.
 */
export function describeEvent(type, data = {}) {
  const d = data || {};
  const money = moneyIn(d.currency);
  switch (type) {
    case 'price.watch_hit': {
      const cond = CONDITIONS[d.condition] || String(d.condition || '').toUpperCase();
      const message = d.threshold != null
        ? `${d.card_name} (${cond}) is now ${money(d.found_price)}, below your ${money(d.threshold)} target.`
        : `${d.card_name} (${cond}) hit a new low: ${money(d.found_price)}.`;
      return {
        title: `Price alert: ${d.card_name}`,
        message,
        tags: ['moneybag', 'card_index'],
        color: COLORS.price,
        priority: 4,
        fields: [['Price', money(d.found_price)], ...(d.threshold != null ? [['Target', money(d.threshold)]] : []), ['Condition', cond]],
      };
    }
    case 'price.pct_move':
      return {
        title: `${d.card_name} moved ${d.pct > 0 ? '+' : ''}${d.pct}%`,
        message: `${d.card_name}: ${money(d.from_price)} → ${money(d.to_price)}`,
        tags: [d.pct >= 0 ? 'chart_with_upwards_trend' : 'chart_with_downwards_trend'],
        color: COLORS.price,
        priority: 3,
        fields: [['From', money(d.from_price)], ['To', money(d.to_price)]],
      };
    case 'inventory.added':
      return {
        title: 'Collection import finished',
        message: `Added ${d.copies ?? 0} copies of ${d.cards ?? 0} cards${d.source ? ` from ${d.source}` : ''}${d.unmatched ? ` (${d.unmatched} rows not matched)` : ''}.`,
        tags: ['inbox_tray'],
        color: COLORS.good,
        priority: 3,
        fields: [['Copies', String(d.copies ?? 0)], ['Cards', String(d.cards ?? 0)], ['Mode', String(d.mode || 'merge')]],
      };
    case 'deck.updated':
      return { title: `Deck changed: ${d.deck_name}`, message: `${d.deck_name}: +${d.added ?? 0} / -${d.removed ?? 0} cards.`, tags: ['memo'], color: COLORS.info, priority: 2, fields: [] };
    case 'game.logged':
      return { title: `Game logged: ${d.deck_name}`, message: `${d.deck_name} ${d.result || 'played'}${d.opponent ? ` vs ${d.opponent}` : ''}${d.source === 'phase' ? ' in Phase' : ''}.`, tags: ['crossed_swords'], color: COLORS.info, priority: 2, fields: [] };
    case 'newcards.fit_decks': {
      const n = Array.isArray(d.matches) ? d.matches.length : 0;
      return { title: `New cards for ${n} deck${n === 1 ? '' : 's'}`, message: `${d.set_code || 'A new set'} has cards that fit your decks.`, tags: ['sparkles'], color: COLORS.good, priority: 3, fields: [] };
    }
    case 'loan.overdue':
      return { title: 'Loan overdue', message: `${d.borrower || 'Someone'} still has ${d.cards ?? '?'} of your cards (due ${d.due || '?'}).`, tags: ['hourglass'], color: COLORS.warn, priority: 4, fields: [] };
    case 'sync.completed':
      return { title: 'Card data updated', message: `Card data refreshed${d.cards ? `: ${d.cards} cards` : ''}.`, tags: ['arrows_counterclockwise'], color: COLORS.info, priority: 2, fields: [] };
    case 'test.ping':
      return { title: 'Deck Lotus test', message: d.message || 'Deck Lotus can reach this channel.', tags: ['white_check_mark'], color: COLORS.good, priority: 3, fields: [] };
    default:
      return { title: `Deck Lotus: ${type}`, message: JSON.stringify(d).slice(0, 500), tags: [], color: COLORS.info, priority: 3, fields: [] };
  }
}
