import api from '../services/api.js';
import { PRICE_SOURCES } from '../../../shared/priceSources.js';
import { currentSource, usePriceSource } from '../utils/priceSource.js';
import { showToast } from '../utils/ui.js';

/** The price source choices in Settings. */
export function setupPriceSourcePicker() {
  const picker = document.getElementById('price-source-picker');
  if (!picker) return;
  picker.innerHTML = PRICE_SOURCES.map((s) => `
    <label class="feature-toggle">
      <input type="radio" name="price-source" value="${s.id}" />
      <span class="feature-toggle-text">
        <strong>${s.label} (${s.currency === 'EUR' ? '€' : '$'})</strong>
        <span>${s.description}</span>
      </span>
    </label>`).join('');

  const markSelected = () => {
    picker.querySelector(`input[value="${currentSource().id}"]`).checked = true;
  };
  picker.addEventListener('change', async (e) => {
    const inputs = [...picker.querySelectorAll('input')];
    inputs.forEach((i) => { i.disabled = true; });
    try {
      await api.setPriceSource(e.target.value);
      usePriceSource(e.target.value);
      window.location.reload(); // Pages keep the prices they loaded
    } catch (error) {
      inputs.forEach((i) => { i.disabled = false; });
      markSelected();
      showToast('Could not save your price source: ' + error.message, 'error');
    }
  });
  window.addEventListener('page:settings', markSelected);
  markSelected();
}
