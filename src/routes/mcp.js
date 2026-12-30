/**
 * /api/mcp: Settings → MCP server, and the two calls the MCP sidecar (mcp/) makes on its own.
 *
 * The token routes only take a signed-in session: an API key or the MCP itself can't read or
 * replace the MCP token. The internal routes need the secret the two containers share.
 */
import express from 'express';
import { authenticate, sessionOnly } from '../middleware/auth.js';
import {
  getMcpSettings, saveMcpToken, setMcpScope, setMcpPreview, clearMcpToken, generateMcpToken,
  isInternalSecret, recordHeartbeat,
} from '../services/mcpService.js';
import { getUserById } from '../services/authService.js';
import { priceSource } from '../../shared/priceSources.js';

const router = express.Router();

/** The user's price source, without its provider list. */
function accountPriceSource(userId) {
  const { id, label, currency } = priceSource(getUserById(userId)?.price_source);
  return { id, label, currency };
}

const handle = (fn) => (req, res, next) => {
  try {
    res.json(fn(req));
  } catch (error) {
    if (error.statusCode) return res.status(error.statusCode).json({ error: error.message });
    next(error);
  }
};

function internalOnly(req, res, next) {
  if (!isInternalSecret(req.headers['x-mcp-secret'])) return res.status(401).json({ error: 'MCP internal secret required' });
  next();
}

/** GET /api/mcp/settings: the saved token (to show its owner), its scope and last use, and the sidecar's status. */
router.get('/settings', authenticate, sessionOnly, handle((req) => getMcpSettings(req.user.id)));

/**
 * PUT /api/mcp/settings { token?, scope?, previewWrites? }: save a new token (replacing the old one at once),
 * change the scope, and/or turn the preview step for write tools on or off.
 * A new token without a scope keeps the current one (Full access for a first token); a scope change needs a scope,
 * so an empty body can never widen a read-only token. A new token keeps the current preview setting.
 */
router.put('/settings', authenticate, sessionOnly, handle((req) => {
  const { token, scope, previewWrites } = req.body || {};
  if (token) saveMcpToken(req.user.id, token, scope);
  else if (scope !== undefined || previewWrites === undefined) setMcpScope(req.user.id, scope);
  if (previewWrites !== undefined) setMcpPreview(req.user.id, previewWrites);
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

/** GET /api/mcp/internal/whoami: who an MCP token belongs to, its scope, whether writes are previewed first, and
 *  the account's price source, which the sidecar then asks for prices in. */
router.get('/internal/whoami', internalOnly, authenticate, handle((req) => ({
  user: { id: req.user.id, username: req.user.username },
  scope: req.user.apiKeyScope,
  previewWrites: req.user.mcpPreviewWrites !== false,
  priceSource: accountPriceSource(req.user.id),
})));

export default router;
