/**
 * Keep the MCP token encrypted beside its hash, so its owner can see it again in Settings → MCP
 * server (see src/utils/tokenCipher.js). The hash is still what requests are checked against.
 * Tokens saved before this have no copy and show as "saved"; saving a new one fills it in.
 */
export function up(db) {
  const columns = db.prepare(`PRAGMA table_info(mcp_tokens)`).all().map((c) => c.name);
  if (!columns.includes('token_enc')) db.exec(`ALTER TABLE mcp_tokens ADD COLUMN token_enc TEXT;`);
  console.log('✓ MCP tokens can be shown again');
}

export function down(db) {
  db.exec(`ALTER TABLE mcp_tokens DROP COLUMN token_enc;`);
}
