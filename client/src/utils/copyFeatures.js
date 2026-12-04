/**
 * The signed-in user's copy detail switches (condition & language, purchase prices, storage
 * locations), loaded once and shared by every page. All off by default; with all off, nothing
 * about copy details shows anywhere.
 *
 * Pages listen for `copy-features:change` to show or hide their bits when Settings changes.
 */
import api from '../services/api.js';
import { normalizeCopySettings, anyCopyFeature } from '../../../shared/copies.js';

let settings = normalizeCopySettings({});
let loading = null;
let loaded = false;

export const copyFeatures = () => settings;
export const anyOn = () => anyCopyFeature(settings);

/** Load the settings (once; pass force to re-read). Never throws: failure means "all off". */
export function loadCopyFeatures({ force = false } = {}) {
  if (loaded && !force) return Promise.resolve(settings);
  if (!loading) {
    loading = api.request('/copies/settings')
      .then((s) => set(s))
      .catch(() => settings)
      .finally(() => { loading = null; loaded = true; });
  }
  return loading;
}

function set(next) {
  const before = JSON.stringify(settings);
  settings = normalizeCopySettings(next);
  // The app drawer's Locations entry shows only with storage locations on
  document.body.classList.toggle('locations-on', !!settings.trackLocations);
  if (JSON.stringify(settings) !== before) window.dispatchEvent(new CustomEvent('copy-features:change', { detail: settings }));
  return settings;
}

/** Save a change to the settings and tell every page. */
export async function saveCopyFeatures(patch) {
  const saved = await api.request('/copies/settings', { method: 'PUT', body: JSON.stringify(patch) });
  loaded = true;
  return set(saved);
}
