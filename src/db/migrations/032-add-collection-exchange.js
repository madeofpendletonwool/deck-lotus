/**
 * Loans, sales and trades of owned copies, plus two per-user settings for the sell list and
 * multi-user matching.
 *
 * Copies are identified by (printing, finish), like owned_printings, but stored by printing UUID
 * rather than printings.id: a card data sync deletes and re-inserts every printing, so an id would
 * point at the wrong card (or nothing) afterwards, while the UUID stays the same. Nothing here
 * changes owned_printings itself, and every quantity read from it is a SUM, so it works the same
 * when a (printing, finish) is split over several rows.
 */
export function up(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS card_loans (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      printing_uuid TEXT NOT NULL,
      finish TEXT NOT NULL DEFAULT 'nonfoil',
      quantity INTEGER NOT NULL CHECK (quantity > 0),
      borrower TEXT NOT NULL,
      deck_id INTEGER,                  -- set when a whole deck was lent ("Lend this deck")
      taken_from TEXT,                  -- JSON [[deck_id, copies], ...]: decks that gave up copies, refilled on return
      lent_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      due_at TEXT,                      -- YYYY-MM-DD, optional
      returned_at DATETIME,
      reminded_at DATETIME,             -- when the overdue alert went out (only once)
      notes TEXT,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (deck_id) REFERENCES decks(id) ON DELETE SET NULL
    );
    CREATE INDEX IF NOT EXISTS idx_card_loans_user ON card_loans(user_id, returned_at);
    CREATE INDEX IF NOT EXISTS idx_card_loans_printing ON card_loans(printing_uuid);

    CREATE TABLE IF NOT EXISTS card_sales (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      printing_uuid TEXT NOT NULL,
      card_name TEXT NOT NULL,          -- kept so the record reads well even if the printing disappears
      finish TEXT NOT NULL DEFAULT 'nonfoil',
      quantity INTEGER NOT NULL CHECK (quantity > 0),
      unit_price REAL,                  -- what each copy sold for; NULL when not recorded
      market_price REAL,                -- the market price per copy at the time, for comparison
      channel TEXT,                     -- tcgplayer | cardkingdom | local | trade | other
      sold_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      notes TEXT,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_card_sales_user ON card_sales(user_id, sold_at);

    CREATE TABLE IF NOT EXISTS trades (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      name TEXT,
      counterparty TEXT,
      status TEXT NOT NULL DEFAULT 'proposed', -- proposed | done | cancelled
      provider TEXT NOT NULL DEFAULT 'tcgplayer', -- whose prices the difference is measured in
      notes TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      completed_at DATETIME,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_trades_user ON trades(user_id, status);

    CREATE TABLE IF NOT EXISTS trade_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      trade_id INTEGER NOT NULL,
      side TEXT NOT NULL,               -- give | get
      printing_uuid TEXT NOT NULL,
      card_name TEXT NOT NULL,
      finish TEXT NOT NULL DEFAULT 'nonfoil',
      quantity INTEGER NOT NULL CHECK (quantity > 0),
      unit_price REAL,                  -- value per copy when the trade was completed
      FOREIGN KEY (trade_id) REFERENCES trades(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_trade_items_trade ON trade_items(trade_id);
  `);

  // Sell list keep-buffer (copies of each card to keep beyond what decks hold) and the opt-in
  // that shows your spare copies to other users of this instance. Same pattern as users.theme.
  const columns = new Set(db.prepare(`PRAGMA table_info(users)`).all().map((c) => c.name));
  if (!columns.has('sell_keep')) db.exec(`ALTER TABLE users ADD COLUMN sell_keep INTEGER NOT NULL DEFAULT 0;`);
  if (!columns.has('share_spares')) db.exec(`ALTER TABLE users ADD COLUMN share_spares INTEGER NOT NULL DEFAULT 0;`);
  console.log('✓ Added loans, sales, trades and exchange settings');
}

export function down(db) {
  db.exec(`
    DROP TABLE IF EXISTS trade_items;
    DROP TABLE IF EXISTS trades;
    DROP TABLE IF EXISTS card_sales;
    DROP TABLE IF EXISTS card_loans;
    ALTER TABLE users DROP COLUMN sell_keep;
    ALTER TABLE users DROP COLUMN share_spares;
  `);
}
