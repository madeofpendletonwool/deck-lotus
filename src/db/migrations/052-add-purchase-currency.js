/**
 * The currency of what people paid and sold for, and exchange rates to compare it with today's value.
 *
 * Amounts already there keep a NULL currency: nobody recorded one, and the app showed dollars to
 * people who may have typed euros. users.legacy_currency says what those were once the user has been
 * asked (NULL: not asked yet, read as dollars). No amount changes, so a wrong answer can be corrected.
 */
const COLUMNS = [['owned_printings', 'purchase_currency'], ['card_sales', 'currency'], ['users', 'legacy_currency']];

export function up(db) {
  for (const [table, column] of COLUMNS) {
    const has = db.pragma(`table_info(${table})`).some((c) => c.name === column);
    if (!has) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} TEXT`);
  }
  // One row: the latest rates. Units of each currency for one euro.
  db.exec(`
    CREATE TABLE IF NOT EXISTS exchange_rates (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      day TEXT NOT NULL,
      rates TEXT NOT NULL,
      fetched_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);
  console.log('✓ Added currencies to purchases and sales');
}

export function down(db) {
  db.exec('DROP TABLE IF EXISTS exchange_rates');
  for (const [table, column] of COLUMNS) db.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`);
}
