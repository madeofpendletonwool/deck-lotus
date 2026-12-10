/**
 * Settings → Features: the exchange options. Sharing spare copies with other users (off by
 * default) and the sell list's keep-buffer. Both are per user and saved to the account.
 */
import exchangeApi from '../services/exchangeApi.js';
import { showToast } from '../utils/ui.js';
import { KEEP_PRESETS } from '../../../shared/exchange.js';

async function render() {
  const el = document.getElementById('exchange-feature-settings');
  if (!el) return;
  let s;
  try {
    s = await exchangeApi.settings();
  } catch {
    return;
  }
  const custom = !KEEP_PRESETS.includes(s.sellKeep);
  el.innerHTML = `
    <label class="ex-switch-row">
      <span class="toggle-switch"><input type="checkbox" data-setting="shareSpares" ${s.shareSpares ? 'checked' : ''}><span class="toggle-slider"></span></span>
      <span><strong>Show my spare copies to other users on this instance</strong><br>
      <span class="muted">Turns on Trade → Matches: people who share see which of their missing cards you have spare, and you see theirs. Only the overlap is shown, never your collection or decks.</span></span>
    </label>
    <label class="ex-switch-row">
      <span class="ex-label">Sell list keeps</span>
      <select data-setting="sellKeep">
        ${KEEP_PRESETS.map((k) => `<option value="${k}" ${!custom && s.sellKeep === k ? 'selected' : ''}>${k === 0 ? 'nothing beyond what decks hold' : k === 4 ? 'a playset of each card' : `${k} of each card`}</option>`).join('')}
        ${custom ? `<option value="${s.sellKeep}" selected>${s.sellKeep} of each card</option>` : ''}
      </select>
    </label>`;
  el.querySelectorAll('[data-setting]').forEach((input) => input.addEventListener('change', async () => {
    const key = input.dataset.setting;
    try {
      await exchangeApi.saveSettings({ [key]: input.type === 'checkbox' ? input.checked : Number(input.value) });
      showToast('Saved', 'success', 1200);
    } catch (err) {
      showToast(err.message, 'error');
    }
  }));
}

export function setupExchangeSettings() {
  window.addEventListener('page:settings', render);
}
