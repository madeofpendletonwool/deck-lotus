/**
 * Deck health scores, cached per deck.
 *
 * deck_health keeps the last computed report for a deck (power level, mana base, deck health and
 * card evaluations; see shared/deckHealth.js) so the deck list can show scores without working
 * them out for every deck. A row is stale when the deck changed after it was computed (the deck's
 * updated_at is newer) or its list no longer matches `signature`, a hash of the mainboard, the
 * format and the settings. Stale rows are still shown, marked as stale, until the deck's Health
 * view is opened again.
 *
 * Everything in it is derived from the deck and can be rebuilt, so, like intel_cache, backups
 * leave it out; a restored deck is scored again the first time it's opened.
 */
export function up(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS deck_health (
      deck_id INTEGER PRIMARY KEY,
      signature TEXT NOT NULL,
      global_score INTEGER,
      power_score INTEGER,
      manabase_score INTEGER,
      health_score INTEGER,
      summary TEXT,                    -- JSON: the four scores and labels (shared/deckHealth.js summarizeAnalysis)
      report TEXT NOT NULL,            -- JSON: the full report
      computed_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (deck_id) REFERENCES decks(id) ON DELETE CASCADE
    );
  `);
  console.log('✓ Added deck health score cache');
}

export function down(db) {
  db.exec(`DROP TABLE IF EXISTS deck_health;`);
}
