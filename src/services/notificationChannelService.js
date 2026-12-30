/**
 * Per-user notification channels (ntfy, Discord, generic signed webhooks) and delivering events
 * to them. Events arrive through src/services/eventBus.js; payload shapes are built in
 * src/utils/notificationPayloads.js.
 *
 * Delivery: one attempt straight away, then retries after 5 s, 30 s and 2 min for network errors,
 * 408/425/429 and 5xx. Every delivery is one row in the log (the last 50 per channel are kept),
 * updated as attempts happen. Five deliveries in a row that end in failure turn the channel off,
 * with the reason shown in Settings; turning it back on clears the count. Retries are timers in
 * this process, so a restart drops any that are still waiting (the row stays 'retrying').
 *
 * Requests to private-network addresses are refused unless an admin allows them (Settings →
 * Access control, or NOTIFY_ALLOW_PRIVATE_TARGETS=true). The check happens on every address the
 * host name resolves to at connect time, and redirects are not followed.
 */
import http from 'http';
import https from 'https';
import dns from 'dns';
import net from 'net';
import crypto from 'crypto';
import db from '../db/connection.js';
import { getSettings } from './settingsService.js';
import { checkTargetUrl, isPrivateAddress } from '../utils/netGuard.js';
import {
  USER_AGENT, webhookEnvelope, signPayload, newWebhookSecret, discordBody, ntfyRequest,
  RETRY_DELAYS_MS, AUTO_DISABLE_AFTER, isRetryable, maskSecret,
} from '../utils/notificationPayloads.js';
import { channelWants, normalizeEventTypes } from '../../shared/notificationEvents.js';

export const CHANNEL_KINDS = ['ntfy', 'discord', 'webhook'];
const MAX_CHANNELS_PER_USER = 20;
const LOG_KEEP = 50;
const REQUEST_TIMEOUT_MS = 10_000;

const badRequest = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });

export function privateTargetsAllowed() {
  return getSettings().allowPrivateNotificationTargets === true;
}

// ── Sending ───────────────────────────────────────────────────────────────────

/** dns.lookup that refuses private addresses, so the check holds at connect time. */
function guardedLookup(hostname, options, callback) {
  const opts = typeof options === 'function' ? {} : (typeof options === 'number' ? { family: options } : options || {});
  const cb = typeof options === 'function' ? options : callback;
  dns.lookup(hostname, { ...opts, all: true }, (err, addresses) => {
    if (err) return cb(err);
    if (!privateTargetsAllowed()) {
      const blocked = addresses.find((a) => isPrivateAddress(a.address));
      if (blocked) {
        return cb(Object.assign(new Error(`${hostname} is a private address, which is blocked`), { code: 'EBLOCKED' }));
      }
    }
    if (opts.all) return cb(null, addresses);
    cb(null, addresses[0].address, addresses[0].family);
  });
}

/**
 * POST a body and report { status, body (first 2 KB), error }. Never throws, never follows
 * redirects (a 3xx is a failure: a redirect could point anywhere).
 */
export function sendRequest({ url, headers = {}, body = '' }) {
  return new Promise((settle) => {
    let target;
    let req = null;
    // `timeout` below only notices silence; this ends an answer that dribbles in forever
    const deadline = setTimeout(() => resolve({ status: null, error: 'Timed out after 15 s' }), 15_000);
    const resolve = (result) => {
      clearTimeout(deadline);
      settle(result);
      req?.destroy();
    };
    try {
      target = new URL(url);
    } catch {
      return resolve({ status: null, error: 'Invalid URL' });
    }
    const host = target.hostname.replace(/^\[|\]$/g, '');
    // Literal IPs skip the lookup function entirely, so check them here
    if (net.isIP(host) && !privateTargetsAllowed() && isPrivateAddress(host)) {
      return resolve({ status: null, error: `Private address ${host} is blocked` });
    }
    const lib = target.protocol === 'https:' ? https : http;
    const payload = Buffer.from(body);
    req = lib.request(target, {
      method: 'POST',
      headers: { 'User-Agent': USER_AGENT, 'Content-Length': payload.length, ...headers },
      lookup: guardedLookup,
      timeout: REQUEST_TIMEOUT_MS,
    }, (res) => {
      let text = '';
      const done = () => {
        const status = res.statusCode;
        const ok = status >= 200 && status < 300;
        // What a machine on the owner's network answers isn't for every user to read
        const detail = text && !privateTargetsAllowed() ? `: ${text.slice(0, 200)}` : '';
        resolve({ status, body: text.slice(0, 2048), retryAfter: res.headers['retry-after'], error: ok ? null : `HTTP ${status}${detail}` });
      };
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        text += chunk;
        if (text.length >= 2048) done();
      });
      res.on('end', done);
      res.on('error', done);
      res.on('close', done);
    });
    req.on('upgrade', (res) => resolve({ status: res.statusCode, error: `HTTP ${res.statusCode}` }));
    req.on('timeout', () => req.destroy(new Error('Timed out after 10 s')));
    req.on('error', (err) => resolve({ status: null, error: err.message }));
    req.end(payload);
  });
}

