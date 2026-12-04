/**
 * Settings → Notifications: the user's ntfy, Discord and webhook channels. Add or edit a channel,
 * pick its events, send a test, read the delivery log, rotate a webhook secret. Also wires the
 * admin "allow private network targets" toggle under Access Control.
 */
import api from '../services/api.js';
import { showToast, confirmDialog, openModal, closeModal, copyText } from '../utils/ui.js';
import { timeAgo } from './apiDocs.js';

const KIND_LABELS = { ntfy: 'ntfy', discord: 'Discord', webhook: 'Webhook' };
const KIND_ICONS = { ntfy: 'ph-bell-ringing', discord: 'ph-discord-logo', webhook: 'ph-webhooks-logo' };

let catalog = null; // { events, kinds, allowPrivateTargets }
let channels = [];

function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text ?? '';
  return div.innerHTML;
}

function target(channel) {
  const c = channel.config || {};
  if (channel.kind === 'ntfy') return `${c.server || 'https://ntfy.sh'}/${c.topic}`;
  return c.url || '';
}

function eventsLabel(types) {
  if (!types?.length) return 'No events (test messages only)';
  if (types.includes('*')) return 'All events';
  const labels = types.map((t) => catalog?.events.find((e) => e.type === t)?.label || t);
  return labels.length > 3 ? `${labels.slice(0, 3).join(', ')} +${labels.length - 3}` : labels.join(', ');
}

function statusBadge(channel) {
  if (!channel.enabled) return '<span class="nc-status nc-off">Off</span>';
  if (channel.last_status === 'failed') return `<span class="nc-status nc-warn" title="${channel.consecutive_failures} failed in a row">Failing</span>`;
  if (channel.last_status === 'ok') return '<span class="nc-status nc-ok">Working</span>';
  return '<span class="nc-status">Not used yet</span>';
}

function renderChannels() {
  const list = document.getElementById('channels-list');
  if (!list) return;
  if (!channels.length) {
    list.innerHTML = `
      <div class="nc-empty">
        <i class="ph ph-bell-simple-slash"></i>
        <p>No channels yet. Add an <strong>ntfy</strong> topic for phone push, a <strong>Discord</strong> webhook for a server channel,
          or a <strong>webhook</strong> to drive your own automations.</p>
      </div>`;
    return;
  }
  list.innerHTML = channels.map((c) => `
    <div class="nc-item${c.enabled ? '' : ' is-off'}" data-id="${c.id}">
      <div class="nc-item-main">
        <div class="nc-item-title">
          <i class="ph ${KIND_ICONS[c.kind]}"></i>
          <strong>${escapeHtml(c.name)}</strong>
          <span class="badge">${KIND_LABELS[c.kind]}</span>
          ${statusBadge(c)}
        </div>
        <div class="nc-item-meta"><code>${escapeHtml(target(c))}</code></div>
        <div class="nc-item-meta">${escapeHtml(eventsLabel(c.event_types))} · last delivery ${timeAgo(c.last_delivery_at)}</div>
        ${c.disabled_reason ? `<div class="nc-notice" role="status"><i class="ph ph-warning"></i> ${escapeHtml(c.disabled_reason)}</div>` : ''}
      </div>
      <div class="nc-item-actions">
        <label class="toggle-switch" title="${c.enabled ? 'Turn off' : 'Turn on'}">
          <input type="checkbox" data-action="toggle" ${c.enabled ? 'checked' : ''} aria-label="Channel on" />
          <span class="toggle-slider"></span>
        </label>
        <button class="btn btn-secondary btn-sm" data-action="test"><i class="ph ph-paper-plane-tilt"></i> Send test</button>
        <button class="btn btn-ghost btn-sm" data-action="log"><i class="ph ph-list-bullets"></i> Log</button>
        <button class="btn btn-ghost btn-sm" data-action="edit"><i class="ph ph-pencil-simple"></i> Edit</button>
        <button class="btn btn-ghost btn-sm nc-danger" data-action="delete" aria-label="Delete ${escapeHtml(c.name)}"><i class="ph ph-trash"></i></button>
      </div>
    </div>`).join('');
}

async function loadChannels() {
  try {
    if (!catalog) catalog = await api.getNotificationEvents();
    channels = (await api.getNotificationChannels()).channels;
    renderChannels();
  } catch (error) {
    console.error('Failed to load notification channels:', error);
  }
}

