/**
 * Building the HTTP request each kind of notification channel sends. Pure, so the shapes are
 * unit tested; notificationChannelService does the sending.
 *
 *  - webhook: JSON POST of the event envelope, signed:
 *      X-DeckLotus-Event: <type>
 *      X-DeckLotus-Delivery: <uuid>
 *      X-DeckLotus-Timestamp: <unix seconds>
 *      X-DeckLotus-Signature: sha256=<hex HMAC-SHA256 of "<timestamp>.<raw body>" with the secret>
 *    Receivers recompute the HMAC over the raw body and compare in constant time, and should
 *    refuse timestamps more than a few minutes old to stop replays.
 *  - discord: an execute-webhook body with one embed (https://discord.com/developers/docs/resources/webhook#execute-webhook).
 *    Discord answers 204 No Content on success and 429 with retry_after when rate limited.
 *  - ntfy: plain-text POST to <server>/<topic> with Title / Tags / Priority / Click headers
 *    (https://docs.ntfy.sh/publish/), and Authorization: Bearer <token> for protected topics.
 */
import crypto from 'crypto';
import { describeEvent } from '../../shared/notificationEvents.js';

export const USER_AGENT = 'DeckLotus/1.0';

/** The JSON body a generic webhook receives. */
export function webhookEnvelope({ id, type, userId, data, createdAt }) {
  return { id, type, created_at: createdAt, user_id: userId, data: data ?? {} };
}

/** sha256=<hex> over "<timestamp>.<body>". */
export function signPayload(secret, timestamp, body) {
  const mac = crypto.createHmac('sha256', String(secret)).update(`${timestamp}.${body}`).digest('hex');
  return `sha256=${mac}`;
}

/** Constant-time check of a signature header, for receivers written in JS (and the tests). */
export function verifySignature(secret, timestamp, body, header) {
  const expected = Buffer.from(signPayload(secret, timestamp, body));
  const given = Buffer.from(String(header || ''));
  return expected.length === given.length && crypto.timingSafeEqual(expected, given);
}

export function newWebhookSecret() {
  return `whsec_${crypto.randomBytes(24).toString('hex')}`;
}

// Discord limits: title 256, description 4096, 25 fields, field value 1024
const clip = (s, n) => (String(s ?? '').length > n ? `${String(s).slice(0, n - 1)}…` : String(s ?? ''));

export function discordBody(type, data, { link = null, createdAt = new Date().toISOString() } = {}) {
  const d = describeEvent(type, data);
  const embed = {
    title: clip(d.title, 256),
    description: clip(d.message, 4096),
    color: d.color,
    timestamp: createdAt,
    footer: { text: `Deck Lotus · ${type}` },
  };
  if (link) embed.url = link;
  if (d.fields?.length) embed.fields = d.fields.slice(0, 25).map(([name, value]) => ({ name: clip(name, 256), value: clip(value, 1024), inline: true }));
  return { username: 'Deck Lotus', embeds: [embed], allowed_mentions: { parse: [] } };
}

/** HTTP header values must be Latin-1; ntfy reads RFC 2047 encoded words for anything else. */
function headerSafe(value) {
  const s = String(value ?? '');
  // eslint-disable-next-line no-control-regex
  return /^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, 'utf8').toString('base64')}?=`;
}

export function ntfyRequest(config, type, data, { link = null } = {}) {
  const d = describeEvent(type, data);
  const base = String(config.server || 'https://ntfy.sh').replace(/\/+$/, '');
  const headers = {
    'Content-Type': 'text/plain; charset=utf-8',
    Title: headerSafe(d.title),
    Priority: String(d.priority || 3),
  };
  if (d.tags?.length) headers.Tags = d.tags.join(',');
  if (link) headers.Click = link;
  if (config.token) headers.Authorization = `Bearer ${config.token}`;
  return { url: `${base}/${encodeURIComponent(config.topic)}`, headers, body: d.message };
}

/** Waits before each retry: 5 s, 30 s, 2 min, then give up. */
export const RETRY_DELAYS_MS = [5_000, 30_000, 120_000];

/** Consecutive failed deliveries before a channel turns itself off. */
export const AUTO_DISABLE_AFTER = 5;

/** Should a response with this status be retried? Network errors (status null) are. */
export function isRetryable(status) {
  if (status == null) return true;
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

/** Mask a secret-ish string for display: keep the first and last 4 characters. */
export function maskSecret(value) {
  const s = String(value || '');
  if (s.length <= 10) return s ? '••••' : '';
  return `${s.slice(0, 4)}••••${s.slice(-4)}`;
}
