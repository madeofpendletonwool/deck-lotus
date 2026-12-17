/**
 * Let a price watch track a sealed product, not just a card.
 *
 * A watch with sealed_uuid set is judged from the Card Kingdom snapshot in sealed_prices
 * (refreshed on each MTGJSON sync) instead of a live store fetch, so sealed alerts need no
 * TCGplayer/ManaPool credentials. card_name still holds the product name for display/alerts.
 */
export function up(db) {
  db.exec(`ALTER TABLE price_watches ADD COLUMN sealed_uuid TEXT;`);
  console.log('✓ Price watches can track sealed products');
}

export function down(db) {
  try {
    db.exec(`ALTER TABLE price_watches DROP COLUMN sealed_uuid;`);
  } catch {
    // Older SQLite: the column is harmless if left behind.
  }
}
