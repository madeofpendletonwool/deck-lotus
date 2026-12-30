/**
 * Settings → API: the in-app API reference (from utils/apiCatalog.js), plus the API key list
 * and "new key" dialog the Settings page uses.
 */
import { esc as escapeHtml } from '../utils/escape.js';
import api from '../services/api.js';
import { showToast, openModal, closeModal, copyText } from '../utils/ui.js';
import { PRICE_SOURCE_HEADER, PRICE_SOURCES } from '../../../shared/priceSources.js';
import { API_GROUPS, curlFor, examplePath, WEBHOOK_HEADERS, VERIFY_NODE, VERIFY_PYTHON } from '../utils/apiCatalog.js';
import { phaseEnabled, phaseSimEnabled } from '../utils/phase.js';
import { EVENT_TYPES } from '../../../shared/notificationEvents.js';


/** "3 minutes ago", "2 days ago", or a date for anything older than a month. */
export function timeAgo(value) {
  if (!value) return 'never';
  // SQLite CURRENT_TIMESTAMP is UTC without a zone
  const date = new Date(/Z|[+-]\d\d:?\d\d$/.test(value) ? value : `${String(value).replace(' ', 'T')}Z`);
  const seconds = Math.round((Date.now() - date.getTime()) / 1000);
  if (!Number.isFinite(seconds)) return 'never';
  if (seconds < 60) return 'just now';
  const units = [[60, 'minute'], [24, 'hour'], [30, 'day']];
  let n = seconds / 60;
  for (const [size, unit] of units) {
    if (n < size) return `${Math.floor(n)} ${unit}${Math.floor(n) === 1 ? '' : 's'} ago`;
    n /= size;
  }
  return date.toLocaleDateString();
}

const codeBlock = (text, label = 'Copy') => `
  <div class="apidoc-code">
    <button class="btn btn-ghost btn-sm apidoc-copy" data-copy="${escapeHtml(text)}" title="${label}"><i class="ph ph-copy"></i></button>
    <pre><code>${escapeHtml(text)}</code></pre>
  </div>`;

