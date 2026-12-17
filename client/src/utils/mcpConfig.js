/**
 * Settings → MCP server: the URL assistants connect to and copy-paste config for common clients.
 */

export const TOKEN_PLACEHOLDER = '<your MCP token>';

/** The sidecar's public URL, or this host on port 3001 when it didn't say. */
export function mcpUrl(sidecar, location = globalThis.location) {
  if (sidecar?.publicUrl) return sidecar.publicUrl;
  const protocol = location?.protocol || 'http:';
  const host = location?.hostname || 'localhost';
  return `${protocol}//${host}:3001/mcp`;
}

/** The URL with the token in its path (/<token>/mcp), for clients that can't send headers. */
export function mcpTokenUrl(url, token) {
  const key = token ? encodeURIComponent(token) : TOKEN_PLACEHOLDER;
  return /\/mcp\/?$/.test(url) ? url.replace(/\/mcp\/?$/, `/${key}/mcp`) : `${url.replace(/\/$/, '')}/${key}/mcp`;
}

/** [{ id, label, hint, text }] for each client. */
export function mcpSnippets(url, token) {
  const key = token || TOKEN_PLACEHOLDER;
  const json = (servers) => JSON.stringify({ mcpServers: servers }, null, 2);
  return [
    {
      id: 'claude-code',
      label: 'Claude Code',
      hint: 'Run in a terminal.',
      text: `claude mcp add --transport http deck-lotus ${url} --header "Authorization: Bearer ${key}"`,
    },
    {
      id: 'http-json',
      label: 'JSON config (Cursor, VS Code, Windsurf and most clients)',
      hint: 'Add to the client\'s MCP servers file.',
      text: json({ 'deck-lotus': { type: 'http', url, headers: { Authorization: `Bearer ${key}` } } }),
    },
    {
      id: 'stdio-bridge',
      label: 'Clients that only run local servers (Claude Desktop)',
      hint: 'Bridges to the HTTP server with mcp-remote (needs Node.js).',
      text: json({ 'deck-lotus': { command: 'npx', args: ['-y', 'mcp-remote', url, '--header', `Authorization: Bearer ${key}`] } }),
    },
    {
      id: 'connector-url',
      label: 'claude.ai custom connector (and other clients without headers)',
      hint: 'Paste as the connector URL. The token is part of it, so keep it private. It needs a public HTTPS address.',
      text: mcpTokenUrl(url, token),
    },
  ];
}
