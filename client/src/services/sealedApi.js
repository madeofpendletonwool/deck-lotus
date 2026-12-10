// Sealed product endpoints (/api/sealed), kept apart from api.js so it merges cleanly
import api from './api.js';

const json = (method, body) => ({ method, body: JSON.stringify(body ?? {}) });
const qs = (params) => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') q.set(k, v);
  const s = q.toString();
  return s ? `?${s}` : '';
};

export const sealedApi = {
  status: () => api.request('/sealed/status'),
  sets: () => api.request('/sealed/sets'),
  products: (params = {}) => api.request(`/sealed/products${qs(params)}`),
  product: (uuid, { min } = {}) => api.request(`/sealed/products/${encodeURIComponent(uuid)}${qs({ min })}`),
  owned: () => api.request('/sealed/owned'),
  summary: () => api.request('/sealed/summary'),
  setInclude: (includeInValue) => api.request('/sealed/settings', json('PUT', { includeInValue })),
  addLot: (body) => api.request('/sealed/owned', json('POST', body)),
  updateLot: (id, body) => api.request(`/sealed/owned/${id}`, json('PUT', body)),
  deleteLot: (id) => api.request(`/sealed/owned/${id}`, { method: 'DELETE' }),
  preview: (id, body) => api.request(`/sealed/owned/${id}/preview`, json('POST', body)),
  open: (id, body) => api.request(`/sealed/owned/${id}/open`, json('POST', body)),
  openings: () => api.request('/sealed/openings'),
  deleteOpening: (id) => api.request(`/sealed/openings/${id}`, { method: 'DELETE' }),
};

export default sealedApi;