function eventCheckboxes(selected) {
  const all = selected.includes('*');
  const groups = new Map();
  for (const e of catalog.events.filter((x) => x.type !== 'test.ping')) {
    if (!groups.has(e.group)) groups.set(e.group, []);
    groups.get(e.group).push(e);
  }
  return `
    <label class="nc-check nc-check-all"><input type="checkbox" name="all-events" ${all ? 'checked' : ''} /> <span><strong>All events</strong>, including ones added later</span></label>
    <div class="nc-events${all ? ' is-disabled' : ''}">
      ${[...groups].map(([group, events]) => `
        <div class="nc-event-group">
          <div class="nc-event-group-title">${escapeHtml(group)}</div>
          ${events.map((e) => `
            <label class="nc-check" title="${escapeHtml(e.description)}">
              <input type="checkbox" name="event" value="${e.type}" ${all || selected.includes(e.type) ? 'checked' : ''} ${all ? 'disabled' : ''} />
              ${escapeHtml(e.label)}${e.planned ? ' <span class="nc-planned">coming</span>' : ''}
            </label>`).join('')}
        </div>`).join('')}
    </div>`;
}

function kindFields(kind, config = {}, editing = false) {
  if (kind === 'ntfy') {
    return `
      <div class="form-group"><label for="nc-server">Server</label>
        <input id="nc-server" value="${escapeHtml(config.server || 'https://ntfy.sh')}" placeholder="https://ntfy.sh" /></div>
      <div class="form-group"><label for="nc-topic">Topic</label>
        <input id="nc-topic" value="${escapeHtml(config.topic || '')}" placeholder="deck-lotus-${Math.random().toString(36).slice(2, 10)}" required pattern="[-_A-Za-z0-9]{1,64}" />
        <small class="nc-hint">Anyone who knows a topic on the public ntfy.sh server can read it, so pick something hard to guess.</small></div>
      <div class="form-group"><label for="nc-token">Access token <span class="nc-optional">optional</span></label>
        <input id="nc-token" type="password" autocomplete="off" placeholder="${editing && config.token ? `Saved (${escapeHtml(config.token)}); leave blank to keep` : 'tk_… for a protected topic'}" /></div>`;
  }
  const placeholder = kind === 'discord' ? 'https://discord.com/api/webhooks/…' : 'https://example.com/deck-lotus';
  // A Discord URL carries its token, so the server only sends it back masked; a plain webhook URL is not secret.
  const keepUrl = editing && kind === 'discord';
  const hint = kind === 'discord'
    ? 'In Discord: Server Settings → Integrations → Webhooks → New Webhook → Copy Webhook URL.'
    : 'Gets a signed JSON POST for each event. The signing secret is shown once, after you save.';
  return `
    <div class="form-group"><label for="nc-url">${kind === 'discord' ? 'Discord webhook URL' : 'URL'}</label>
      <input id="nc-url" type="url" ${keepUrl ? `placeholder="Saved; leave blank to keep"` : `placeholder="${placeholder}" value="${escapeHtml(editing ? config.url || '' : '')}" required`} />
      <small class="nc-hint">${hint}${catalog.allowPrivateTargets ? '' : ' Private and local network addresses are blocked on this server.'}</small></div>`;
}

function readConfig(body, kind) {
  const v = (id) => body.querySelector(id)?.value.trim();
  if (kind === 'ntfy') return { server: v('#nc-server'), topic: v('#nc-topic'), token: v('#nc-token') || undefined };
  const url = v('#nc-url');
  return url ? { url } : undefined;
}

function showSecret(secret, name) {
  const body = document.getElementById('channel-modal-body');
  body.innerHTML = `
    <h2>Signing secret for ${escapeHtml(name)}</h2>
    <p><strong>Copy it now.</strong> It won't be shown again; you can rotate it later.</p>
    <div class="api-key-code">${escapeHtml(secret)}</div>
    <p class="nc-hint">Each request carries <code>X-DeckLotus-Signature: sha256=…</code>, an HMAC-SHA256 of
      <code>&lt;X-DeckLotus-Timestamp&gt;.&lt;raw body&gt;</code> with this secret. <a href="/settings/api#api-webhooks" data-nav-docs>How to verify it</a>.</p>
    <div class="btn-row nc-actions">
      <button class="btn btn-secondary" id="nc-copy-secret"><i class="ph ph-copy"></i> Copy</button>
      <button class="btn btn-primary" data-close>Done</button>
    </div>`;
  openModal('channel-modal');
  body.querySelector('#nc-copy-secret').addEventListener('click', async () => {
    await copyText(secret);
    showToast('Secret copied', 'success', 1500);
  });
  body.querySelector('[data-close]').addEventListener('click', () => closeModal('channel-modal'));
  body.querySelector('[data-nav-docs]').addEventListener('click', (e) => {
    e.preventDefault();
    closeModal('channel-modal');
    window.dispatchEvent(new CustomEvent('navigate', { detail: { path: '/settings/api' } }));
  });
}