function renderDocs() {
  const root = document.getElementById('api-docs-content');
  const base = window.location.origin;
  const shown = API_GROUPS.filter((g) => (!g.needsPhase || phaseEnabled()) && (g.needs !== 'phase-sim' || phaseSimEnabled()));
  const toc = shown.map((g) => `<a href="#api-${g.id}">${escapeHtml(g.title)}</a>`).join('') + '<a href="#api-webhooks">Webhooks</a>';
  const groups = shown.map((g) => `
    <section class="apidoc-group" id="api-${g.id}">
      <h3>${escapeHtml(g.title)}</h3>
      ${g.endpoints.map((e) => `
        <article class="apidoc-endpoint">
          <div class="apidoc-sig">
            <span class="apidoc-method apidoc-${e.method.toLowerCase()}">${e.method}</span>
            <code>${escapeHtml(e.path)}</code>
          </div>
          <p>${escapeHtml(e.summary)}</p>
          ${codeBlock(curlFor(e, { baseUrl: base }), `Copy curl for ${examplePath(e)}`)}
        </article>`).join('')}
    </section>`).join('');

  const events = EVENT_TYPES.map((e) => `
    <tr>
      <td><code>${e.type}</code>${e.planned ? ' <span class="badge apidoc-planned">planned</span>' : ''}</td>
      <td>${escapeHtml(e.description)}</td>
    </tr>`).join('');
  const sample = EVENT_TYPES[0];
  const envelope = JSON.stringify({ id: '2b1f…', type: sample.type, created_at: '2026-12-04T15:00:00.000Z', user_id: 1, data: sample.sample }, null, 2);

  root.innerHTML = `
    <section class="apidoc-intro settings-section">
      <p>Every request needs your API key in the <code>X-API-Key</code> header. Create one in
        <a href="/settings" data-nav>Settings → API Keys</a>; read-only keys can only make GET requests.
        The examples read the key from a shell variable:</p>
      ${codeBlock('export DECK_LOTUS_KEY=paste-your-key-here')}
      <p class="apidoc-muted">Responses are JSON. Errors come back as <code>{ "error": "message" }</code> with a 4xx or 5xx status.
        While card data is updating, writes answer 503 for a minute or two.</p>
      <p class="apidoc-muted">Prices are in US dollars unless you name a price source: send <code>${PRICE_SOURCE_HEADER}: cardmarket</code>
        for euros. The sources are ${PRICE_SOURCES.map((s) => `<code>${s.id}</code>`).join(', ')}, and the response's own
        <code>${PRICE_SOURCE_HEADER}</code> header says which one it used.</p>
      <p class="apidoc-muted">Connecting an AI assistant? Use the MCP server instead, no API key needed:
        <a href="/settings" data-nav>Settings → MCP server</a>.</p>
      <nav class="apidoc-toc">${toc}</nav>
    </section>
    ${groups}
    <section class="apidoc-group" id="api-webhooks">
      <h3>Webhooks and notifications</h3>
      <p>Channels are set up in <a href="/settings" data-nav>Settings → Notifications</a>. A generic webhook gets a
        <code>POST</code> with this JSON body for every event it subscribes to:</p>
      ${codeBlock(envelope)}
      <table class="apidoc-table">
        <thead><tr><th>Header</th><th>Meaning</th></tr></thead>
        <tbody>${WEBHOOK_HEADERS.map(([h, d]) => `<tr><td><code>${h}</code></td><td>${escapeHtml(d)}</td></tr>`).join('')}</tbody>
      </table>
      <h4>Verifying the signature</h4>
      <p>Compute an HMAC-SHA256 of <code>&lt;timestamp&gt;.&lt;raw body&gt;</code> with the channel's secret (shown once when you create the
        channel; rotate it any time) and compare it to the header in constant time. Refuse old timestamps to stop replays.</p>
      ${codeBlock(VERIFY_NODE)}
      ${codeBlock(VERIFY_PYTHON)}
      <h4>Delivery</h4>
      <p>Answer with any 2xx within 10 seconds. Network errors, 408, 429 and 5xx are retried after 5 s, 30 s and 2 minutes; other answers are not.
        Redirects are not followed. After 5 deliveries in a row fail, the channel turns itself off until you turn it back on.
        Discord channels get one embed per event; ntfy channels get a plain-text message with a title, tags and priority.</p>
      <h4>Events</h4>
      <table class="apidoc-table">
        <thead><tr><th>Type</th><th>When</th></tr></thead>
        <tbody>${events}</tbody>
      </table>
    </section>`;
}

export function setupApiDocs() {
  const root = document.getElementById('api-docs-content');
  if (!root) return;
  window.addEventListener('page:api-docs', () => {
    renderDocs();
    if (window.location.hash) document.querySelector(window.location.hash)?.scrollIntoView();
  });
  root.addEventListener('click', async (e) => {
    const copy = e.target.closest('.apidoc-copy');
    if (copy) {
      await copyText(copy.dataset.copy);
      showToast('Copied', 'success', 1500);
      return;
    }
    const toc = e.target.closest('.apidoc-toc a');
    if (toc) {
      e.preventDefault();
      document.querySelector(toc.getAttribute('href'))?.scrollIntoView({ behavior: 'smooth' });
    }
  });
  // In-app links (Settings, the docs link in Settings) without a full page load
  document.addEventListener('click', (e) => {
    const link = e.target.closest('#api-docs-back, #open-api-docs-link, #api-docs-content a[data-nav]');
    if (!link || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    window.dispatchEvent(new CustomEvent('navigate', { detail: { path: link.getAttribute('href') } }));
  });
}

// ── API keys (used by the Settings page) ─────────────────────────────────────

export function renderApiKeyList(container, apiKeys, reload, revoke) {
  if (!container) return;
  if (!apiKeys.length) {
    container.innerHTML = '<p class="apidoc-muted">No API keys yet</p>';
    return;
  }
  container.innerHTML = apiKeys.map((key) => `
    <div class="api-key-item">
      <div>
        <strong>${escapeHtml(key.name)}</strong>
        <span class="badge ${key.scope === 'read' ? 'apikey-read' : 'apikey-full'}">${key.scope === 'read' ? 'Read-only' : 'Full access'}</span>
        <div class="apidoc-muted apikey-meta">
          Created ${new Date(`${String(key.created_at).replace(' ', 'T')}Z`).toLocaleDateString()} ·
          Last used <span title="${escapeHtml(key.last_used || '')}">${timeAgo(key.last_used)}</span>
        </div>
      </div>
      <div class="btn-row">
        <button class="btn btn-ghost btn-sm" data-rename-key="${key.id}" data-name="${escapeHtml(key.name)}">Rename</button>
        <button class="btn btn-danger btn-sm" data-revoke-key="${key.id}">Revoke</button>
      </div>
    </div>`).join('');
  container.querySelectorAll('[data-revoke-key]').forEach((btn) => btn.addEventListener('click', () => revoke(btn.dataset.revokeKey)));
  container.querySelectorAll('[data-rename-key]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const name = prompt('New name for this key:', btn.dataset.name);
      if (!name || name === btn.dataset.name) return;
      try {
        await api.renameApiKey(btn.dataset.renameKey, name);
        showToast('API key renamed', 'success');
        reload();
      } catch (error) {
        showToast(`Rename failed: ${error.message}`, 'error');
      }
    });
  });
}

