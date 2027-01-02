/**
 * Settings → Features: the copy detail switches (condition & language, purchase prices, storage
 * locations) and their options. Everything here is per user and off by default.
 */
import { loadCopyFeatures, saveCopyFeatures, copyFeatures } from '../utils/copyFeatures.js';
import { CONDITIONS, CONDITION_LABELS } from '../../../shared/copies.js';
import { currencySymbol } from '../utils/priceSource.js';
import { showToast } from '../utils/ui.js';

const FEATURES = [
  ['trackCondition', 'Track condition & language', 'Record each copy\'s condition (NM to Damaged) and language. Played copies are valued with the multipliers below, as an estimate.'],
  ['trackPurchasePrice', 'Track purchase prices', 'Record what you paid, to see cost basis, gains and losses, and spending by month, deck and set.'],
  ['trackLocations', 'Track storage locations', 'Say which binder, box or deck box each copy is in, and get pull lists for your decks.'],
];

export function setupCopySettings() {
  const el = document.getElementById('copy-features-settings');
  if (!el) return;
  window.addEventListener('page:settings', async () => {
    await loadCopyFeatures({ force: true });
    render(el);
  });
  el.addEventListener('change', async (e) => {
    const input = e.target;
    let patch = null;
    if (input.dataset.feature) patch = { [input.dataset.feature]: input.checked };
    else if (input.dataset.multiplier) patch = { conditionMultipliers: { [input.dataset.multiplier]: Number(input.value) / 100 } };
    else if (input.id === 'copy-bulk-threshold') patch = { bulkThreshold: Number(input.value) };
    if (!patch) return;
    try {
      await saveCopyFeatures(patch);
      render(el);
    } catch (error) {
      showToast(`Couldn't save: ${error.message}`, 'error');
      render(el);
    }
  });
}

function render(el) {
  const s = copyFeatures();
  el.innerHTML = `
    ${FEATURES.map(([key, label, help]) => `
      <label class="feature-toggle">
        <input type="checkbox" class="feature-switch" data-feature="${key}" ${s[key] ? 'checked' : ''}>
        <span class="feature-toggle-text"><strong>${label}</strong><span>${help}</span></span>
      </label>`).join('')}
    ${s.trackCondition ? `
      <fieldset class="feature-options">
        <legend>Value of played copies, as a share of the near mint price</legend>
        <div class="feature-multipliers">
          ${CONDITIONS.filter((c) => c !== 'NM').map((c) => `
            <label title="${CONDITION_LABELS[c]}"><span>${c}</span>
              <input type="number" min="0" max="100" step="5" data-multiplier="${c}" value="${Math.round(s.conditionMultipliers[c] * 100)}"><span class="muted">%</span>
            </label>`).join('')}
        </div>
      </fieldset>` : ''}
    ${s.trackLocations ? `
      <fieldset class="feature-options">
        <legend>Bulk boxes worth sorting</legend>
        <label class="feature-inline">Flag copies in boxes worth at least
          ${currencySymbol()}<input type="number" id="copy-bulk-threshold" min="0" step="0.5" value="${s.bulkThreshold}"> each</label>
      </fieldset>` : ''}`;
}
