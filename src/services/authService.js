import bcrypt from 'bcrypt';
import { isValidTheme, resolveTheme } from '../../shared/themes.js';
import { DEFAULT_PRICE_SOURCE, isValidPriceSource, priceSource } from '../../shared/priceSources.js';
import crypto from 'crypto';
import db from '../db/connection.js';
import { generateTokens, verifyToken } from '../utils/jwt.js';
import { isValidEmail, isValidUsername, passwordProblem, sanitizeInput } from '../utils/validators.js';
import { isDatabaseLocked } from './syncService.js';
import { keepHistory } from './tournamentHistoryService.js';

const SALT_ROUNDS = 10;

const SESSION_KEEP_MS = 400 * 24 * 60 * 60 * 1000;

const fail = (statusCode, message) => Object.assign(new Error(message), { statusCode });

// Compared against when the username doesn't exist, so a login takes as long either way
const NO_USER_HASH = bcrypt.hashSync(crypto.randomBytes(16).toString('hex'), SALT_ROUNDS);

// sid names one signed-in device, and stays the same as its tokens are renewed, so signing out ends it
const tokensFor = (user, sid = crypto.randomUUID()) => generateTokens({
  userId: user.id, username: user.username, isAdmin: !!user.is_admin, sessionVersion: user.session_version, sid,
});

/**
 * The account behind a token, as it is now, or null if the token is no good. A signed token alone
 * isn't enough: the account may since have been deleted, lost admin, or changed its password.
 * Tokens from before types existed have none and are still accepted.
 */
function userForToken(token, type) {
  const decoded = verifyToken(token);
  if (!decoded || (decoded.type && decoded.type !== type)) return null;
  if (decoded.sid && db.get('SELECT 1 FROM revoked_sessions WHERE sid = ?', [decoded.sid])) return null;
  const user = db.get('SELECT id, username, is_admin, session_version FROM users WHERE id = ?', [decoded.userId]);
  return user && user.session_version === (decoded.sessionVersion || 0) ? { ...user, sid: decoded.sid } : null;
}

/** Sign out the device a refresh (or access) token belongs to. Its tokens stop working at once. */
export function endSession(token) {
  const decoded = verifyToken(token);
  if (!decoded?.sid) return;
  db.run(`DELETE FROM revoked_sessions WHERE expires_at < ?`, [Date.now()]);
  // Kept for longer than any token we hand out lives
  db.run(`INSERT OR IGNORE INTO revoked_sessions (sid, expires_at) VALUES (?, ?)`, [decoded.sid, Date.now() + SESSION_KEEP_MS]);
}

/** For requests: { id, username, is_admin } or null. */
export function userForAccessToken(token) {
  const user = userForToken(token, 'access');
  return user && { id: user.id, username: user.username, is_admin: !!user.is_admin };
}

/** Fresh tokens for a refresh token, or null. */
export function refreshSession(token) {
  const user = userForToken(token, 'refresh');
  return user && tokensFor(user, user.sid);
}

/**
 * Change your own password. Every other session is signed out; the tokens returned keep this one
 * going. API keys and the MCP token keep working unless revokeKeys is set.
 */
export async function changePassword(userId, currentPassword, newPassword, { revokeKeys = false } = {}) {
  const user = db.get('SELECT id, password_hash FROM users WHERE id = ?', [userId]);
  if (!user) throw fail(404, 'User not found');
  if (!(await bcrypt.compare(String(currentPassword), user.password_hash))) throw fail(400, 'Your current password is wrong');
  await resetUserPassword(userId, newPassword);
  if (revokeKeys) revokeAllKeys(userId);
  return tokensFor(db.get('SELECT id, username, is_admin, session_version FROM users WHERE id = ?', [userId]));
}

function assertPassword(password) {
  const problem = passwordProblem(password);
  if (problem) throw fail(400, problem);
}

/** Someone else already has this name or email. Case doesn't make them different: "Admin" is "admin". */
function assertFree(username, email, exceptId = 0) {
  const taken = db.get(
    'SELECT id FROM users WHERE (username = ? COLLATE NOCASE OR email = ? COLLATE NOCASE) AND id != ?',
    [username, email, exceptId]
  );
  if (taken) throw fail(409, 'Username or email already exists.');
}

