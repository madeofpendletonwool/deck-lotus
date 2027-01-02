/**
 * Cardmarket prices for sealed products, and the currency of what they cost.
 *
 * The product ids arrive with the next card data sync, and prices with it. Lots and openings from
 * before have a NULL currency: what was paid follows users.legacy_currency, and the values the app
 * worked out itself were dollars.
 */
export function up(db) {
  db.exec(`
    ALTER TABLE sealed_products ADD COLUMN cardmarket_id TEXT;
    ALTER TABLE owned_sealed ADD COLUMN currency TEXT;
    ALTER TABLE sealed_openings ADD COLUMN currency TEXT;
  `);
  console.log('✓ Added Cardmarket prices and currencies for sealed products');
}

export function down(db) {
  db.exec(`
    ALTER TABLE sealed_products DROP COLUMN cardmarket_id;
    ALTER TABLE owned_sealed DROP COLUMN currency;
    ALTER TABLE sealed_openings DROP COLUMN currency;
  `);
}
