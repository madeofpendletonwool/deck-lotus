/**
 * Deck Lotus MCP server: a sidecar container beside the API.
 *
 *   POST /mcp          Streamable HTTP (stateless). Authorization: Bearer <MCP token from Settings>
 *   POST /<token>/mcp  the same, token in the path, for clients that can't send headers
 *                      (claude.ai custom connectors)
 *   GET  /health   for the container health check
 *
 * Every request is checked against the API (GET /api/mcp/internal/whoami), so a token saved,
 * changed or removed in Settings → MCP server applies to the very next request. Tools are listed
 * for the token's scope: read-only tokens see read tools only. Whether write tools preview first
 * (dry_run by default) follows the token's "Preview changes before saving" setting.
 *
 * Each request logs one timing line (see timing.js); MCP_TIMING_LOG=off turns that off.
 */
import express from 'express';
import { readFileSync } from 'fs';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { apiFor, apiRequest, API_URL } from './api.js';
import { registerTools } from './tools.js';
import { EXPOSED } from './routeManifest.js';
import { describeRpc, formatTiming, slowThreshold, timingEnabled } from './timing.js';

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const PORT = Number(process.env.MCP_PORT || process.env.PORT) || 3001;
const PUBLIC_URL = process.env.MCP_PUBLIC_URL || '';
const TIMING = timingEnabled();
const SLOW_MS = slowThreshold();

const WRITE_TOOLS = 'Write tools (create_deck, edit_deck, move_cards, apply_mana_package, add_price_watch, call_api for writes)';

/** The server instructions, for the token's preview setting and the account's price source. */
function instructionsFor(preview, prices) {
  return `Deck Lotus is the user's self-hosted Magic: The Gathering deck builder and collection tracker.
Use list_decks / get_deck for decks, search_collection / find_card / location_contents for what they own and where it is,
check_decklist to compare any list with the collection, and search_cards / get_card for card data.
${preview
    ? `${WRITE_TOOLS} default to dry_run: true:
show the user the dry run, then call again with dry_run: false once they agree.`
    : `${WRITE_TOOLS} make the change straight away: the user turned off the preview step, so don't ask before routine changes.
Deleting or replacing data still needs confirm: true, so get the user's OK for those.`} Deck edits save a version first, so they can be undone.
list_api_endpoints and call_api reach every other endpoint.
Prices are in ${prices.currency} (${prices.label}), the user's price source in Deck Lotus, unless an amount names its own currency. Don't convert them.`;
}

/** The token from the path, Authorization: Bearer, or X-MCP-Token. */
function tokenOf(req) {
  if (req.params?.token) return req.params.token;
  const auth = req.headers.authorization || '';
  if (auth.startsWith('Bearer ')) return auth.slice(7).trim();
  return String(req.headers['x-mcp-token'] || '').trim() || null;
}

function rpcError(res, status, message, code = -32001) {
  if (status === 401) res.set('WWW-Authenticate', 'Bearer realm="deck-lotus-mcp"');
  res.status(status).json({ jsonrpc: '2.0', error: { code, message }, id: null });
}

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '4mb' }));

app.get('/health', (req, res) => res.json({ status: 'ok', version }));

const MCP_PATHS = ['/mcp', '/:token/mcp'];

app.post(MCP_PATHS, async (req, res) => {
  const started = performance.now();
  const timing = { authMs: 0, calls: [], user: null };
  if (TIMING) {
    res.on('close', () => console.log(formatTiming({
      rpc: describeRpc(req.body), user: timing.user, totalMs: performance.now() - started,
      authMs: timing.authMs, calls: timing.calls, status: res.statusCode, slowMs: SLOW_MS,
    })));
  }

  const token = tokenOf(req);
  if (!token) return rpcError(res, 401, 'Missing MCP token. Create one in Deck Lotus under Settings → MCP server and send it as "Authorization: Bearer <token>" (or put it in the URL: /<token>/mcp).');

  let who;
  try {
    who = await apiRequest(token, 'GET', '/api/mcp/internal/whoami');
  } catch (error) {
    const status = error.status === 401 || error.status === 403 ? 401 : 503;
    return rpcError(res, status, error.message);
  } finally {
    timing.authMs = performance.now() - started;
  }
  timing.user = who.user?.username || null;

  const preview = who.previewWrites !== false;
  const prices = who.priceSource || { currency: 'USD', label: 'US market' };
  const server = new McpServer({ name: 'deck-lotus', version }, { instructions: instructionsFor(preview, prices) });
  registerTools(server, { api: apiFor(token, TIMING ? timing.calls : null, prices.id), scope: who.scope, user: who.user, preview, currency: prices.currency });
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on('close', () => {
    transport.close();
    server.close();
  });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (error) {
    console.error('MCP request failed:', error);
    if (!res.headersSent) rpcError(res, 500, 'Internal error', -32603);
  }
});

// Stateless: no server-sent stream to open and no session to end
app.all(MCP_PATHS, (req, res) => rpcError(res, 405, 'Method not allowed: send JSON-RPC with POST.', -32000));

/** Tell the API we're here, and where assistants should connect, so Settings can show it. */
async function heartbeat() {
  try {
    await apiRequest(null, 'POST', '/api/mcp/internal/heartbeat', { body: { version, publicUrl: PUBLIC_URL || null, tools: EXPOSED.length } });
  } catch (error) {
    if (error.status !== 503) console.warn(`MCP heartbeat to ${API_URL} failed: ${error.message}`);
  }
}

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Deck Lotus MCP ${version} on port ${PORT} (POST /mcp), API at ${API_URL}`);
  if (PUBLIC_URL) console.log(`Assistants connect to ${PUBLIC_URL}`);
  heartbeat();
  setInterval(heartbeat, 60_000).unref();
});
