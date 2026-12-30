/**
 * Value snapshots per price source, and a currency on price alerts.
 *
 * Snapshots so far were at US market prices, so they become that source's. Alerts and target prices
 * so far were in dollars; a NULL currency still means dollars, and they are judged as before.
 */
export function up(db) {
  db.exec(`
    CREATE TABLE collection_value_snapshots_new (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      day INTEGER NOT NULL,
      source TEXT NOT NULL DEFAULT 'market',
      value_cents INTEGER NOT NULL,
      nonfoil_cents INTEGER NOT NULL DEFAULT 0,
      foil_cents INTEGER NOT NULL DEFAULT 0,
      card_count INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (user_id, source, day)
    ) WITHOUT ROWID;
    INSERT INTO collection_value_snapshots_new (user_id, day, value_cents, nonfoil_cents, foil_cents, card_count)
      SELECT user_id, day, value_cents, nonfoil_cents, foil_cents, card_count FROM collection_value_snapshots;
    DROP TABLE collection_value_snapshots;
    ALTER TABLE collection_value_snapshots_new RENAME TO collection_value_snapshots;

    CREATE TABLE deck_value_snapshots_new (
      deck_id INTEGER NOT NULL REFERENCES decks(id) ON DELETE CASCADE,
      day INTEGER NOT NULL,
      source TEXT NOT NULL DEFAULT 'market',
      value_cents INTEGER NOT NULL,
      card_count INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (deck_id, source, day)
    ) WITHOUT ROWID;
    INSERT INTO deck_value_snapshots_new (deck_id, day, value_cents, card_count)
      SELECT deck_id, day, value_cents, card_count FROM deck_value_snapshots;
    DROP TABLE deck_value_snapshots;
    ALTER TABLE deck_value_snapshots_new RENAME TO deck_value_snapshots;

    ALTER TABLE price_watches ADD COLUMN currency TEXT;
    ALTER TABLE want_list ADD COLUMN target_currency TEXT;
  `);
  console.log('✓ Value history is now kept per price source');
}

export function down(db) {
  db.exec(`
    DELETE FROM collection_value_snapshots WHERE source != 'market';
    DELETE FROM deck_value_snapshots WHERE source != 'market';
    ALTER TABLE price_watches DROP COLUMN currency;
    ALTER TABLE want_list DROP COLUMN target_currency;
  `);
}
