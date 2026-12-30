import express from 'express';
import {
  changePassword,
  refreshSession,
  registerUser,
  loginUser,
  generateApiKey,
  getUserApiKeys,
  revokeApiKey,
  renameApiKey,
  getUserById,
  setUserTheme,
} from '../services/authService.js';
import { authenticate } from '../middleware/auth.js';
import { slidingLimit } from '../utils/slidingLimit.js';
import { isRegistrationEnabled } from '../services/settingsService.js';
import db from '../db/connection.js';
import { readFileSync } from 'fs';

const { version } = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));

const router = express.Router();

// Guessing passwords: the 10th wrong one for an account from an address starts a wait. Behind a reverse
// proxy every address looks the same, which is why the account name is part of the key.
const wrongPassword = slidingLimit({ max: 9, windowMs: 15 * 60 * 1000 });
const blocked = new Map();
const attemptKey = (req, name) => `${req.ip}|${String(name).trim().toLowerCase().slice(0, 100)}`;

async function limitAttempts(key, check) {
  if ((blocked.get(key) || 0) > Date.now()) {
    throw Object.assign(new Error('Too many wrong passwords. Try again in 15 minutes.'), { statusCode: 429 });
  }
  blocked.delete(key);
  try {
    return await check();
  } catch (error) {
    if ([400, 401].includes(error.statusCode) && !wrongPassword(key)) {
      if (blocked.size >= 5000) blocked.clear();
      blocked.set(key, Date.now() + 15 * 60 * 1000);
    }
    throw error;
  }
}

/**
 * GET /api/auth/config
 * Public auth-related config (used by the client to hide the Register option).
 */
router.get('/config', (req, res) => {
  res.json({ registrationEnabled: isRegistrationEnabled(), version });
});

/**
 * POST /api/auth/register
 * Register a new user
 */
router.post('/register', async (req, res, next) => {
  try {
    if (!isRegistrationEnabled()) {
      return res.status(403).json({ error: 'Registration is disabled on this server' });
    }

    const { username, email, password } = req.body;

    if (!username || !email || !password) {
      return res.status(400).json({ error: 'Username, email, and password are required' });
    }

    const result = await registerUser(username, email, password);
    res.status(201).json(result);
  } catch (error) {
    next(error);
  }
});

/**
 * POST /api/auth/login
 * Login user
 */
router.post('/login', async (req, res, next) => {
  try {
    const { username, password } = req.body;

    if (!username || !password) {
      return res.status(400).json({ error: 'Username and password are required' });
    }

    const result = await limitAttempts(attemptKey(req, username), () => loginUser(username, password));
    res.json(result);
  } catch (error) {
    next(error);
  }
});

/**
 * POST /api/auth/refresh
 * Refresh access token using refresh token
 */
router.post('/refresh', (req, res, next) => {
  try {
    const { refreshToken } = req.body;

    if (!refreshToken) {
      return res.status(400).json({ error: 'Refresh token is required' });
    }

    const tokens = refreshSession(refreshToken);
    if (!tokens) return res.status(401).json({ error: 'Invalid refresh token' });
    res.json(tokens);
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/auth/me
 * Get current user info
 */
router.get('/me', authenticate, (req, res, next) => {
  try {
    const user = getUserById(req.user.id);

    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    res.json({ user });
  } catch (error) {
    next(error);
  }
});

/**
 * PUT /api/auth/me/password  { currentPassword, newPassword }
 * Change your own password. Signs out every other session and returns new tokens for this one.
 */
router.put('/me/password', authenticate, async (req, res, next) => {
  try {
    const { currentPassword, newPassword } = req.body;
    if (!currentPassword || !newPassword) {
      return res.status(400).json({ error: 'Your current password and a new one are required' });
    }
    res.json(await limitAttempts(attemptKey(req, req.user.username), () => changePassword(req.user.id, currentPassword, newPassword)));
  } catch (error) {
    next(error);
  }
});

/**
 * PUT /api/auth/me/theme
 * Save the current user's colour theme
 */
router.put('/me/theme', authenticate, (req, res, next) => {
  try {
    const { theme } = req.body || {};
    if (!setUserTheme(req.user.id, theme)) {
      return res.status(400).json({ error: 'Unknown theme' });
    }
    res.json({ theme });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/auth/stats
 * Get current user statistics
 */
router.get('/stats', authenticate, (req, res, next) => {
  try {
    // Get deck count
    const deckCount = db.get(
      'SELECT COUNT(*) as count FROM decks WHERE user_id = ?',
      [req.user.id]
    );

    // Get total cards across all decks
    const cardCount = db.get(
      `SELECT SUM(dc.quantity) as count
       FROM deck_cards dc
       JOIN decks d ON dc.deck_id = d.id
       WHERE d.user_id = ?`,
      [req.user.id]
    );

    // Get API key count
    const apiKeyCount = db.get(
      'SELECT COUNT(*) as count FROM api_keys WHERE user_id = ?',
      [req.user.id]
    );

    // Get shared deck count
    const sharedDeckCount = db.get(
      `SELECT COUNT(DISTINCT ds.deck_id) as count
       FROM deck_shares ds
       JOIN decks d ON ds.deck_id = d.id
       WHERE d.user_id = ? AND ds.is_active = 1`,
      [req.user.id]
    );

    res.json({
      stats: {
        deckCount: deckCount.count || 0,
        cardCount: cardCount.count || 0,
        apiKeyCount: apiKeyCount.count || 0,
        sharedDeckCount: sharedDeckCount.count || 0
      }
    });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/auth/api-keys
 * Get user's API keys
 */
router.get('/api-keys', authenticate, (req, res, next) => {
  try {
    const keys = getUserApiKeys(req.user.id);
    res.json({ apiKeys: keys });
  } catch (error) {
    next(error);
  }
});

/**
 * POST /api/auth/api-keys
 * Generate new API key
 */
router.post('/api-keys', authenticate, (req, res, next) => {
  try {
    const { name, scope = 'full' } = req.body;

    if (!name) {
      return res.status(400).json({ error: 'API key name is required' });
    }

    const apiKey = generateApiKey(req.user.id, name, scope);

    res.status(201).json({
      apiKey,
      message: 'API key generated successfully. Save it now, it will not be shown again.',
    });
  } catch (error) {
    next(error);
  }
});

/**
 * PUT /api/auth/api-keys/:id  { name }
 * Rename an API key
 */
router.put('/api-keys/:id', authenticate, (req, res, next) => {
  try {
    if (!renameApiKey(req.user.id, parseInt(req.params.id), req.body?.name)) {
      return res.status(404).json({ error: 'API key not found' });
    }
    res.json({ message: 'API key renamed' });
  } catch (error) {
    next(error);
  }
});

/**
 * DELETE /api/auth/api-keys/:id
 * Revoke API key
 */
router.delete('/api-keys/:id', authenticate, (req, res, next) => {
  try {
    const keyId = parseInt(req.params.id);
    const success = revokeApiKey(req.user.id, keyId);

    if (!success) {
      return res.status(404).json({ error: 'API key not found' });
    }

    res.json({ message: 'API key revoked successfully' });
  } catch (error) {
    next(error);
  }
});

export default router;
