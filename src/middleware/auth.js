import { userForAccessToken, validateApiKey } from '../services/authService.js';
import { authenticateMcpRequest } from '../services/mcpService.js';

/**
 * Authentication middleware - supports JWT, API key and the MCP sidecar
 */
export function authenticate(req, res, next) {
  // The MCP sidecar: internal secret plus the user's MCP token (see services/mcpService.js)
  const mcp = authenticateMcpRequest(req);
  if (mcp) {
    if (mcp.error) return res.status(mcp.error.status).json({ error: mcp.error.message });
    req.user = mcp.user;
    return next();
  }

  // Check for JWT token in Authorization header
  const authHeader = req.headers.authorization;

  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.substring(7);
    const user = userForAccessToken(token);

    if (user) {
      req.user = user;
      return next();
    }
  }

  // Check for API key in X-API-Key header
  const apiKey = req.headers['x-api-key'];

  if (apiKey) {
    const user = validateApiKey(apiKey);

    if (user) {
      // A read-only key can look but not change anything
      if (user.scope === 'read' && !['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
        return res.status(403).json({ error: 'This API key is read-only' });
      }
      req.user = {
        id: user.user_id,
        username: user.username,
        email: user.email,
        // Admin GETs include whole-server backups, which is more than "look at my decks"
        is_admin: user.scope === 'read' ? false : !!user.is_admin,
        apiKeyScope: user.scope || 'full',
      };
      return next();
    }
  }

  // No valid authentication found
  return res.status(401).json({ error: 'Authentication required' });
}

/**
 * Signed-in sessions only: no API key, no MCP token. For managing credentials, so one that leaks
 * can't be used to make another. Goes after authenticate.
 */
export function sessionOnly(req, res, next) {
  if (req.user?.viaMcp || req.user?.apiKeyScope) {
    return res.status(403).json({ error: 'This can only be done from the Deck Lotus app, signed in.' });
  }
  next();
}

/**
 * Optional authentication - doesn't fail if no auth provided
 */
export function optionalAuthenticate(req, res, next) {
  const mcp = authenticateMcpRequest(req);
  if (mcp) {
    if (mcp.user) req.user = mcp.user;
    return next();
  }

  const authHeader = req.headers.authorization;

  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.substring(7);
    const user = userForAccessToken(token);

    if (user) {
      req.user = user;
    }
  } else {
    const apiKey = req.headers['x-api-key'];

    if (apiKey) {
      const user = validateApiKey(apiKey);

      if (user) {
        req.user = {
          id: user.user_id,
          username: user.username,
          email: user.email,
          is_admin: user.scope === 'read' ? false : !!user.is_admin,
          apiKeyScope: user.scope || 'full',
        };
      }
    }
  }

  next();
}
