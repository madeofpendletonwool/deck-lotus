/**
 * Sealed product: booster boxes, Commander precons, Secret Lairs, bundles and the rest.
 *
 * Catalog tables (filled by the MTGJSON sync, wiped and rebuilt on every sync):
 *   sealed_products  MTGJSON `sealedProduct`, keyed by MTGJSON's sealed product uuid
 *   sealed_decks     MTGJSON `decks` (precon decklists), cards stored as JSON by printing uuid
 *   sealed_boosters  MTGJSON `booster` sheets, one row per set + booster type, for expected value
 *   sealed_prices    sealed product prices, same shape as `prices` but keyed by sealed uuid
 *                    (MTGJSON's price files carry no sealed prices; these come from Card Kingdom)
 *
 * User tables (backed up, never touched by a sync). They point at products by uuid rather than
 * by row id, so a re-import can't orphan or cascade them away:
 *   owned_sealed     one row per lot: what you paid, when, condition and where it lives
 *   sealed_openings  what was opened, what it cost, its expected value then, and what came out
 */
export function up(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS sealed_products (
      uuid TEXT PRIMARY KEY,
      set_code TEXT,
      name TEXT NOT NULL,
      category TEXT,
      subtype TEXT,
      release_date TEXT,
      card_count INTEGER,
      product_size INTEGER,
      contents TEXT,                 -- JSON, MTGJSON's contents object
      tcgplayer_product_id TEXT,
      cardkingdom_id TEXT,
      purchase_urls TEXT             -- JSON
    );
    CREATE INDEX IF NOT EXISTS idx_sealed_products_set ON sealed_products(set_code);
    CREATE INDEX IF NOT EXISTS idx_sealed_products_name ON sealed_products(name COLLATE NOCASE);
    CREATE INDEX IF NOT EXISTS idx_sealed_products_ck ON sealed_products(cardkingdom_id);

    CREATE TABLE IF NOT EXISTS sealed_decks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      set_code TEXT NOT NULL,
      name TEXT NOT NULL,
      type TEXT,
      release_date TEXT,
      product_uuids TEXT,            -- JSON [sealed uuid]
      cards TEXT NOT NULL            -- JSON [[printing uuid, count, board, finish]]
    );
    CREATE INDEX IF NOT EXISTS idx_sealed_decks_set_name ON sealed_decks(set_code, name);

    CREATE TABLE IF NOT EXISTS sealed_boosters (
      set_code TEXT NOT NULL,
      booster_name TEXT NOT NULL,
      configs TEXT NOT NULL,         -- JSON [{ weight, sheets: { sheetName: picks } }]
      sheets TEXT NOT NULL,          -- JSON { sheetName: { foil, total, cards: [[uuid, weight]] } }
      PRIMARY KEY (set_code, booster_name)
    );

    CREATE TABLE IF NOT EXISTS sealed_prices (
      sealed_uuid TEXT NOT NULL,
      provider TEXT NOT NULL,
      price_type TEXT NOT NULL,      -- normal (retail) | buylist
      price REAL,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (sealed_uuid, provider, price_type)
    );

    CREATE TABLE IF NOT EXISTS owned_sealed (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      sealed_uuid TEXT NOT NULL,
      quantity INTEGER NOT NULL DEFAULT 1 CHECK (quantity >= 1),
      purchase_price REAL,           -- per item; NULL when unknown
      acquired_at TEXT,              -- YYYY-MM-DD
      condition_note TEXT,
      location_note TEXT,
      manual_value REAL,             -- per item; overrides the market price when set
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_owned_sealed_user ON owned_sealed(user_id, sealed_uuid);

    CREATE TABLE IF NOT EXISTS sealed_openings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      sealed_uuid TEXT NOT NULL,
      product_name TEXT NOT NULL,    -- kept in case the product leaves MTGJSON
      opened_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      cost REAL,                     -- what the opened item cost you, when known
      market_value REAL,             -- its sealed price when opened
      expected_value REAL,           -- contents value (an estimate when it has boosters)
      pulls TEXT,                    -- JSON [[printing uuid, finish, quantity]], NULL when skipped
      pulls_value REAL,              -- pulls at prices when opened
      deck_id INTEGER,
      notes TEXT,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (deck_id) REFERENCES decks(id) ON DELETE SET NULL
    );
    CREATE INDEX IF NOT EXISTS idx_sealed_openings_user ON sealed_openings(user_id, opened_at);
  `);

  // Per-user setting, stored like users.theme: count sealed in the collection value
  const cols = new Set(db.prepare('PRAGMA table_info(users)').all().map((c) => c.name));
  if (!cols.has('include_sealed_value')) {
    db.exec('ALTER TABLE users ADD COLUMN include_sealed_value INTEGER NOT NULL DEFAULT 0');
  }
  console.log('✓ Added sealed products');
}

export function down(db) {
  db.exec(`
    DROP TABLE IF EXISTS sealed_openings;
    DROP TABLE IF EXISTS owned_sealed;
    DROP TABLE IF EXISTS sealed_prices;
    DROP TABLE IF EXISTS sealed_boosters;
    DROP TABLE IF EXISTS sealed_decks;
    DROP TABLE IF EXISTS sealed_products;
  `);
  const cols = new Set(db.prepare('PRAGMA table_info(users)').all().map((c) => c.name));
  if (cols.has('include_sealed_value')) db.exec('ALTER TABLE users DROP COLUMN include_sealed_value');
}
