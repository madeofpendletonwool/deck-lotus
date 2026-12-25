/**
 * Settings → MCP server, just below API Keys.
 *
 * One MCP token per user. The saved token loads into the field as dots; the eye shows it.
 * Auto-generate fills the field with a strong random token; Save stores it and the MCP sidecar
 * accepts it from the very next request, while the old one stops working. The config snippets
 * below carry the saved token.
 */
import api from '../services/api.js';
import { showToast, copyText, confirmDialog } from '../utils/ui.js';
import { mcpUrl, mcpSnippets } from '../utils/mcpConfig.js';
import { timeAgo } from './apiDocs.js';

let state = null; // the last GET /api/mcp/settings
let revealed = false; // the eye: show the token instead of dots

function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text ?? '';
  return div.innerHTML;
}

/** Safe inside a quoted attribute too (innerHTML leaves quotes alone, which cut data-copy short). */
const escapeAttr = (text) => escapeHtml(text).replace(/"/g, '&quot;').replace(/'/g, '&#39;');

function statusLine(sidecar) {
  if (sidecar?.online) {
    return `<span class="badge mcp-online"><i class="ph-fill ph-circle"></i> Running</span>
      <span class="apidoc-muted">MCP server ${escapeHtml(sidecar.version || '')} checked in ${timeAgo(sidecar.lastSeen)}</span>`;
  }
  return `<span class="badge mcp-offline"><i class="ph ph-circle"></i> Not running</span>
    <span class="apidoc-muted">${sidecar?.lastSeen
      ? `Last seen ${timeAgo(sidecar.lastSeen)}.`
      : 'The <code>deck-lotus-mcp</code> container hasn\'t checked in.'} Start it with <code>docker compose up -d</code>; you can save a token meanwhile.</span>`;
}

function render() {
  const root = document.getElementById('mcp-settings');
  if (!root || !state) return;
  const url = mcpUrl(state.sidecar);
  const scope = state.scope || 'full';
  const preview = state.previewWrites !== false;
  const snippets = mcpSnippets(url, state.token);
  // Saving or removing re-renders the panel: keep the snippets open if they were
  const snippetsOpen = !!root.querySelector('.mcp-snippets[open]');

  root.innerHTML = `
    <div class="mcp-status">${statusLine(state.sidecar)}</div>
    <div class="form-group mcp-url">
      <label>Server URL</label>
      <div class="mcp-field-row">
        <input type="text" readonly value="${escapeAttr(url)}" id="mcp-url" />
        <button type="button" class="btn btn-ghost btn-sm" data-copy="${escapeAttr(url)}" title="Copy URL"><i class="ph ph-copy"></i></button>
      </div>
    </div>
    <form id="mcp-form" class="mcp-form" autocomplete="off">
      <div class="form-group">
        <label for="mcp-token">MCP token</label>
        <div class="mcp-field-row">
          <input type="${revealed ? 'text' : 'password'}" id="mcp-token" spellcheck="false" autocomplete="new-password"
            value="${escapeAttr(state.token || '')}"
            placeholder="${state.configured ? 'A token is saved but can\'t be shown. Auto-generate a new one to see it here' : 'No token yet: auto-generate one'}" />
          <button type="button" class="btn btn-ghost btn-sm" id="mcp-reveal" title="${revealed ? 'Hide token' : 'Show token'}" aria-pressed="${revealed}"><i class="ph ${revealed ? 'ph-eye-slash' : 'ph-eye'}"></i></button>
          <button type="button" class="btn btn-secondary btn-sm" id="mcp-generate"><i class="ph ph-magic-wand btn-icon"></i><span class="btn-text">Auto-generate</span></button>
        </div>
        <div class="apidoc-muted mcp-meta">${state.configured
          ? `Token saved ${timeAgo(state.createdAt)} · last used ${timeAgo(state.lastUsed)}`
          : 'Assistants can\'t connect until a token is saved.'}</div>
      </div>
      <fieldset class="nc-fieldset">
        <legend>Access</legend>
        <label class="nc-radio"><input type="radio" name="mcp-scope" value="full" ${scope === 'full' ? 'checked' : ''} />
          <span><strong>Full access</strong><br><small>Read and change decks and collection. Deck edits save a version you can restore.</small></span></label>
        <label class="nc-radio"><input type="radio" name="mcp-scope" value="read" ${scope === 'read' ? 'checked' : ''} />
          <span><strong>Read-only</strong><br><small>Look things up only.</small></span></label>
        <label class="nc-radio mcp-preview"><input type="checkbox" id="mcp-preview" ${preview ? 'checked' : ''} ${scope === 'read' ? 'disabled' : ''} />
          <span><strong>Preview changes before saving</strong><br><small>The assistant shows what would change and asks first. Turn off to let it make
          changes straight away (faster). Deck edits still save a version, and deleting a deck or replacing your collection still needs your OK.</small></span></label>
      </fieldset>
      <div class="btn-row">
        <button type="submit" class="btn btn-primary" id="mcp-save">Save</button>
        ${state.configured ? '<button type="button" class="btn btn-danger" id="mcp-remove">Remove token</button>' : ''}
      </div>
    </form>
    <details class="mcp-snippets"${snippetsOpen ? ' open' : ''}>
      <summary>Connect an assistant</summary>
      ${state.token ? '' : '<p class="apidoc-muted">Paste your token where it says &lt;your MCP token&gt;.</p>'}
      ${snippets.map((s) => `
        <div class="mcp-snippet">
          <div><strong>${escapeHtml(s.label)}</strong> <span class="apidoc-muted">${escapeHtml(s.hint)}</span></div>
          <div class="apidoc-code">
            <button type="button" class="btn btn-ghost btn-sm apidoc-copy" data-copy="${escapeAttr(s.text)}" title="Copy"><i class="ph ph-copy"></i></button>
            <pre><code>${escapeHtml(s.text)}</code></pre>
          </div>
        </div>`).join('')}
    </details>`;
}

/** Point the eye button at the field's current state. */
function syncEye(root) {
  const eye = root.querySelector('#mcp-reveal');
  if (!eye) return;
  eye.title = revealed ? 'Hide token' : 'Show token';
  eye.setAttribute('aria-pressed', String(revealed));
  eye.innerHTML = `<i class="ph ${revealed ? 'ph-eye-slash' : 'ph-eye'}"></i>`;
}

async function load() {
  try {
    state = await api.getMcpSettings();
    render();
  } catch (error) {
    const root = document.getElementById('mcp-settings');
    if (root) root.innerHTML = `<p class="apidoc-muted">Couldn't load MCP settings: ${escapeHtml(error.message)}</p>`;
  }
}

async function save(root) {
  const token = root.querySelector('#mcp-token').value.trim();
  const scope = root.querySelector('input[name="mcp-scope"]:checked')?.value || 'full';
  const previewWrites = root.querySelector('#mcp-preview')?.checked !== false;
  if (!token && !state.configured) {
    showToast('Enter a token or use Auto-generate first', 'warning');
    return;
  }
  const button = root.querySelector('#mcp-save');
  button.disabled = true;
  try {
    const changed = !!token && token !== state.token;
    state = await api.saveMcpSettings(changed ? { token, scope, previewWrites } : { scope, previewWrites });
    render();
    showToast(changed ? 'MCP token saved. The MCP server uses it from now on' : 'MCP access updated', 'success');
  } catch (error) {
    button.disabled = false;
    showToast(`Couldn't save: ${error.message}`, 'error');
  }
}

export function setupMcpSettings() {
  const root = document.getElementById('mcp-settings');
  if (!root) return;

  root.addEventListener('click', async (e) => {
    const copy = e.target.closest('[data-copy]');
    if (copy) {
      await copyText(copy.dataset.copy);
      showToast('Copied', 'success', 1500);
      return;
    }
    if (e.target.closest('#mcp-generate')) {
      try {
        const { token } = await api.generateMcpToken();
        const input = root.querySelector('#mcp-token');
        input.value = token;
        revealed = true;
        input.type = 'text';
        syncEye(root);
        showToast('Token generated. Save to use it', 'info');
      } catch (error) {
        showToast(`Couldn't generate a token: ${error.message}`, 'error');
      }
      return;
    }
    if (e.target.closest('#mcp-reveal')) {
      revealed = !revealed;
      root.querySelector('#mcp-token').type = revealed ? 'text' : 'password';
      syncEye(root);
      return;
    }
    if (e.target.closest('#mcp-remove')) {
      const ok = await confirmDialog({
        title: 'Remove MCP token?',
        message: 'Assistants using it lose access straight away.',
        confirmText: 'Remove',
        danger: true,
      });
      if (!ok) return;
      try {
        state = await api.deleteMcpToken();
        render();
        showToast('MCP token removed', 'success');
      } catch (error) {
        showToast(`Couldn't remove: ${error.message}`, 'error');
      }
    }
  });

  // Previewing only applies to Full access: read-only tokens can't change anything
  root.addEventListener('change', (e) => {
    if (e.target.name !== 'mcp-scope') return;
    const preview = root.querySelector('#mcp-preview');
    if (preview) preview.disabled = e.target.value === 'read';
  });

  root.addEventListener('submit', (e) => {
    e.preventDefault();
    save(root);
  });

  window.addEventListener('page:settings', () => {
    revealed = false;
    load();
  });
}