function openEditor(channel = null) {
  const body = document.getElementById('channel-modal-body');
  let kind = channel?.kind || 'ntfy';
  const render = () => {
    body.innerHTML = `
      <h2>${channel ? `Edit ${escapeHtml(channel.name)}` : 'Add a notification channel'}</h2>
      <form id="nc-form" class="nc-form">
        ${channel ? '' : `
        <div class="seg nc-kinds" role="radiogroup" aria-label="Channel type">
          ${catalog.kinds.map((k) => `<button type="button" class="seg-btn${k === kind ? ' active' : ''}" data-kind="${k}" role="radio" aria-checked="${k === kind}"><i class="ph ${KIND_ICONS[k]}"></i> ${KIND_LABELS[k]}</button>`).join('')}
        </div>`}
        <div class="form-group"><label for="nc-name">Name</label>
          <input id="nc-name" maxlength="80" value="${escapeHtml(channel?.name || '')}" placeholder="${KIND_LABELS[kind]}" /></div>
        ${kindFields(kind, channel?.config, !!channel)}
        <fieldset class="nc-fieldset"><legend>Events</legend>${eventCheckboxes(channel?.event_types || ['price.watch_hit'])}</fieldset>
        <div class="btn-row nc-actions">
          ${channel?.kind === 'webhook' ? '<button type="button" class="btn btn-ghost" id="nc-rotate">Rotate secret</button>' : ''}
          <span class="spacer"></span>
          <button type="button" class="btn btn-ghost" data-close>Cancel</button>
          <button type="submit" class="btn btn-primary">${channel ? 'Save' : 'Add channel'}</button>
        </div>
      </form>`;
    body.querySelectorAll('[data-kind]').forEach((b) => b.addEventListener('click', () => {
      kind = b.dataset.kind;
      render();
    }));
    const all = body.querySelector('input[name="all-events"]');
    all.addEventListener('change', () => {
      body.querySelector('.nc-events').classList.toggle('is-disabled', all.checked);
      body.querySelectorAll('input[name="event"]').forEach((cb) => {
        cb.disabled = all.checked;
        if (all.checked) cb.checked = true;
      });
    });
    body.querySelector('[data-close]').addEventListener('click', () => closeModal('channel-modal'));
    body.querySelector('#nc-rotate')?.addEventListener('click', async () => {
      const ok = await confirmDialog({ title: 'Rotate signing secret?', message: 'The old secret stops working straight away. Update your receiver with the new one.', confirmText: 'Rotate', danger: true });
      if (!ok) return;
      try {
        const { secret } = await api.rotateNotificationSecret(channel.id);
        showSecret(secret, channel.name);
      } catch (error) {
        showToast(error.message, 'error');
      }
    });
    body.querySelector('#nc-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const eventTypes = all.checked ? ['*'] : [...body.querySelectorAll('input[name="event"]:checked')].map((cb) => cb.value);
      const name = body.querySelector('#nc-name').value.trim();
      const config = readConfig(body, kind);
      try {
        if (channel) {
          await api.updateNotificationChannel(channel.id, { name, event_types: eventTypes, ...(config ? { config } : {}) });
          closeModal('channel-modal');
          showToast('Channel saved', 'success');
        } else {
          const result = await api.createNotificationChannel({ kind, name, config: config || {}, event_types: eventTypes });
          if (result.secret) showSecret(result.secret, result.channel.name);
          else closeModal('channel-modal');
          showToast('Channel added. Try "Send test".', 'success');
        }
        await loadChannels();
      } catch (error) {
        showToast(error.message, 'error', 5000);
      }
    });
  };
  render();
  openModal('channel-modal');
  body.querySelector('#nc-name').focus();
}

