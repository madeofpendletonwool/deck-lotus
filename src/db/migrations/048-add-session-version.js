/**
 * Lets a password change sign out every other session. Tokens carry the version they were issued
 * under, and one from an older version no longer works. Tokens from before this count as 0.
 */
export function up(db) {
  const cols = db.pragma(`table_info(users)`).map((c) => c.name);
  if (!cols.includes('session_version')) {
    db.exec(`ALTER TABLE users ADD COLUMN session_version INTEGER NOT NULL DEFAULT 0`);
  }
  console.log('✓ Added session versions');
}

export function down(db) {
  db.exec(`ALTER TABLE users DROP COLUMN session_version`);
}
