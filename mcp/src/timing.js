/**
 * One log line per MCP request, to see where the time goes:
 *
 *   mcp tools/call edit_deck user=alice 812ms (auth 6ms, api 3 calls 790ms, mcp 16ms) | GET /api/decks/12 95ms, ...
 *
 * auth is the whoami check, api the calls the tool made to the Deck Lotus API (their time added
 * up, so calls made side by side can add up to more than the total) and mcp the rest: the SDK,
 * building the server and formatting the answer. Lines over MCP_SLOW_MS (default 2000) start
 * with "SLOW". MCP_TIMING_LOG=off turns the lines off. The token is never logged.
 */

const MAX_CALLS_LISTED = 8;

export const timingEnabled = (env = process.env) => !/^(off|false|0|no)$/i.test(String(env.MCP_TIMING_LOG ?? '').trim());

export const slowThreshold = (env = process.env) => {
  const ms = Number(env.MCP_SLOW_MS);
  return Number.isFinite(ms) && ms > 0 ? ms : 2000;
};

const ms = (n) => `${Math.round(n)}ms`;

/** What a JSON-RPC body asks for: "tools/call edit_deck", "tools/list", or several for a batch. */
export function describeRpc(body) {
  const one = (msg) => {
    if (!msg || typeof msg !== 'object') return '?';
    const method = String(msg.method || (msg.result !== undefined || msg.error !== undefined ? 'response' : '?'));
    return method === 'tools/call' && msg.params?.name ? `${method} ${msg.params.name}` : method;
  };
  return Array.isArray(body) ? `batch[${body.map(one).join(', ')}]` : one(body);
}

/**
 * The log line for one request.
 * @param t { rpc, user, totalMs, authMs, calls: [{ method, path, ms, status }], status, slowMs }
 */
export function formatTiming({ rpc, user, totalMs, authMs = 0, calls = [], status = 200, slowMs = 2000 }) {
  const apiMs = calls.reduce((sum, c) => sum + c.ms, 0);
  const mcpMs = Math.max(0, totalMs - authMs - apiMs);
  const parts = [`auth ${ms(authMs)}`];
  if (calls.length) parts.push(`api ${calls.length} call${calls.length === 1 ? '' : 's'} ${ms(apiMs)}`);
  parts.push(`mcp ${ms(mcpMs)}`);
  let line = `${totalMs >= slowMs ? 'SLOW ' : ''}mcp ${rpc}${user ? ` user=${user}` : ''} ${ms(totalMs)} (${parts.join(', ')})`;
  if (status !== 200) line += ` http=${status}`;
  if (calls.length) {
    const listed = calls.slice(0, MAX_CALLS_LISTED)
      .map((c) => `${c.method} ${c.path} ${ms(c.ms)}${c.status === 'ok' ? '' : ` [${c.status}]`}`);
    if (calls.length > MAX_CALLS_LISTED) listed.push(`+${calls.length - MAX_CALLS_LISTED} more`);
    line += ` | ${listed.join(', ')}`;
  }
  return line;
}