/** Ask for a name and scope, create the key, and show it once. */
export function openApiKeyDialog(onCreated) {
  const body = document.getElementById('api-key-modal-body');
  body.innerHTML = `
    <h2>New API key</h2>
    <form id="api-key-form" class="nc-form">
      <div class="form-group">
        <label for="api-key-name">Name</label>
        <input id="api-key-name" maxlength="80" required placeholder="Home Assistant" autocomplete="off" />
      </div>
      <fieldset class="nc-fieldset">
        <legend>Access</legend>
        <label class="nc-radio"><input type="radio" name="api-key-scope" value="full" checked />
          <span><strong>Full access</strong><br><small>Read and change decks, collection and settings.</small></span></label>
        <label class="nc-radio"><input type="radio" name="api-key-scope" value="read" />
          <span><strong>Read-only</strong><br><small>GET requests only. Good for dashboards and price lookups.</small></span></label>
      </fieldset>
      <div class="btn-row nc-actions">
        <button type="button" class="btn btn-ghost" data-close>Cancel</button>
        <button type="submit" class="btn btn-primary">Create key</button>
      </div>
    </form>`;
  openModal('api-key-modal');
  body.querySelector('#api-key-name').focus();
  body.querySelector('[data-close]').addEventListener('click', () => closeModal('api-key-modal'));
  body.querySelector('#api-key-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = body.querySelector('#api-key-name').value.trim();
    const scope = body.querySelector('input[name="api-key-scope"]:checked').value;
    try {
      const result = await api.createApiKey(name, scope);
      body.innerHTML = `
        <h2>API key created</h2>
        <p><strong>Save this key now.</strong> It will not be shown again.</p>
        <div class="api-key-code" id="new-api-key">${escapeHtml(result.apiKey)}</div>
        <p class="apidoc-muted">Send it in the <code>X-API-Key</code> header. <a href="/settings/api" id="api-key-docs-link">See the API docs</a>.</p>
        <div class="btn-row nc-actions">
          <button class="btn btn-secondary" id="copy-new-key"><i class="ph ph-copy"></i> Copy</button>
          <button class="btn btn-primary" data-close>Done</button>
        </div>`;
      body.querySelector('#copy-new-key').addEventListener('click', async () => {
        await copyText(result.apiKey);
        showToast('Key copied', 'success', 1500);
      });
      body.querySelector('[data-close]').addEventListener('click', () => closeModal('api-key-modal'));
      body.querySelector('#api-key-docs-link').addEventListener('click', (ev) => {
        ev.preventDefault();
        closeModal('api-key-modal');
        window.dispatchEvent(new CustomEvent('navigate', { detail: { path: '/settings/api' } }));
      });
      onCreated?.();
    } catch (error) {
      showToast(`Failed to create key: ${error.message}`, 'error');
    }
  });
}