function assertNames(username, email) {
  if (!isValidUsername(username)) {
    throw fail(400, 'Invalid username. Must be 3-20 characters, alphanumeric and underscores only.');
  }
  if (!isValidEmail(email)) throw fail(400, 'Invalid email format.');
}

async function createUser(username, email, password, isAdmin) {
  username = sanitizeInput(username);
  email = sanitizeInput(email);
  assertNames(username, email);
  assertPassword(password);
  assertFree(username, email);
  const passwordHash = await bcrypt.hash(password, SALT_ROUNDS);
  assertFree(username, email); // again: another sign-up can finish while the password is hashed
  const userId = db.run(
    'INSERT INTO users (username, email, password_hash, is_admin) VALUES (?, ?, ?, ?)',
    [username, email, passwordHash, isAdmin]
  ).lastInsertRowid;
  return { id: userId, username, email, is_admin: isAdmin };
}

/**
 * Register a new user
 */
export async function registerUser(username, email, password) {
  const user = await createUser(username, email, password, 0);
  return { user, ...tokensFor({ ...user, session_version: 0 }) };
}

/** The account a sign-in name means: { id, ... } or undefined. */
export function findLogin(usernameOrEmail) {
  if (typeof usernameOrEmail !== 'string') return undefined;
  return db.get(
    'SELECT id, username, email, password_hash, is_admin, session_version, price_source FROM users ' +
      // Capitals don't matter, unless two older accounts differ only by them
      'WHERE username = ? COLLATE NOCASE OR email = ? COLLATE NOCASE ORDER BY username = ? DESC, email = ? DESC, id LIMIT 1',
    Array(4).fill(usernameOrEmail)
  );
}

/**
 * Login user
 */
export async function loginUser(usernameOrEmail, password) {
  const user = findLogin(usernameOrEmail);
  const matches = await bcrypt.compare(String(password), user?.password_hash || NO_USER_HASH);
  if (!user || !matches) throw fail(401, 'Invalid credentials.');

  // Generate tokens
  const tokens = tokensFor(user);

  return {
    user: { id: user.id, username: user.username, email: user.email, is_admin: user.is_admin, price_source: priceSource(user.price_source).id },
    ...tokens,
  };
}

export const API_KEY_SCOPES = ['full', 'read'];

/**
 * Generate API key for user. scope 'read' keys can only make GET requests.
 */
export function generateApiKey(userId, keyName, scope = 'full') {
  if (!API_KEY_SCOPES.includes(scope)) {
    throw Object.assign(new Error(`scope must be one of ${API_KEY_SCOPES.join(', ')}`), { statusCode: 400 });
  }
  // Generate random API key
  const apiKey = crypto.randomBytes(32).toString('hex');
  const keyHash = crypto.createHash('sha256').update(apiKey).digest('hex');

  // Store hashed key in database
  db.run(
    'INSERT INTO api_keys (user_id, key_hash, name, scope) VALUES (?, ?, ?, ?)',
    [userId, keyHash, String(keyName).slice(0, 80), scope]
  );

  // Return the plain API key (only time it's visible)
  return apiKey;
}

/**
 * Validate API key and return user
 */
export function validateApiKey(apiKey) {
  const keyHash = crypto.createHash('sha256').update(apiKey).digest('hex');

  const result = db.get(
    `SELECT ak.id as key_id, ak.user_id, ak.scope, u.username, u.email, u.is_admin
     FROM api_keys ak
     JOIN users u ON ak.user_id = u.id
     WHERE ak.key_hash = ?`,
    [keyHash]
  );

  if (result && !isDatabaseLocked()) {
    // Update last_used timestamp
    db.run('UPDATE api_keys SET last_used = CURRENT_TIMESTAMP WHERE id = ?', [result.key_id]);
  }

  return result;
}

/**
 * Get user's API keys
 */
export function getUserApiKeys(userId) {
  return db.all(
    'SELECT id, name, scope, last_used, created_at FROM api_keys WHERE user_id = ? ORDER BY created_at DESC, id DESC',
    [userId]
  );
}

/**
 * Rename an API key
 */
