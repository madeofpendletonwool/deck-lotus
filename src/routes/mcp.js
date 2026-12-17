/**
 * /api/mcp: Settings → MCP server, and the two calls the MCP sidecar (mcp/) makes on its own.
 *
 * The token routes only take a signed-in session: an API key or the MCP itself can't read or
 * replace the MCP token. The internal routes need the secret the two containers share.
 */
import express from 'express';
import { authenticate } from '../middleware/auth.js';
import {
  getMcpSettings, saveMcpToken, setMcpScope, clearMcpToken, generateMcpToken,
  isInternalSecret, recordHeartbeat,
} from '../services/mcpService.js';

const router = express.Router();

const handle = (fn) => (req, res, next) => {
  try {
    res.json(fn(req));
  } catch (error) {
    if (error.statusCode) return res.status(error.statusCode).json({ error: error.message });
    next(error);
  }
};

/** Signed-in session only: no API key, no MCP token. */
function sessionOnly(req, res, next) {
  if (req.user?.viaMcp || req.user?.apiKeyScope) {
    return res.status(403).json({ error: 'The MCP token can only be managed from the Deck Lotus app.' });
  }
  next();
}

function internalOnly(req, res, next) {
  if (!isInternalSecret(req.headers['x-mcp-secret'])) return res.status(401).json({ error: 'MCP internal secret required' });
  next();
}

/** GET /api/mcp/settings: the saved token (to show its owner), its scope and last use, and the sidecar's status. */
router.get('/settings', authenticate, sessionOnly, handle((req) => getMcpSettings(req.user.id)));

/**
 * PUT /api/mcp/settings { token?, scope? }: save a new token (replacing the old one at once), or just change the scope.
 * A new token without a scope keeps the current one (Full access for a first token); a scope change needs a scope,
 * so an empty body can never widen a read-only token.
 */
router.put('/settings', authenticate, sessionOnly, handle((req) => {
  const { token, scope } = req.body || {};
  if (token) saveMcpToken(req.user.id, token, scope);
  else setMcpScope(req.user.id, scope);
  return getMcpSettings(req.user.id);
}));

/** DELETE /api/mcp/settings: remove the token; assistants using it are cut off straight away. */
router.delete('/settings', authenticate, sessionOnly, handle((req) => {
  clearMcpToken(req.user.id);
  return getMcpSettings(req.user.id);
}));

/** POST /api/mcp/settings/generate: a fresh random token to fill in. Nothing is saved until PUT. */
router.post('/settings/generate', authenticate, sessionOnly, handle(() => ({ token: generateMcpToken() })));

/** POST /api/mcp/internal/heartbeat { version, publicUrl, tools }: the sidecar checking in. */
router.post('/internal/heartbeat', internalOnly, handle((req) => recordHeartbeat(req.body || {})));

/** GET /api/mcp/internal/whoami: who an MCP token belongs to, and its scope. */
router.get('/internal/whoami', internalOnly, authenticate, handle((req) => ({
  user: { id: req.user.id, username: req.user.username },
  scope: req.user.apiKeyScope,
})));

export default router;