function parseJson(value, fallback) {
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

/** Base URL for links in messages, when the admin has set PUBLIC_URL. */
function publicLink(path) {
  const base = (process.env.PUBLIC_URL || '').replace(/\/+$/, '');
  return base && path ? `${base}${path}` : null;
}

/** The request a channel sends for one event. */
export function buildRequest(channel, event) {
  const config = parseJson(channel.config, {});
  const link = publicLink(event.path);
  if (channel.kind === 'ntfy') {
    return ntfyRequest(config, event.type, event.data, { link });
  }
  if (channel.kind === 'discord') {
    return { url: config.url, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(discordBody(event.type, event.data, { link, createdAt: event.createdAt })) };
  }
  const body = JSON.stringify(webhookEnvelope(event));
  const timestamp = Math.floor(Date.now() / 1000);
  return {
    url: config.url,
    headers: {
      'Content-Type': 'application/json',
      'X-DeckLotus-Event': event.type,
      'X-DeckLotus-Delivery': event.id,
      'X-DeckLotus-Timestamp': String(timestamp),
      'X-DeckLotus-Signature': signPayload(channel.secret, timestamp, body),
    },
    body,
  };
}

function logDelivery(channelId, event, isTest) {
  const result = db.run(
    `INSERT INTO notification_deliveries (channel_id, delivery_id, event_type, status, is_test) VALUES (?, ?, ?, 'pending', ?)`,
    [channelId, event.id, event.type, isTest ? 1 : 0]
  );
  // Keep the newest LOG_KEEP rows for this channel
  db.run(
    `DELETE FROM notification_deliveries WHERE channel_id = ? AND id NOT IN
       (SELECT id FROM notification_deliveries WHERE channel_id = ? ORDER BY id DESC LIMIT ?)`,
    [channelId, channelId, LOG_KEEP]
  );
  return result.lastInsertRowid;
}

function updateDelivery(rowId, { status, statusCode, attempts, error }) {
  db.run(
    `UPDATE notification_deliveries SET status = ?, status_code = ?, attempts = ?, error = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
    [status, statusCode ?? null, attempts, error ? String(error).slice(0, 500) : null, rowId]
  );
}

/** Record how a delivery ended on the channel, turning it off after too many failures. */
function settleChannel(channelId, ok, error) {
  if (ok) {
    db.run(`UPDATE notification_channels SET consecutive_failures = 0, last_delivery_at = CURRENT_TIMESTAMP, last_status = 'ok' WHERE id = ?`, [channelId]);
    return;
  }
  db.run(
    `UPDATE notification_channels SET consecutive_failures = consecutive_failures + 1, last_delivery_at = CURRENT_TIMESTAMP, last_status = 'failed' WHERE id = ?`,
    [channelId]
  );
  const row = db.get('SELECT consecutive_failures, enabled FROM notification_channels WHERE id = ?', [channelId]);
  if (row && row.enabled && row.consecutive_failures >= AUTO_DISABLE_AFTER) {
    db.run(
      `UPDATE notification_channels SET enabled = 0, disabled_at = CURRENT_TIMESTAMP, disabled_reason = ? WHERE id = ?`,
      [`Turned off after ${row.consecutive_failures} failed deliveries in a row. Last error: ${String(error || 'unknown').slice(0, 200)}`, channelId]
    );
    console.warn(`Notification channel ${channelId} turned off after ${row.consecutive_failures} failures`);
  }
}

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

/** Deliver one event to one channel, retrying in the background. Resolves when it's settled. */
async function deliver(channel, event, { retries = true, isTest = false } = {}) {
  const rowId = logDelivery(channel.id, event, isTest);
  const delays = retries ? RETRY_DELAYS_MS : [];
  let attempt = 0;
  let last;
  for (;;) {
    attempt++;
    // Re-read the channel: it may have been edited, turned off or deleted while we waited
    const current = attempt === 1 ? channel : db.get('SELECT * FROM notification_channels WHERE id = ?', [channel.id]);
    if (!current || (!current.enabled && !isTest)) {
      if (current) updateDelivery(rowId, { status: 'failed', statusCode: null, attempts: attempt - 1, error: 'Channel was turned off' });
      return { ok: false, status: null, error: 'Channel was turned off' };
    }
    last = await sendRequest(buildRequest(current, event));
    const ok = last.status >= 200 && last.status < 300;
    if (ok) {
      updateDelivery(rowId, { status: 'ok', statusCode: last.status, attempts: attempt, error: null });
      settleChannel(channel.id, true);
      return { ok: true, status: last.status };
    }
    if (attempt > delays.length || !isRetryable(last.status)) break;
    updateDelivery(rowId, { status: 'retrying', statusCode: last.status, attempts: attempt, error: last.error });
    // Honour Retry-After (seconds) from Discord/ntfy when it asks for longer than our schedule
    const asked = Number(last.retryAfter) * 1000;
    await delay(Math.max(delays[attempt - 1], Number.isFinite(asked) ? Math.min(asked, 300_000) : 0));
  }
  updateDelivery(rowId, { status: 'failed', statusCode: last.status, attempts: attempt, error: last.error });
  settleChannel(channel.id, false, last.error);
  return { ok: false, status: last.status, error: last.error };
}

/**
 * Send an event to every enabled channel of the user that subscribes to its type. Returns how
 * many channels it went to; delivery carries on in the background.
 */
export function dispatchEvent(event) {
  const channels = db.all('SELECT * FROM notification_channels WHERE user_id = ? AND enabled = 1', [event.userId]);
  const targets = channels.filter((c) => channelWants(parseJson(c.event_types, []), event.type));
  for (const channel of targets) {
    deliver(channel, event).catch((err) => console.error(`Notification delivery failed: ${err.message}`));
  }
  return targets.length;
}

export function newEvent(userId, type, data, path = null) {
  return { id: crypto.randomUUID(), type, userId, data: data ?? {}, createdAt: new Date().toISOString(), path };
}

// ── Channel CRUD ─────────────────────────────────────────────────────────────

function publicView(row) {
  const config = parseJson(row.config, {});
  const shown = { ...config };
  if (row.kind === 'discord' && shown.url) {
    // A Discord webhook URL is itself the credential: show enough to recognise it
    shown.url = shown.url.replace(/\/([^/]+)$/, (_, token) => `/${maskSecret(token)}`);
  }
  if (shown.token) shown.token = maskSecret(shown.token);
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    config: shown,
    has_secret: !!row.secret,
    event_types: parseJson(row.event_types, []),
    enabled: !!row.enabled,
    consecutive_failures: row.consecutive_failures,
    disabled_reason: row.disabled_reason,
    disabled_at: row.disabled_at,
    last_delivery_at: row.last_delivery_at,
    last_status: row.last_status,
    created_at: row.created_at,
  };
}

function ownChannel(userId, id) {
  const row = db.get('SELECT * FROM notification_channels WHERE id = ? AND user_id = ?', [Number(id), userId]);
  if (!row) throw badRequest('Channel not found', 404);
  return row;
}

/** Validate a channel's settings. `existing` is the stored config, for fields left blank on edit. */
function buildConfig(kind, input = {}, existing = {}) {
  const allowPrivate = privateTargetsAllowed();
  const checkUrl = (raw) => {
    const result = checkTargetUrl(raw, { allowPrivate });
    if (!result.ok) throw badRequest(result.error);
    return result.url;
  };
  if (kind === 'ntfy') {
    const server = checkUrl(input.server || existing.server || 'https://ntfy.sh').replace(/\/+$/, '');
    const topic = String(input.topic ?? existing.topic ?? '').trim();
    if (!/^[-_A-Za-z0-9]{1,64}$/.test(topic)) throw badRequest('Topic must be 1-64 letters, numbers, - or _');
    const config = { server, topic };
    // A saved token only goes to the server it was saved for
    const kept = !existing.server || existing.server === server ? existing.token : undefined;
    const token = input.token === undefined || input.token === '' ? kept : String(input.token).trim();
    if (token && input.clearToken !== true) config.token = token;
    return config;
  }
  if (kind === 'discord') {
    const raw = input.url || existing.url;
    const url = checkUrl(raw);
    if (!allowPrivate && !/^https:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/\d+\/[\w-]+/.test(url)) {
      throw badRequest('Use the webhook URL Discord gives you (https://discord.com/api/webhooks/…)');
    }
    return { url };
  }
  if (kind === 'webhook') {
    return { url: checkUrl(input.url || existing.url) };
  }
  throw badRequest(`kind must be one of ${CHANNEL_KINDS.join(', ')}`);
}

export function listChannels(userId) {
  return db.all('SELECT * FROM notification_channels WHERE user_id = ? ORDER BY created_at, id', [userId]).map(publicView);
}

/** Create a channel. A webhook's signing secret is returned this once and never again. */
export function createChannel(userId, input = {}) {
  const kind = String(input.kind || '');
  if (!CHANNEL_KINDS.includes(kind)) throw badRequest(`kind must be one of ${CHANNEL_KINDS.join(', ')}`);
  const count = db.get('SELECT COUNT(*) AS n FROM notification_channels WHERE user_id = ?', [userId]).n;
  if (count >= MAX_CHANNELS_PER_USER) throw badRequest(`At most ${MAX_CHANNELS_PER_USER} channels`);
  const config = buildConfig(kind, input.config || {});
  const name = String(input.name || '').trim().slice(0, 80) || { ntfy: 'ntfy', discord: 'Discord', webhook: 'Webhook' }[kind];
  const eventTypes = normalizeEventTypes(input.event_types ?? ['*']);
  const secret = kind === 'webhook' ? newWebhookSecret() : null;
  const result = db.run(
    `INSERT INTO notification_channels (user_id, name, kind, config, secret, event_types) VALUES (?, ?, ?, ?, ?, ?)`,
    [userId, name, kind, JSON.stringify(config), secret, JSON.stringify(eventTypes)]
  );
  const row = db.get('SELECT * FROM notification_channels WHERE id = ?', [result.lastInsertRowid]);
  return { channel: publicView(row), secret };
}

export function updateChannel(userId, id, input = {}) {
  const row = ownChannel(userId, id);
  const fields = [];
  const values = [];
  if (input.name !== undefined) {
    fields.push('name = ?');
    values.push(String(input.name).trim().slice(0, 80) || row.name);
  }
  if (input.config !== undefined) {
    fields.push('config = ?');
    values.push(JSON.stringify(buildConfig(row.kind, input.config, parseJson(row.config, {}))));
  }
  if (input.event_types !== undefined) {
    fields.push('event_types = ?');
    values.push(JSON.stringify(normalizeEventTypes(input.event_types)));
  }
  if (input.enabled !== undefined) {
    fields.push('enabled = ?');
    values.push(input.enabled ? 1 : 0);
    if (input.enabled) fields.push('consecutive_failures = 0', 'disabled_reason = NULL', 'disabled_at = NULL');
  }
  if (fields.length) {
    db.run(`UPDATE notification_channels SET ${fields.join(', ')}, updated_at = CURRENT_TIMESTAMP WHERE id = ?`, [...values, row.id]);
  }
  return publicView(db.get('SELECT * FROM notification_channels WHERE id = ?', [row.id]));
}

export function rotateSecret(userId, id) {
  const row = ownChannel(userId, id);
  if (row.kind !== 'webhook') throw badRequest('Only webhooks have a signing secret');
  const secret = newWebhookSecret();
  db.run('UPDATE notification_channels SET secret = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [secret, row.id]);
  return { secret };
}

export function deleteChannel(userId, id) {
  const row = ownChannel(userId, id);
  db.run('DELETE FROM notification_channels WHERE id = ?', [row.id]);
}

export function getDeliveries(userId, id) {
  const row = ownChannel(userId, id);
  return db.all(
    `SELECT id, delivery_id, event_type, status, status_code, attempts, error, is_test, created_at, updated_at
     FROM notification_deliveries WHERE channel_id = ? ORDER BY id DESC LIMIT ?`,
    [row.id, LOG_KEEP]
  );
}

/** Send a test.ping now, one attempt, and report how it went. Works on a turned-off channel too. */
export async function sendTest(userId, id) {
  const row = ownChannel(userId, id);
  const event = newEvent(userId, 'test.ping', { message: `Deck Lotus can reach "${row.name}".` }, '/settings');
  const result = await deliver(row, event, { retries: false, isTest: true });
  return { ...result, channel: publicView(db.get('SELECT * FROM notification_channels WHERE id = ?', [row.id])) };
}

// ── Backup ───────────────────────────────────────────────────────────────────

/** Channels for a backup file. Secrets are included: the backup already holds password hashes. */
export function channelsForBackup(userIds) {
  if (!userIds.length) return [];
  const list = userIds.map(() => '?').join(',');
  return db.all(
    `SELECT user_id, name, kind, config, secret, event_types, enabled, created_at FROM notification_channels WHERE user_id IN (${list}) ORDER BY id`,
    userIds
  );
}

/**
 * Restore channels. Never deletes: a channel that already exists for the user (same kind and
 * target) is left as it is. `scopedUserId` puts every channel on that user (a user restoring
 * their own backup). Returns how many were added.
 */
export function restoreChannels(rows, { restoredUserIds = [], scopedUserId = null } = {}, errors = []) {
  if (!Array.isArray(rows) || !rows.length) return 0;
  const existing = db.prepare('SELECT 1 FROM notification_channels WHERE user_id = ? AND kind = ? AND config = ?');
  const insert = db.prepare(
    `INSERT INTO notification_channels (user_id, name, kind, config, secret, event_types, enabled, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, COALESCE(?, CURRENT_TIMESTAMP))`
  );
  const count = db.prepare('SELECT COUNT(*) AS n FROM notification_channels WHERE user_id = ?');
  let added = 0;
  for (const c of rows) {
    if (!scopedUserId && !restoredUserIds.includes(c.user_id)) continue;
    const userId = scopedUserId || c.user_id;
    try {
      if (!CHANNEL_KINDS.includes(c.kind)) throw new Error(`unknown kind ${c.kind}`);
      if (existing.get(userId, c.kind, c.config)) continue;
      if (count.get(userId).n >= MAX_CHANNELS_PER_USER) throw new Error(`at most ${MAX_CHANNELS_PER_USER} channels`);
      const config = JSON.stringify(buildConfig(c.kind, parseJson(c.config, {})));
      if (existing.get(userId, c.kind, config)) continue;
      const events = JSON.stringify(normalizeEventTypes(parseJson(c.event_types, ['*'])));
      const secret = c.kind === 'webhook' ? (typeof c.secret === 'string' && c.secret ? c.secret.slice(0, 200) : newWebhookSecret()) : null;
      insert.run(userId, String(c.name || c.kind).slice(0, 80), c.kind, config, secret, events, c.enabled ? 1 : 0, c.created_at ?? null);
      added++;
    } catch (e) {
      errors.push(`Notification channel ${c.name}: ${e.message}`);
    }
  }
  return added;
}
