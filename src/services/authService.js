import bcrypt from 'bcrypt';
import { isValidTheme, resolveTheme } from '../../shared/themes.js';
import crypto from 'crypto';
import db from '../db/connection.js';
import { generateTokens, verifyToken } from '../utils/jwt.js';
import { isValidEmail, isValidUsername, isValidPassword, sanitizeInput } from '../utils/validators.js';
import { isDatabaseLocked } from './syncService.js';

const SALT_ROUNDS = 10;

const fail = (statusCode, message) => Object.assign(new Error(message), { statusCode });

// Compared against when the username doesn't exist, so a login takes as long either way
const NO_USER_HASH = bcrypt.hashSync(crypto.randomBytes(16).toString('hex'), SALT_ROUNDS);

const tokensFor = (user) => generateTokens({
  userId: user.id, username: user.username, isAdmin: !!user.is_admin, sessionVersion: user.session_version,
});

/**
 * The account behind a token, as it is now, or null if the token is no good. A signed token alone
 * isn't enough: the account may since have been deleted, lost admin, or changed its password.
 * Tokens from before types existed have none and are still accepted.
 */
function userForToken(token, type) {
  const decoded = verifyToken(token);
  if (!decoded || (decoded.type && decoded.type !== type)) return null;
  const user = db.get('SELECT id, username, is_admin, session_version FROM users WHERE id = ?', [decoded.userId]);
  return user && user.session_version === (decoded.sessionVersion || 0) ? user : null;
}

/** For requests: { id, username, is_admin } or null. */
export function userForAccessToken(token) {
  const user = userForToken(token, 'access');
  return user && { id: user.id, username: user.username, is_admin: !!user.is_admin };
}

/** Fresh tokens for a refresh token, or null. */
export function refreshSession(token) {
  const user = userForToken(token, 'refresh');
  return user && tokensFor(user);
}

/**
 * Change your own password. Every other session is signed out; the tokens returned keep this one
 * going. API keys keep working, since they're managed separately.
 */
export async function changePassword(userId, currentPassword, newPassword) {
  const user = db.get('SELECT id, password_hash FROM users WHERE id = ?', [userId]);
  if (!user) throw fail(404, 'User not found');
  if (!(await bcrypt.compare(String(currentPassword), user.password_hash))) throw fail(400, 'Your current password is wrong');
  await resetUserPassword(userId, newPassword);
  return tokensFor(db.get('SELECT id, username, is_admin, session_version FROM users WHERE id = ?', [userId]));
}

/**
 * Register a new user
 */
export async function registerUser(username, email, password) {
  username = sanitizeInput(username);
  email = sanitizeInput(email);

  // Validate inputs
  if (!isValidUsername(username)) {
    throw fail(400, 'Invalid username. Must be 3-20 characters, alphanumeric and underscores only.');
  }
  if (!isValidEmail(email)) {
    throw fail(400, 'Invalid email format.');
  }
  if (!isValidPassword(password)) {
    throw fail(400, 'Password must be at least 8 characters long.');
  }

  // Check if user already exists
  const existingUser = db.get(
    'SELECT id FROM users WHERE username = ? OR email = ?',
    [username, email]
  );

  if (existingUser) {
    throw fail(409, 'Username or email already exists.');
  }

  // Hash password
  const passwordHash = await bcrypt.hash(password, SALT_ROUNDS);

  // Insert user (is_admin defaults to 0)
  const result = db.run(
    'INSERT INTO users (username, email, password_hash, is_admin) VALUES (?, ?, ?, 0)',
    [username, email, passwordHash]
  );

  const userId = result.lastInsertRowid;

  // Generate tokens
  const tokens = tokensFor({ id: userId, username, is_admin: 0, session_version: 0 });

  return {
    user: { id: userId, username, email, is_admin: 0 },
    ...tokens,
  };
}

/**
 * Login user
 */
export async function loginUser(usernameOrEmail, password) {
  const user = db.get(
    'SELECT id, username, email, password_hash, is_admin, session_version FROM users WHERE username = ? OR email = ?',
    [usernameOrEmail, usernameOrEmail]
  );

  const matches = await bcrypt.compare(String(password), user?.password_hash || NO_USER_HASH);
  if (!user || !matches) throw fail(401, 'Invalid credentials.');

  // Generate tokens
  const tokens = tokensFor(user);

  return {
    user: { id: user.id, username: user.username, email: user.email, is_admin: user.is_admin },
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
    'SELECT id, username, email, is_admin, theme, created_at FROM users WHERE id = ?',
    [userId]
  );

  if (user) user.theme = resolveTheme(user.theme);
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

/**
 * Create admin user (used for initial setup)
 */
export async function createAdminUser(username, email, password) {
  username = sanitizeInput(username);
  email = sanitizeInput(email);

  // Validate inputs
  if (!isValidUsername(username)) {
    throw fail(400, 'Invalid username. Must be 3-20 characters, alphanumeric and underscores only.');
  }
  if (!isValidEmail(email)) {
    throw fail(400, 'Invalid email format.');
  }
  if (!isValidPassword(password)) {
    throw fail(400, 'Password must be at least 8 characters long.');
  }

  // Check if user already exists
  const existingUser = db.get(
    'SELECT id FROM users WHERE username = ? OR email = ?',
    [username, email]
  );

  if (existingUser) {
    throw fail(409, 'Username or email already exists.');
  }

  // Hash password
  const passwordHash = await bcrypt.hash(password, SALT_ROUNDS);

  // Insert admin user
  const result = db.run(
    'INSERT INTO users (username, email, password_hash, is_admin) VALUES (?, ?, ?, 1)',
    [username, email, passwordHash]
  );

  return result.lastInsertRowid;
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
  const allowedFields = ['username', 'email', 'is_admin'];
  const fields = [];
  const values = [];

  for (const [key, value] of Object.entries(updates)) {
    if (allowedFields.includes(key)) {
      fields.push(`${key} = ?`);
      values.push(value);
    }
  }

  if (fields.length === 0) {
    throw new Error('No valid fields to update');
  }

  values.push(userId);

  const result = db.run(
    `UPDATE users SET ${fields.join(', ')}, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
    values
  );

  return result.changes > 0;
}

/**
 * Delete user (admin only)
 */
export function deleteUser(userId) {
  const result = db.run('DELETE FROM users WHERE id = ?', [userId]);
  return result.changes > 0;
}

/**
 * Set a user's password and sign out their sessions
 */
export async function resetUserPassword(userId, newPassword) {
  if (!isValidPassword(newPassword)) {
    throw fail(400, 'Password must be at least 8 characters long.');
  }

  const passwordHash = await bcrypt.hash(newPassword, SALT_ROUNDS);

  const result = db.run(
    'UPDATE users SET password_hash = ?, session_version = session_version + 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
    [passwordHash, userId]
  );

  return result.changes > 0;
}
