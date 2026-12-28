/**
 * Settings → MCP server → "Preview changes before saving". On (1, the default), the MCP write
 * tools default to dry_run: true, so an assistant shows what would change and asks before doing
 * it. Off (0), they make the change straight away; deleting or replacing data still needs
 * confirm: true, and deck edits still save a version first.
 */
export function up(db) {
  const columns = db.prepare(`PRAGMA table_info(mcp_tokens)`).all().map((c) => c.name);
  if (!columns.includes('preview_writes')) db.exec(`ALTER TABLE mcp_tokens ADD COLUMN preview_writes INTEGER NOT NULL DEFAULT 1;`);
  console.log('✓ MCP tokens can skip the preview step');
}

export function down(db) {
  db.exec(`ALTER TABLE mcp_tokens DROP COLUMN preview_writes;`);
}
