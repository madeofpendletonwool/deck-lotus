/**
 * Calls for loans, the sell list, trades, matching and set completion (/api/exchange). Kept apart
 * from api.js so the shared client stays untouched; it goes through the same request() for auth.
 */
import api from './api.js';

const json = (method, body) => ({ method, body: JSON.stringify(body ?? {}) });
const qs = (params) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params || {})) if (v != null && v !== '') p.set(k, v);
  const s = p.toString();
  return s ? `?${s}` : '';
};

export const exchangeApi = {
  settings: () => api.request('/exchange/settings'),
  saveSettings: (patch) => api.request('/exchange/settings', json('PUT', patch)),

  loans: (params) => api.request(`/exchange/loans${qs(params)}`),
  loanSummary: (deckId) => api.request(`/exchange/loans/summary${qs({ deck: deckId })}`),
  lend: (body) => api.request('/exchange/loans', json('POST', body)),
  lendDeck: (deckId, body) => api.request(`/exchange/loans/deck/${deckId}`, json('POST', body)),
  returnDeck: (deckId) => api.request(`/exchange/loans/deck/${deckId}/return`, json('POST')),
  returnLoan: (id) => api.request(`/exchange/loans/${id}/return`, json('POST')),
  updateLoan: (id, patch) => api.request(`/exchange/loans/${id}`, json('PATCH', patch)),
  deleteLoan: (id) => api.request(`/exchange/loans/${id}`, { method: 'DELETE' }),

  spares: (keep) => api.request(`/exchange/spares${qs({ keep })}`),
  markSold: (body) => api.request('/exchange/sales', json('POST', body)),
  sales: () => api.request('/exchange/sales'),
  updateSale: (id, patch) => api.request(`/exchange/sales/${id}`, json('PATCH', patch)),
  deleteSale: (id) => api.request(`/exchange/sales/${id}`, { method: 'DELETE' }),

  matches: () => api.request('/exchange/matches'),

  evaluate: (items, provider) => api.request('/exchange/trades/evaluate', json('POST', { items, provider })),
  resolve: (text, side) => api.request('/exchange/trades/resolve', json('POST', { text, side })),
  owned: (q) => api.request(`/exchange/owned${qs({ q })}`),
  trades: () => api.request('/exchange/trades'),
  trade: (id) => api.request(`/exchange/trades/${id}`),
  createTrade: (body) => api.request('/exchange/trades', json('POST', body)),
  updateTrade: (id, patch) => api.request(`/exchange/trades/${id}`, json('PATCH', patch)),
  deleteTrade: (id) => api.request(`/exchange/trades/${id}`, { method: 'DELETE' }),
  completeTrade: (id) => api.request(`/exchange/trades/${id}/complete`, json('POST')),

  sets: (options) => api.request(`/exchange/sets${qs(options)}`),
  set: (code, options) => api.request(`/exchange/sets/${encodeURIComponent(code)}${qs(options)}`),
  addMissingToShopping: (code, body) => api.request(`/exchange/sets/${encodeURIComponent(code)}/shopping`, json('POST', body)),
};

export default exchangeApi;
