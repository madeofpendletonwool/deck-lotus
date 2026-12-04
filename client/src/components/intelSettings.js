/**
 * The deck intelligence switch (Settings → Features): combos, upgrade suggestions and the Brew
 * page. Saved per user on the server. When it's off, everything marked .intel-only is hidden.
 */
import api from '../services/api.js';
import { showToast } from '../utils/ui.js';

let enabled = true;

export function intelEnabled() {
  return enabled;
}

function apply() {
  document.body.classList.toggle('intel-off', !enabled);
  render();
}

function render() {
  const box = document.getElementById('intel-feature-settings');
  if (!box) return;
  box.className = 'feature-toggles';
  box.innerHTML = `<label class="feature-toggle">
    <input type="checkbox" data-intel-toggle${enabled ? ' checked' : ''}>
    <span class="feature-toggle-text"><strong>Combos, upgrades and Brew</strong>
    <span>Combo checks for decks, cubes and your collection, budget upgrade suggestions, and building decks from your collection. Combo data is downloaded once from Commander Spellbook (about 33 MB) and matched here; upgrade suggestions and average decks are fetched from EDHREC when you open them.</span></span>
  </label>`;
}

/** Read the user's switches; call once signed in. */
export async function loadIntelFeatures() {
  try {
    const { features } = await api.getIntelFeatures();
    enabled = features.deck_intel !== false;
  } catch {
    enabled = true; // An older server, or offline: leave the features on
  }
  apply();
}

export function setupIntelSettings() {
  render();
  document.getElementById('intel-feature-settings')?.addEventListener('change', async (e) => {
    if (!e.target.matches('[data-intel-toggle]')) return;
    const next = e.target.checked;
    try {
      const { features } = await api.setIntelFeature('deck_intel', next);
      enabled = features.deck_intel !== false;
      apply();
      showToast(enabled ? 'Combos, upgrades and Brew are on' : 'Combos, upgrades and Brew are off', 'success', 2000);
    } catch (err) {
      e.target.checked = !next;
      showToast(err.message, 'error');
    }
  });
}
