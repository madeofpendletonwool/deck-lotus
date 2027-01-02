/**
 * Where each user's prices come from (shared/priceSources.js). NULL means the default, the US
 * market in dollars, so existing users see no change.
 */
export function up(db) {
  const cols = db.pragma(`table_info(users)`).map((c) => c.name);
  if (!cols.includes('price_source')) db.exec(`ALTER TABLE users ADD COLUMN price_source TEXT`);
  console.log('✓ Added price source to users');
}

export function down(db) {
  db.exec(`ALTER TABLE users DROP COLUMN price_source`);
}
