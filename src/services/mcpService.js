/**
 * The MCP sidecar's side of the API.
 *
 * The sidecar (mcp/, its own container) speaks MCP to assistants and calls this API for every
 * tool. It proves where it is calling from with an internal secret the two containers share, and
 * says who it is acting for with the user's MCP token:
 *
 *   X-MCP-Secret: <internal secret>     X-MCP-Token: <the user's MCP token>
 *
 * Both are needed, so an MCP token on its own opens nothing on the public API, and nobody has to
 * create an API key for the sidecar. The secret comes from MCP_INTERNAL_SECRET, or is generated
 * once into the file MCP_SECRET_FILE names (mcp-internal.secret beside the database by default), which
 * the sidecar mounts read-only.
 *
 * MCP requests never carry admin rights, and a 'read' token can only make GET requests plus the
 * few POSTs below that only look things up.
 */
import crypto from 'crypto';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import db from '../db/connection.js';
import { isDatabaseLocked } from './syncService.js';
import { isReadOnlyPost } from '../../shared/mcp.js';
import { encryptToken, decryptToken } from '../utils/tokenCipher.js';

export const MCP_SCOPES = ['full', 'read'];
export const MCP_TOKEN_MIN_LENGTH = 24;

const hash = (value) => crypto.createHash('sha256').update(String(value)).digest('hex');
const httpError = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });

// ── Internal secret ──────────────────────────────────────────────────────────

let cachedSecret = null;

export function secretFilePath() {
  const here = dirname(fileURLToPath(import.meta.url));
  const dbPath = process.env.DATABASE_PATH || join(here, '../../data/deck-lotus.db');
  return process.env.MCP_SECRET_FILE || join(dirname(dbPath), 'mcp-internal.secret');
}

/** The secret shared with the sidecar: from the environment, else from (or written to) the data folder. */
export function getInternalSecret() {
  if (cachedSecret) return cachedSecret;
  const fromEnv = String(process.env.MCP_INTERNAL_SECRET || '').trim();
  if (fromEnv) return (cachedSecret = fromEnv);
  const file = secretFilePath();
  try {
    if (existsSync(file)) {
      const stored = readFileSync(file, 'utf8').trim();
      if (stored) return (cachedSecret = stored);
    }
    mkdirSync(dirname(file), { recursive: true });
    const fresh = crypto.randomBytes(32).toString('hex');
    // With a folder of its own, the only other reader is the sidecar, which runs as another user
    writeFileSync(file, `${fresh}\n`, { mode: process.env.MCP_SECRET_FILE ? 0o644 : 0o640 });
    return (cachedSecret = fresh);
  } catch (error) {
    console.error('MCP: could not read or write the internal secret:', error.message);
    return null;
  }
}

/** Constant-time check of a presented secret. */
export function isInternalSecret(presented) {
  const secret = getInternalSecret();
  if (!secret || !presented) return false;
  const a = Buffer.from(hash(presented));
  const b = Buffer.from(hash(secret));
  return crypto.timingSafeEqual(a, b);
}

// ── Tokens ───────────────────────────────────────────────────────────────────

/** A new random token. The prefix makes it easy to recognise in a config file. */
export function generateMcpToken() {
  return `dlmcp_${crypto.randomBytes(24).toString('base64url')}`;
}

/** The key the shown-again copy is encrypted with. */
const displaySecret = () => process.env.JWT_SECRET || getInternalSecret();

/** Save (or replace) the user's token: its hash to check requests, and an encrypted copy to show its owner. */
export function saveMcpToken(userId, token, scope) {
  const clean = String(token ?? '').trim();
  if (clean.length < MCP_TOKEN_MIN_LENGTH) throw httpError(`The MCP token must be at least ${MCP_TOKEN_MIN_LENGTH} characters. Use Auto-generate for a strong one.`);
  // The token travels in an Authorization header and in the /<token>/mcp URL, so keep it to characters safe in both
  if (!/^[A-Za-z0-9._~-]+$/.test(clean)) throw httpError('The MCP token can only contain letters, numbers and . _ ~ - (no spaces or other symbols).');
  scope ??= getMcpToken(userId)?.scope ?? 'full';
  if (!MCP_SCOPES.includes(scope)) throw httpError(`scope must be one of ${MCP_SCOPES.join(', ')}`);
  const tokenHash = hash(clean);
  const taken = db.get('SELECT user_id FROM mcp_tokens WHERE token_hash = ? AND user_id != ?', [tokenHash, userId]);
  if (taken) throw httpError('That token is already in use. Auto-generate a new one.', 409);
  db.run(
    `INSERT INTO mcp_tokens (user_id, token_hash, token_enc, scope, created_at, last_used) VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP, NULL)
     ON CONFLICT(user_id) DO UPDATE SET token_hash = excluded.token_hash, token_enc = excluded.token_enc, scope = excluded.scope,
       created_at = CURRENT_TIMESTAMP, last_used = NULL`,
    [userId, tokenHash, encryptToken(clean, displaySecret()), scope]
  );
  return getMcpToken(userId);
}

