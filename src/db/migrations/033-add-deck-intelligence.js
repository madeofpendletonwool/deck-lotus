/**
 * Deck intelligence: combo data from Commander Spellbook, a cache for EDHREC pages and other
 * computed results, and per-user feature switches.
 *
 * combo_variants holds Commander Spellbook's bulk variant export (one row per combo variant), and
 * combo_variant_cards the cards each one uses, keyed by a normalized card name so a deck or a
 * collection can be matched against it locally. Both are replaced wholesale by each sync (see
 * spellbookService.js), so nothing else may point at them.
 *
 * intel_cache keeps fetched JSON (EDHREC pages) and results that are slow to work out ("what can I
 * build"). Rows tied to a user go when the user does. Everything in it can be rebuilt, so backups
 * leave it out.
 *
 * user_features: one row per user and optional feature they have switched on or off. No row means
 * the feature's default.
 */
export function up(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS combo_variants (
      vid INTEGER PRIMARY KEY,
      id TEXT NOT NULL UNIQUE,         -- Spellbook variant id, e.g. "742-1295"
      card_count INTEGER NOT NULL,
      identity TEXT,                   -- "UB", "C" for colorless
      legal TEXT,                      -- comma list of Spellbook format keys it's legal in
      bracket TEXT,                    -- Spellbook bracket tag: E C O P S R B
      popularity INTEGER,
      price REAL,                      -- TCGplayer total for the combo's cards
      names TEXT NOT NULL,             -- JSON [card name, ...] in Spellbook's order
      results TEXT,                    -- what it produces, " · " separated, for searching
      details BLOB                     -- deflated JSON: steps, prerequisites, zones, templates
    );
    CREATE TABLE IF NOT EXISTS combo_variant_cards (
      variant INTEGER NOT NULL,        -- combo_variants.vid
      card_key TEXT NOT NULL,          -- normalized card name
      quantity INTEGER NOT NULL DEFAULT 1,
      must_be_commander INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_combo_variant_cards_key ON combo_variant_cards(card_key);
    CREATE INDEX IF NOT EXISTS idx_combo_variant_cards_variant ON combo_variant_cards(variant);

    CREATE TABLE IF NOT EXISTS intel_cache (
      key TEXT PRIMARY KEY,
      user_id INTEGER,
      json TEXT NOT NULL,
      fetched_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_intel_cache_user ON intel_cache(user_id);

    CREATE TABLE IF NOT EXISTS user_features (
      user_id INTEGER NOT NULL,
      feature TEXT NOT NULL,
      enabled INTEGER NOT NULL,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (user_id, feature),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );
  `);
  console.log('✓ Added combo data, intel cache and user feature switches');
}

export function down(db) {
  db.exec(`
    DROP TABLE IF EXISTS combo_variant_cards;
    DROP TABLE IF EXISTS combo_variants;
    DROP TABLE IF EXISTS intel_cache;
    DROP TABLE IF EXISTS user_features;
  `);
}
