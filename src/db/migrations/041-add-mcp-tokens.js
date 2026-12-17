/**
 * MCP tokens: one per user, set in Settings → MCP server.
 *
 * The MCP sidecar (mcp/) is a separate container. An assistant connects to it with the user's MCP
 * token; the sidecar then calls this API with that token plus the internal secret the two
 * containers share (see src/services/mcpService.js), so nobody has to create an API key for it.
 * Requests are checked against the token's SHA-256 (042 adds an encrypted copy so its owner can
 * see it again). scope is 'full' or 'read', like API keys.
 *
 * Like API keys on a scoped restore, tokens are left out of backups: a restored user just saves a
 * new one.
 */
export function up(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS mcp_tokens (
      user_id INTEGER PRIMARY KEY,
      token_hash TEXT NOT NULL UNIQUE,
      scope TEXT NOT NULL DEFAULT 'full',
      last_used DATETIME,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );
  `);
  console.log('✓ Added MCP tokens');
}

export function down(db) {
  db.exec(`DROP TABLE IF EXISTS mcp_tokens;`);
}