async function openLog(channel) {
  const body = document.getElementById('channel-modal-body');
  body.innerHTML = `<h2>Deliveries: ${escapeHtml(channel.name)}</h2><p class="nc-hint">Loading…</p>`;
  openModal('channel-modal');
  try {
    const { deliveries } = await api.getNotificationDeliveries(channel.id);
    body.innerHTML = `
      <h2>Deliveries: ${escapeHtml(channel.name)}</h2>
      <p class="nc-hint">The last 50. Failed deliveries are retried after 5 s, 30 s and 2 min.</p>
      ${deliveries.length ? `
      <div class="nc-log-wrap"><table class="nc-log">
        <thead><tr><th>When</th><th>Event</th><th>Status</th><th>Code</th><th>Tries</th></tr></thead>
        <tbody>${deliveries.map((d) => `
          <tr class="nc-log-${d.status}">
            <td title="${escapeHtml(d.created_at)}">${timeAgo(d.created_at)}</td>
            <td><code>${escapeHtml(d.event_type)}</code>${d.is_test ? ' <span class="nc-planned">test</span>' : ''}</td>
            <td><span class="nc-status ${d.status === 'ok' ? 'nc-ok' : d.status === 'failed' ? 'nc-off' : 'nc-warn'}">${d.status}</span></td>
            <td>${d.status_code ?? '–'}</td>
            <td>${d.attempts}</td>
          </tr>${d.error ? `<tr class="nc-log-error"><td colspan="5">${escapeHtml(d.error)}</td></tr>` : ''}`).join('')}
        </tbody></table></div>` : '<p>No deliveries yet.</p>'}
      <div class="btn-row nc-actions"><span class="spacer"></span><button class="btn btn-primary" data-close>Close</button></div>`;
    body.querySelector('[data-close]').addEventListener('click', () => closeModal('channel-modal'));
  } catch (error) {
    body.innerHTML += `<p class="nc-notice">${escapeHtml(error.message)}</p>`;
  }
}

async function onListClick(e) {
  const el = e.target.closest('[data-action]');
  const item = e.target.closest('.nc-item');
  if (!el || !item) return;
  const channel = channels.find((c) => c.id === Number(item.dataset.id));
  if (!channel) return;
  const action = el.dataset.action;
  try {
    if (action === 'toggle') {
      await api.updateNotificationChannel(channel.id, { enabled: el.checked });
      showToast(el.checked ? 'Channel turned on' : 'Channel turned off', 'success');
      await loadChannels();
    } else if (action === 'test') {
      el.disabled = true;
      const result = await api.testNotificationChannel(channel.id);
      showToast(result.ok ? `Test delivered (HTTP ${result.status})` : `Test failed: ${result.error || `HTTP ${result.status}`}`, result.ok ? 'success' : 'error', 6000);
      await loadChannels();
    } else if (action === 'log') {
      await openLog(channel);
    } else if (action === 'edit') {
      openEditor(channel);
    } else if (action === 'delete') {
      const ok = await confirmDialog({ title: `Delete ${channel.name}?`, message: 'It stops getting notifications, and its delivery log is deleted.', confirmText: 'Delete', danger: true });
      if (!ok) return;
      await api.deleteNotificationChannel(channel.id);
      showToast('Channel deleted', 'success');
      await loadChannels();
    }
  } catch (error) {
    showToast(error.message, 'error');
    el.disabled = false;
  }
}

/** The admin switch for private-network targets; Settings calls this for admins only. */
export async function loadPrivateTargetsToggle() {
  const toggle = document.getElementById('toggle-private-targets');
  if (!toggle) return;
  try {
    const settings = await api.getAdminSettings();
    toggle.checked = settings.allowPrivateNotificationTargets === true;
    toggle.disabled = !!settings.allowPrivateNotificationTargetsLockedByEnv;
    document.getElementById('private-targets-locked-note')?.classList.toggle('hidden', !settings.allowPrivateNotificationTargetsLockedByEnv);
  } catch {
    // Not an admin: the section is hidden anyway
  }
}

export function setupNotifications() {
  const list = document.getElementById('channels-list');
  if (!list) return;
  list.addEventListener('click', onListClick);
  document.getElementById('add-channel-btn')?.addEventListener('click', async () => {
    if (!catalog) catalog = await api.getNotificationEvents();
    openEditor();
  });
  const toggle = document.getElementById('toggle-private-targets');
  toggle?.addEventListener('change', async () => {
    const value = toggle.checked;
    try {
      await api.updateAdminSettings({ allowPrivateNotificationTargets: value });
      catalog = null; // the hint about blocked addresses changes
      showToast(value ? 'Private network targets allowed' : 'Private network targets blocked', 'success');
    } catch (error) {
      toggle.checked = !value;
      showToast(error.message, 'error');
    }
  });
  window.addEventListener('page:settings', () => {
    loadChannels();
  });
}
