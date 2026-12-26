/**
 * MCP rules the API (src/services/mcpService.js) and the MCP sidecar (mcp/) share.
 */

/**
 * POSTs that only look things up, so a read-only MCP token may make them. Each must be marked
 * 'read' in mcp/src/routeManifest.js; mcp/test/routeManifest.test.js checks both lists agree.
 */
export const MCP_READ_ONLY_POSTS = [
  '/api/cards/resolve',
  '/api/cards/commander-art',
  '/api/intel/build/analyze',
  '/api/import/deck/resolve',
  '/api/import/precons/resolve',
  '/api/exchange/trades/evaluate',
  '/api/exchange/trades/resolve',
  '/api/price-history/signals',
  '/api/cart-split/offers',
  '/api/sealed/owned/:id/preview',
  '/api/decks/:id/optimize-printings/analyze-set',
];

const READ_ONLY_POST_PATTERNS = MCP_READ_ONLY_POSTS.map((p) => new RegExp(`^${p.replace(/:\w+/g, '[^/]+')}/?$`));

/** True when a POST to this path only reads. */
export const isReadOnlyPost = (path) => READ_ONLY_POST_PATTERNS.some((re) => re.test(String(path || '').split('?')[0]));
