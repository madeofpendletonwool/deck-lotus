/**
 * Saved deck versions remember printings.
 *
 * deck_versions.cards/sideboard hold card names, so restoring a version put back cards at their
 * default printing. `printings` keeps the rows as they were: JSON
 *   [{ board, uuid, name, quantity, owned, proxy, tags, color_category, notes }, ...]
 * for the mainboard and sideboard, by printing uuid (MTGJSON's, stable across card data re-imports,
 * unlike printing ids). Restoring puts those printings back, with their proxies, tags and notes,
 * and takes owned copies back from the collection where they're free.
 *
 * Versions saved before this have no printings (NULL) and restore by name as before. The column
 * is user data: backups carry it.
 */
export function up(db) {
  db.exec(`ALTER TABLE deck_versions ADD COLUMN printings TEXT;`);
  console.log('✓ Deck versions remember printings');
}

export function down(db) {
  try {
    db.exec(`ALTER TABLE deck_versions DROP COLUMN printings`);
  } catch {
    // Older SQLite: the column is harmless if left
  }
}
