/**
 * Saved versions of a cube: a named snapshot of the main cube's card names and counts, so its
 * shape can be compared with what it was ("since the March update") and analysis can be limited
 * to a version later on. Names, not printings, so a snapshot survives card data re-imports.
 */
export function up(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS deck_versions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      deck_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      cards TEXT NOT NULL,           -- JSON [[card name, quantity], ...]
      card_count INTEGER NOT NULL DEFAULT 0,
      last_change_id INTEGER,        -- newest deck_changes row when saved: "changes since" is id > this
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (deck_id) REFERENCES decks(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_deck_versions_deck ON deck_versions(deck_id, created_at);
  `);
  console.log('✓ Added deck versions');
}

export function down(db) {
  db.exec(`DROP TABLE IF EXISTS deck_versions;`);
}