/** Change only the scope of the saved token. */
export function setMcpScope(userId, scope) {
  if (!MCP_SCOPES.includes(scope)) throw httpError(`scope must be one of ${MCP_SCOPES.join(', ')}`);
  if (!db.run('UPDATE mcp_tokens SET scope = ? WHERE user_id = ?', [scope, userId]).changes) {
    throw httpError('Save an MCP token first.', 404);
  }
  return getMcpToken(userId);
}

/** Turn the preview step for MCP write tools on (the default) or off. */
export function setMcpPreview(userId, previewWrites) {
  if (typeof previewWrites !== 'boolean') throw httpError('previewWrites must be true or false');
  if (!db.run('UPDATE mcp_tokens SET preview_writes = ? WHERE user_id = ?', [previewWrites ? 1 : 0, userId]).changes) {
    throw httpError('Save an MCP token first.', 404);
  }
  return getMcpToken(userId);
}

export function clearMcpToken(userId) {
  return db.run('DELETE FROM mcp_tokens WHERE user_id = ?', [userId]).changes > 0;
}

/** { scope, preview_writes, last_used, created_at, token } or null. token is null when it can't be shown (saved before it was kept, or JWT_SECRET changed). */
export function getMcpToken(userId) {
  const row = db.get('SELECT scope, preview_writes, last_used, created_at, token_enc FROM mcp_tokens WHERE user_id = ?', [userId]);
  if (!row) return null;
  const { token_enc: stored, ...rest } = row;
  return { ...rest, token: decryptToken(stored, displaySecret()) };
}

/** The user a token belongs to, or null. */
export function validateMcpToken(token) {
  if (!token) return null;
  const row = db.get(
    `SELECT t.user_id, t.scope, t.preview_writes, u.username, u.email
     FROM mcp_tokens t JOIN users u ON u.id = t.user_id
     WHERE t.token_hash = ?`,
    [hash(String(token).trim())]
  );
  if (row && !isDatabaseLocked()) {
    db.run('UPDATE mcp_tokens SET last_used = CURRENT_TIMESTAMP WHERE user_id = ?', [row.user_id]);
  }
  return row || null;
}

/**
 * The req.user for a request from the sidecar, or null when it isn't one.
 * @returns {{ user?: object, error?: { status, message } } | null}
 */
export function authenticateMcpRequest(req) {
  const secret = req.headers['x-mcp-secret'];
  if (!secret) return null;
  if (!isInternalSecret(secret)) return { error: { status: 401, message: 'Invalid MCP internal secret' } };
  const row = validateMcpToken(req.headers['x-mcp-token']);
  if (!row) return { error: { status: 401, message: 'Invalid or missing MCP token. Save one in Settings → MCP server.' } };
  const path = String(req.originalUrl || '').split('?')[0];
  if (row.scope === 'read' && !['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !(req.method === 'POST' && isReadOnlyPost(path))) {
    return { error: { status: 403, message: 'This MCP token is read-only. Switch it to Full access in Settings → MCP server.' } };
  }
  return {
    user: {
      id: row.user_id,
      username: row.username,
      email: row.email,
      is_admin: false, // admin routes are never reachable through MCP
      apiKeyScope: row.scope,
      mcpPreviewWrites: row.preview_writes !== 0,
      viaMcp: true,
    },
  };
}

// ── Sidecar status ───────────────────────────────────────────────────────────

let heartbeat = null;

/** The sidecar checks in every minute with its version and the URL assistants should use. */
export function recordHeartbeat({ version, publicUrl, tools } = {}) {
  heartbeat = {
    at: Date.now(),
    version: version ? String(version).slice(0, 40) : null,
    publicUrl: publicUrl ? String(publicUrl).slice(0, 500) : null,
    tools: Number.isFinite(Number(tools)) ? Number(tools) : null,
  };
  return { ok: true };
}

export function getSidecarStatus(now = Date.now()) {
  if (!heartbeat) return { online: false, lastSeen: null, version: null, publicUrl: process.env.MCP_PUBLIC_URL || null, tools: null };
  return {
    online: now - heartbeat.at < 3 * 60 * 1000,
    lastSeen: new Date(heartbeat.at).toISOString(),
    version: heartbeat.version,
    publicUrl: heartbeat.publicUrl || process.env.MCP_PUBLIC_URL || null,
    tools: heartbeat.tools,
  };
}

/** Everything Settings → MCP server shows, the token included: only ever sent to a signed-in session (routes/mcp.js). */
export function getMcpSettings(userId) {
  const token = getMcpToken(userId);
  return {
    configured: !!token,
    token: token?.token || null,
    scope: token?.scope || 'full',
    previewWrites: token ? token.preview_writes !== 0 : true,
    lastUsed: token?.last_used || null,
    createdAt: token?.created_at || null,
    sidecar: getSidecarStatus(),
  };
}
