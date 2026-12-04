// Price history endpoints (src/routes/priceHistory.js). Kept apart from api.js so other
// branches adding methods there don't collide with these.
import api from './api.js';

const post = (path, body) => api.request(path, { method: 'POST', body: JSON.stringify(body) });

// Card histories are a few hundred KB for heavily reprinted cards; keep the last few
const cardCache = new Map();

export const priceHistoryApi = {
  card(cardId) {
    if (!cardCache.has(cardId)) {
      const pending = api.request(`/price-history/card/${cardId}`).catch((error) => {
        cardCache.delete(cardId);
        throw error;
      });
      cardCache.set(cardId, pending);
      if (cardCache.size > 8) cardCache.delete(cardCache.keys().next().value);
    }
    return cardCache.get(cardId);
  },
  collection(days = 365) {
    return api.request(`/price-history/collection?days=${days}`);
  },
  decks(days = 365) {
    return api.request(`/price-history/decks?days=${days}`);
  },
  deckTrend(deckId) {
    return api.request(`/price-history/deck/${deckId}/trend`);
  },
  signals(cardIds) {
    return post('/price-history/signals', { cardIds });
  },
  movers({ window = 7, by = 'cents', format = '', mine = false } = {}) {
    const q = new URLSearchParams({ window, by, ...(format ? { format } : {}), ...(mine ? { mine: '1' } : {}) });
    return api.request(`/price-history/movers?${q}`);
  },
  status() {
    return api.request('/price-history/admin/status');
  },
  capture(mode) {
    return post('/price-history/admin/capture', { mode });
  },
};
