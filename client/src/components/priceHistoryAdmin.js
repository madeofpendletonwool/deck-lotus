/**
 * Price history controls in Settings → Card data (admins only): coverage and size, the 90-day
 * backfill (offered until it has run once), a manual capture of today's prices, and the scope,
 * retention and daily-capture settings.
 */
import { esc } from '../utils/escape.js';
import api from '../services/api.js';
import { priceHistoryApi } from '../services/priceHistoryApi.js';
import { showToast, confirmDialog } from '../utils/ui.js';
import { formatDuration, stepDetail } from '../utils/syncFormat.js';
import '../styles/prices.css';

const POLL_MS = 1500;
const RETENTION = [[365, '1 year'], [730, '2 years'], [1825, '5 years'], [0, 'Forever']];
let pollTimer = null;
let wasRunning = false;

const mb = (bytes) => (bytes == null ? 'unknown' : `${(bytes / 1048576).toFixed(0)} MB`);
const el = () => document.getElementById('price-history-admin');

function jobHtml(run) {
  const step = run.steps.find((s) => s.status === 'active');
  return `
    <div class="ph-job" aria-live="polite">
      <div><strong>${run.mode === 'backfill' ? 'Backfilling 90 days of prices' : "Capturing today's prices"}</strong> · ${run.percent}% · ${formatDuration(run.elapsedMs)}</div>
      <div class="sync-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${run.percent}" aria-label="Price history capture"><div class="sync-bar-fill" style="width:${run.percent}%"></div></div>
      ${step ? `<div class="muted">${esc(step.label)}${stepDetail(step) ? ` · ${esc(stepDetail(step))}` : ''}</div>` : ''}
    </div>`;
}

function lastRunHtml(status) {
  const runs = [status.last.backfill, status.last.today].filter(Boolean).sort((a, b) => b.finishedAt - a.finishedAt);
  const run = runs[0];
  if (!run) return '';
  const what = run.mode === 'backfill' ? 'Backfill' : 'Daily capture';
  if (run.status === 'failed') return `<div class="sync-warning"><i class="ph ph-warning"></i><span>${what} failed: ${esc(run.error)}</span></div>`;
  const s = run.summary;
  return `<p class="muted cp-small">${what} finished ${new Date(run.finishedAt).toLocaleString()} in ${formatDuration(run.finishedAt - run.startedAt)}${s ? `: ${s.series.toLocaleString()} price series, ${s.points.toLocaleString()} new points` : ''}.</p>`;
}

function render(status) {
  const root = el();
  if (!root) return;
  const { coverage: c, settings } = status;
  const running = status.running;
  root.innerHTML = `
    <h4>Price history</h4>
    <p class="cp-small">Every price update is kept, so cards, decks and your collection get value charts and buy signals. Stored as price changes only, about 15 bytes each.</p>
    ${status.offerEuroBackfill && !status.offerBackfill && !running ? `
      <div class="ph-offer">
        <span><strong>Add 90 days of Cardmarket history?</strong> Someone here uses Cardmarket prices, and this server hasn't recorded them for long. It's the same 150 MB download as before; the history you have stays.</span>
        <button type="button" class="btn btn-primary btn-sm" data-ph="backfill"><i class="ph ph-clock-counter-clockwise"></i> Backfill 90 days</button>
      </div>` : ''}
    ${status.offerBackfill && !running ? `
      <div class="ph-offer">
        <span><strong>Start with 90 days of history?</strong> MTGJSON publishes the last 90 days of prices (a 150 MB download, about a minute). Without it, charts fill in one day at a time.</span>
        <button type="button" class="btn btn-primary btn-sm" data-ph="backfill"><i class="ph ph-clock-counter-clockwise"></i> Backfill 90 days</button>
      </div>` : ''}
    <div class="ph-facts">
      <span>Days: <strong>${c.days}</strong>${c.days ? ` (${esc(c.firstDate)} to ${esc(c.lastDate)})` : ''}</span>
      <span>Series: <strong>${(status.series || 0).toLocaleString()}</strong></span>
      <span>Price changes: <strong>${(status.points || 0).toLocaleString()}</strong></span>
      <span>Size: <strong>${mb(status.sizeBytes)}</strong></span>
    </div>
    ${running ? jobHtml(running) : lastRunHtml(status)}
    <div class="ph-actions">
      ${!status.offerBackfill && !status.offerEuroBackfill ? `<button type="button" class="btn btn-secondary btn-sm" data-ph="backfill" ${running ? 'disabled' : ''}><i class="ph ph-clock-counter-clockwise"></i> Backfill 90 days</button>` : ''}
      <button type="button" class="btn btn-secondary btn-sm" data-ph="today" ${running ? 'disabled' : ''}><i class="ph ph-download-simple"></i> Capture today's prices</button>
    </div>
    <div class="ph-settings">
      <label>Keep history for
        <select data-ph-setting="scope">
          <option value="all" ${settings.scope === 'all' ? 'selected' : ''}>All printings</option>
          <option value="tracked" ${settings.scope === 'tracked' ? 'selected' : ''}>Only printings someone owns, watches or has in a deck</option>
        </select>
      </label>
      <label>Keep for
        <select data-ph-setting="retentionDays">${RETENTION.map(([v, l]) => `<option value="${v}" ${settings.retentionDays === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
      </label>
      <label class="ph-toggle"><input type="checkbox" data-ph-setting="dailyCapture" ${settings.dailyCapture ? 'checked' : ''}> Capture prices daily (07:30 UTC)</label>
    </div>
    <p class="muted cp-small">All printings keeps about 350 MB a year. The daily capture also refreshes current prices between weekly card data refreshes.</p>`;
}

async function refresh() {
  clearTimeout(pollTimer);
  let status;
  try {
    status = await priceHistoryApi.status();
  } catch {
    if (el()) el().innerHTML = '';
    return;
  }
  render(status);
  if (status.running) {
    wasRunning = true;
    pollTimer = setTimeout(refresh, POLL_MS);
  } else if (wasRunning) {
    wasRunning = false;
    const run = [status.last.backfill, status.last.today].filter(Boolean).sort((a, b) => b.finishedAt - a.finishedAt)[0];
    if (run?.status === 'failed') showToast('Price history capture failed', 'error');
    else showToast('Price history updated', 'success');
  }
}

async function start(mode) {
  if (mode === 'backfill') {
    const ok = await confirmDialog({
      title: 'Backfill 90 days of prices?',
      message: 'This downloads MTGJSON\'s price history (about 150 MB) and takes about a minute. The site stays up while it runs.',
      confirmText: 'Backfill',
    });
    if (!ok) return;
  }
  try {
    await priceHistoryApi.capture(mode);
    wasRunning = true;
    refresh();
  } catch (error) {
    showToast(error.message, 'error');
  }
}

/** Show the block; Settings calls this for admins only. */
export const loadPriceHistoryAdmin = () => refresh();

export function setupPriceHistoryAdmin() {
  document.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-ph]');
    if (btn && el()?.contains(btn)) start(btn.dataset.ph);
  });
  document.addEventListener('change', async (e) => {
    const input = e.target.closest('[data-ph-setting]');
    if (!input || !el()?.contains(input)) return;
    const key = input.dataset.phSetting;
    const value = key === 'dailyCapture' ? input.checked : key === 'retentionDays' ? Number(input.value) : input.value;
    try {
      await api.updateAdminSettings({ priceHistory: { [key]: value } });
      showToast('Saved', 'success', 1200);
    } catch (error) {
      showToast(`Couldn't save: ${error.message}`, 'error');
    }
  });
}
