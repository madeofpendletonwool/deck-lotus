/**
 * Smart shopping: per-user store costs for the multi-vendor cart split, and the new-card watch.
 *
 *  - vendor_settings: one row per user and store they've customised (shipping, free-shipping
 *    threshold, per-order extra, on/off). No row means the built-in estimate. free_at NULL means
 *    the store never ships free.
 *  - card_first_seen / seen_sets: when each card name and set code first showed up in this
 *    database. Card ids change on every MTGJSON sync, so names and set codes are the keys. These
 *    are card data, not user data, and are never backed up.
 *  - new_card_watch: a user's watch settings and when they last looked at the new-card page.
 *  - new_card_dismissals: new cards a user said no to. new_card_deck_mutes: decks the watch
 *    should leave alone.
 *
 * Cards already here are dated by their first paper release (capped at today), so the page has
 * something sensible to show straight away and the next sync only flags what it adds. On a fresh
 * install the card tables are empty; the watch seeds itself the same way on its first run.
 */
export function up(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS vendor_settings (
      user_id INTEGER NOT NULL,
      vendor TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      shipping REAL,
      free_at REAL,
      fee REAL,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (user_id, vendor),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS card_first_seen (
      name TEXT PRIMARY KEY,
      set_code TEXT,
      first_seen_at TEXT NOT NULL,
      baseline INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_card_first_seen_at ON card_first_seen(first_seen_at);

    CREATE TABLE IF NOT EXISTS seen_sets (
      code TEXT PRIMARY KEY,
      name TEXT,
      release_date TEXT,
      first_seen_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS new_card_watch (
      user_id INTEGER PRIMARY KEY,
      enabled INTEGER NOT NULL DEFAULT 1,
      notify INTEGER NOT NULL DEFAULT 0,
      last_viewed_at TEXT,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS new_card_dismissals (
      user_id INTEGER NOT NULL,
      card_name TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (user_id, card_name),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS new_card_deck_mutes (
      deck_id INTEGER PRIMARY KEY,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (deck_id) REFERENCES decks(id) ON DELETE CASCADE
    );
  `);

  // Baseline what's already here
  const today = new Date().toISOString().slice(0, 10);
  db.prepare(`
    INSERT OR IGNORE INTO seen_sets (code, name, release_date, first_seen_at)
    SELECT code, name, release_date, MIN(COALESCE(release_date, ?), ?) FROM sets
  `).run(today, today);
  db.prepare(`
    INSERT OR IGNORE INTO card_first_seen (name, set_code, first_seen_at, baseline)
    SELECT c.name,
           (SELECT p.set_code FROM printings p JOIN sets s ON s.code = p.set_code
             WHERE p.card_id = c.id ORDER BY s.is_online_only, s.release_date, p.set_code LIMIT 1),
           MIN(COALESCE((SELECT MIN(s.release_date) FROM printings p JOIN sets s ON s.code = p.set_code
                          WHERE p.card_id = c.id AND s.is_online_only = 0), ?), ?),
           1
    FROM cards c
  `).run(today, today);
  console.log('✓ Added vendor settings and the new-card watch');
}

export function down(db) {
  db.exec(`
    DROP TABLE IF EXISTS new_card_deck_mutes;
    DROP TABLE IF EXISTS new_card_dismissals;
    DROP TABLE IF EXISTS new_card_watch;
    DROP TABLE IF EXISTS seen_sets;
    DROP TABLE IF EXISTS card_first_seen;
    DROP TABLE IF EXISTS vendor_settings;
  `);
}