export function renameApiKey(userId, keyId, name) {
  const clean = String(name || '').trim().slice(0, 80);
  if (!clean) throw Object.assign(new Error('API key name is required'), { statusCode: 400 });
  return db.run('UPDATE api_keys SET name = ? WHERE id = ? AND user_id = ?', [clean, keyId, userId]).changes > 0;
}

/**
 * Revoke API key
 */
export function revokeApiKey(userId, keyId) {
  const result = db.run(
    'DELETE FROM api_keys WHERE id = ? AND user_id = ?',
    [keyId, userId]
  );

  return result.changes > 0;
}

/**
 * Get user by ID
 */
export function getUserById(userId) {
  const user = db.get(
    'SELECT id, username, email, is_admin, theme, price_source, created_at FROM users WHERE id = ?',
    [userId]
  );

  if (user) {
    user.theme = resolveTheme(user.theme);
    user.price_source = priceSource(user.price_source).id;
  }
  return user;
}

/**
 * Save the user's colour theme. Returns false for an unknown theme id.
 */
export function setUserTheme(userId, theme) {
  if (!isValidTheme(theme)) return false;
  db.run('UPDATE users SET theme = ? WHERE id = ?', [theme, userId]);
  return true;
}

/** Save where the user's prices come from. Returns false for an unknown source. */
export function setUserPriceSource(userId, source) {
  if (!isValidPriceSource(source)) return false;
  db.run('UPDATE users SET price_source = ? WHERE id = ?', [source, userId]);
  return true;
}

/** Revoke every API key and the MCP token. */
export function revokeAllKeys(userId) {
  db.run('DELETE FROM api_keys WHERE user_id = ?', [userId]);
  db.run('DELETE FROM mcp_tokens WHERE user_id = ?', [userId]);
}

/**
 * Create admin user (used for initial setup)
 */
export async function createAdminUser(username, email, password) {
  return (await createUser(username, email, password, 1)).id;
}

/**
 * Get all users (admin only)
 */
export function getAllUsers() {
  return db.all(
    'SELECT id, username, email, is_admin, created_at, updated_at FROM users ORDER BY created_at DESC'
  );
}

/**
 * Update user (admin only)
 */
export function updateUser(userId, updates) {
  const user = db.get('SELECT id, username, email, is_admin FROM users WHERE id = ?', [userId]);
  if (!user) return false;
  const next = {
    username: updates.username === undefined ? user.username : sanitizeInput(updates.username),
    email: updates.email === undefined ? user.email : sanitizeInput(updates.email),
    is_admin: updates.is_admin === undefined ? user.is_admin : updates.is_admin,
  };
  if (![0, 1, true, false].includes(next.is_admin)) throw fail(400, 'is_admin must be true or false');
  // Only what changes is checked, so an account from before a rule existed can still be promoted
  if (next.username !== user.username && !isValidUsername(next.username)) throw fail(400, 'Invalid username. Must be 3-20 characters, alphanumeric and underscores only.');
  if (next.email !== user.email && !isValidEmail(next.email)) throw fail(400, 'Invalid email format.');
  if (next.username !== user.username || next.email !== user.email) assertFree(next.username, next.email, userId);
  return db.run(
    `UPDATE users SET username = ?, email = ?, is_admin = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
    [next.username, next.email, next.is_admin ? 1 : 0, userId]
  ).changes > 0;
}

/**
 * Delete user (admin only)
 */
export function deleteUser(userId) {
  return db.transaction(() => {
    // Their tournaments go with them. Others who played keep their own matches
    keepHistory(db.all('SELECT id FROM tournaments WHERE user_id = ?', [userId]).map((t) => t.id));
    return db.run('DELETE FROM users WHERE id = ?', [userId]).changes > 0;
  });
}

/**
 * Set a user's password and sign out their sessions
 */
export async function resetUserPassword(userId, newPassword) {
  assertPassword(newPassword);

  const passwordHash = await bcrypt.hash(newPassword, SALT_ROUNDS);

  const result = db.run(
    'UPDATE users SET password_hash = ?, session_version = session_version + 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
    [passwordHash, userId]
  );

  return result.changes > 0;
}
