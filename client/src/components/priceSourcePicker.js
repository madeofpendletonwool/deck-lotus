import api from '../services/api.js';
import { PRICE_SOURCES, priceSource } from '../../../shared/priceSources.js';
import { currentSource, usePriceSource } from '../utils/priceSource.js';
import { formDialog } from './lendDialog.js';
import { showToast } from '../utils/ui.js';

const legacyAmounts = () => api.request('/copies/legacy-currency');
const saveLegacyCurrency = (currency) => api.request('/copies/legacy-currency', { method: 'PUT', body: JSON.stringify({ currency }) });
const hasAmounts = (a) => a.copies || a.sales || a.sealed;
const describe = ({ copies, sales, sealed }) => [
  copies ? `what you paid for ${copies.toLocaleString()} ${copies === 1 ? 'copy' : 'copies'}` : '',
  sales ? `what you sold ${sales.toLocaleString()} ${sales === 1 ? 'copy' : 'copies'} for` : '',
  sealed ? `what ${sealed.toLocaleString()} sealed ${sealed === 1 ? 'product' : 'products'} cost` : '',
].filter(Boolean).join(' and ');

/**
 * Amounts recorded before the app kept their currency could be either. Ask once, before the first
 * switch to a source in euros. Returns false when the user backs out, which also stops the switch.
 */
async function askLegacyCurrency(sourceId) {
  if (priceSource(sourceId).currency !== 'EUR') return true;
  const amounts = await legacyAmounts();
  if (amounts.legacyCurrency || !hasAmounts(amounts)) return true;
  const answer = await formDialog({
    title: 'Which currency are your earlier prices in?',
    submitText: 'Save and switch',
    body: `<p>Deck Lotus has ${describe(amounts)}, but not in which currency. No amount is changed, and you can correct this later in Settings.</p>
      <label><input type="radio" name="currency" value="USD"> Dollars ($)</label>
      <label><input type="radio" name="currency" value="EUR"> Euros (€)</label>`,
    onOpen(form) {
      form._onSubmit = async ({ currency }) => {
        if (!currency) throw new Error('Pick one of the two');
        return saveLegacyCurrency(currency);
      };
    },
  });
  return !!answer;
}

/** The choice from askLegacyCurrency, to look up or correct. Hidden without such amounts. */
async function renderLegacyCurrency(el) {
  const amounts = await legacyAmounts().catch(() => null);
  el.hidden = !amounts || !hasAmounts(amounts);
  if (el.hidden) return;
  const current = amounts.legacyCurrency || 'USD';
  el.innerHTML = `<label>Earlier amounts without a currency (${describe(amounts)}) are in
    <select>${[['USD', 'dollars ($)'], ['EUR', 'euros (€)']].map(([c, l]) => `<option value="${c}" ${c === current ? 'selected' : ''}>${l}</option>`).join('')}</select></label>`;
  el.querySelector('select').addEventListener('change', async (e) => {
    try {
      await saveLegacyCurrency(e.target.value);
      showToast('Saved', 'success');
    } catch (error) {
      showToast(error.message, 'error');
      renderLegacyCurrency(el);
    }
  });
}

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

  const legacy = document.createElement('p');
  legacy.className = 'muted';
  legacy.hidden = true;
  picker.after(legacy);

  const markSelected = () => {
    picker.querySelector(`input[value="${currentSource().id}"]`).checked = true;
  };
  picker.addEventListener('change', async (e) => {
    const inputs = [...picker.querySelectorAll('input')];
    inputs.forEach((i) => { i.disabled = true; });
    try {
      if (!(await askLegacyCurrency(e.target.value))) {
        inputs.forEach((i) => { i.disabled = false; });
        markSelected();
        return;
      }
      await api.setPriceSource(e.target.value);
      usePriceSource(e.target.value);
      window.location.reload(); // Pages keep the prices they loaded
    } catch (error) {
      inputs.forEach((i) => { i.disabled = false; });
      markSelected();
      showToast('Could not save your price source: ' + error.message, 'error');
    }
  });
  window.addEventListener('page:settings', () => {
    markSelected();
    renderLegacyCurrency(legacy);
  });
  markSelected();
}
