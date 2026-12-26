/**
 * Settings → Phase: the private deck feed URL with the steps for adding it in Phase, whether games
 * played there are logged, and the state of the card support data. Built only when the server has Phase configured (utils/phase.js).
 */
import api from '../services/api.js';
import { phaseEnabled, phaseUrl } from '../utils/phase.js';
import { showToast, copyText, confirmDialog } from '../utils/ui.js';
import { supportNote } from './phaseCoverage.js';
import '../styles/phase.css';

const esc = (text) => String(text ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const plural = (n, word) => `${Number(n).toLocaleString()} ${word}${n === 1 ? '' : 's'}`;
const when = (iso) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

let feed = null;
let coverage = null;
let play = null; // { auto_log, last_result_at }
let format = null; // null until picked: the only format there is, or all decks

const host = () => document.getElementById('phase-section');

function chosenFormat() {
  const ids = feed.formats.map((f) => f.id);
  if (format != null) return ids.includes(format) ? format : '';
  return feed.formats.length === 1 && feed.formats[0].decks === feed.decks ? ids[0] : '';
}

function feedUrl() {
  const chosen = chosenFormat();
  return `${window.location.origin}${feed.path}${chosen ? `?format=${encodeURIComponent(chosen)}` : ''}`;
}

/** Browsers don't let an https page read http addresses. */
const blockedByHttps = () => phaseUrl()?.startsWith('https:') && window.location.protocol === 'http:';

function feedHtml() {
  if (!feed) {
    return `
      <p>Make a private link to your decks and add it in Phase. Edits you make here show up there when it refreshes.</p>
      <button type="button" class="btn btn-primary" data-phase="create">Create deck link</button>`;
  }
  const chosen = chosenFormat();
  const mixed = !chosen && feed.formats.length > 0;
  return `
    ${feed.decks ? '' : '<p class="phase-warning"><i class="ph ph-warning"></i><span>None of your decks have cards yet. Phase won’t accept the link until one does.</span></p>'}
    <div class="phase-feed-row">
      ${feed.formats.length ? `<select data-phase-format aria-label="Decks in the link">
        <option value="">All decks (${feed.decks})</option>
        ${feed.formats.map((f) => `<option value="${esc(f.id)}"${f.id === chosen ? ' selected' : ''}>${esc(f.label)} (${f.decks})</option>`).join('')}
      </select>` : ''}
      <input type="text" readonly value="${esc(feedUrl())}" aria-label="Deck link" data-phase-url>
      <button type="button" class="btn btn-primary" data-phase="copy"><i class="ph ph-copy btn-icon"></i> Copy</button>
    </div>
    ${mixed ? '<p class="phase-hint">With all decks in one link, press “Show all decks” on Phase’s Play page to see them. A link for one format shows its decks there right away, and you can add several.</p>' : ''}
    <ol class="phase-steps">
      <li>In Phase, open Decks, then Subscriptions, then Manage Feeds.</li>
      <li>Paste the link at the bottom and press Add.</li>
      <li>Your decks appear with Phase’s starter decks. It looks for changes once a day; Refresh All gets them now.</li>
    </ol>
    <p class="phase-hint">${feed.last_read_at ? `Last read ${esc(when(feed.last_read_at))}.` : 'Not read by Phase yet.'}
      ${feed.empty_decks ? `${plural(feed.empty_decks, 'empty deck')} left out.` : ''}
      Cubes aren’t included. Anyone with the link can see your deck lists.</p>
    <div class="phase-actions">
      <button type="button" class="btn btn-ghost btn-sm" data-phase="regenerate">Replace link</button>
      <button type="button" class="btn btn-ghost btn-sm danger" data-phase="revoke">Turn off</button>
    </div>`;
}

function coverageHtml() {
  if (!coverage) return '';
  const summary = coverage.ready
    ? `Phase fully supports ${coverage.supported.toLocaleString()} of ${plural(coverage.total, 'card')}. Each deck’s page shows which of its cards aren’t.`
    : coverage.error ? 'The list of supported cards couldn’t be downloaded.' : 'The list of supported cards is on its way.';
  return `
    <p>${summary}</p>
    <p class="phase-hint">${coverage.ready ? supportNote(coverage) : ''}
      ${coverage.error ? `Last check failed: ${esc(coverage.error)}. It’s tried again every hour.` : ''}</p>
    <button type="button" class="btn btn-ghost btn-sm" data-phase="coverage">Check for updates</button>`;
}

function playHtml() {
  if (!play) return '<p>Couldn’t load this setting. Reload the page to try again.</p>';
  return `
    <div class="feature-toggles"><label class="feature-toggle">
      <input type="checkbox" data-phase-auto-log${play.auto_log ? ' checked' : ''}>
      <span class="feature-toggle-text"><strong>Log games I play in Phase</strong>
      <span>Games started with Play in Phase are added to the deck’s Games tab when they end. They stay out of your paper record. This needs the patched Phase client; the README has the steps.</span></span>
    </label></div>
    <p class="phase-hint">${play.last_result_at ? `Last game logged ${esc(when(play.last_result_at))}.` : 'No games logged from Phase yet.'}</p>
    <div class="phase-actions"><button type="button" class="btn btn-ghost btn-sm" data-phase="disconnect">Disconnect opened decks</button></div>`;
}

function draw() {
  const el = host();
  if (!el) return;
  el.innerHTML = `
    <h3>Phase</h3>
    <p>Play your decks in your own Phase.</p>
    <a class="btn btn-secondary" href="${esc(phaseUrl())}" target="_blank" rel="noopener"><i class="ph ph-arrow-square-out btn-icon"></i> Open Phase</a>
    <div class="phase-block">
      <h4>Your decks in Phase</h4>
      ${blockedByHttps() ? '<p class="phase-warning"><i class="ph ph-warning"></i><span>Phase is on https and you opened Deck Lotus over http, so browsers will block Phase from reading this link. Open Deck Lotus on its https address and copy the link there.</span></p>' : ''}
      ${feedHtml()}
    </div>
    <div class="phase-block">
      <h4>Games</h4>
      ${playHtml()}
    </div>
    <div class="phase-block">
      <h4>Card support</h4>
      ${coverageHtml()}
    </div>`;
}

async function load() {
  if (!phaseEnabled()) {
    host()?.replaceChildren();
    return;
  }
  const [feedResult, coverageResult, playResult] = await Promise.allSettled([
    api.request('/phase/feed'), api.request('/phase/coverage'), api.request('/phase/play/settings'),
  ]);
  if (feedResult.status === 'rejected') {
    host().innerHTML = '<h3>Phase</h3><p>Couldn’t load the Phase settings. Reload the page to try again.</p>';
    return;
  }
  feed = feedResult.value.feed;
  coverage = coverageResult.value?.status ?? null;
  play = playResult.value ?? null;
  draw();
}

const actions = {
  async create() {
    ({ feed } = await api.request('/phase/feed', { method: 'POST' }));
  },
  async copy() {
    if (await copyText(feedUrl())) showToast('Link copied', 'success', 1500);
    else host().querySelector('[data-phase-url]').select();
  },
  async regenerate() {
    const ok = await confirmDialog({
      title: 'Replace the link?',
      message: 'The old link stops working right away. In Phase, unsubscribe from the old feed first, then add the new link.',
      confirmText: 'Replace',
    });
    if (!ok) return;
    ({ feed } = await api.request('/phase/feed/regenerate', { method: 'POST' }));
    showToast('New link ready', 'success', 1500);
  },
  async revoke() {
    const ok = await confirmDialog({
      title: 'Turn off the link?',
      message: 'Phase can’t read your decks any more. It keeps the copies it has until you unsubscribe there.',
      confirmText: 'Turn off',
      danger: true,
    });
    if (!ok) return;
    ({ feed } = await api.request('/phase/feed', { method: 'DELETE' }));
    format = null;
  },
  async disconnect() {
    const ok = await confirmDialog({
      title: 'Disconnect opened decks?',
      message: 'Decks already opened in Phase can’t log games any more, including results still on their way. Press Play in Phase on a deck to connect it again.',
      confirmText: 'Disconnect',
    });
    if (!ok) return;
    play = await api.request('/phase/play/reset', { method: 'POST' });
    showToast('Disconnected', 'success', 1500);
  },
  async coverage() {
    const { status } = await api.request('/phase/coverage/refresh', { method: 'POST' });
    coverage = status;
    if (status.error) showToast('Couldn’t check for updates', 'error');
    else showToast('Card support is up to date', 'success', 1500);
  },
};

export function setupPhaseSettings() {
  window.addEventListener('page:settings', load);
  host()?.addEventListener('click', async (e) => {
    const button = e.target.closest('[data-phase]');
    if (!button) return;
    button.disabled = true;
    try {
      await actions[button.dataset.phase]();
      if (button.dataset.phase !== 'copy') draw();
    } catch (error) {
      showToast(error.message, 'error');
    } finally {
      button.disabled = false;
    }
  });
  host()?.addEventListener('change', async (e) => {
    if (e.target.matches('[data-phase-auto-log]')) {
      const next = e.target.checked;
      try {
        play = await api.request('/phase/play/settings', { method: 'PUT', body: JSON.stringify({ auto_log: next }) });
        showToast(next ? 'Games from Phase will be logged' : 'Games from Phase won’t be logged', 'success', 2000);
      } catch (error) {
        e.target.checked = !next;
        showToast(error.message, 'error');
      }
      return;
    }
    if (!e.target.matches('[data-phase-format]')) return;
    format = e.target.value;
    draw();
  });
}
