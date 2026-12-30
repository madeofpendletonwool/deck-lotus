/**
 * Security fixes for 1.0:
 * - revoked_sessions: devices that signed out, so their tokens stop working.
 * - Card counts must be whole numbers from 1 to 9,999. SQLite keeps whatever it's given in an INTEGER
 *   column, so text or an enormous number could get in through any one of the many ways cards are
 *   added; triggers check them all. Rows that already break the rule are repaired first.
 */
const MAX = 9999;

export function up(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS revoked_sessions (sid TEXT PRIMARY KEY, expires_at INTEGER NOT NULL) WITHOUT ROWID`);

  // Finding a double-faced card by its front name was a scan of every card; a long list did thousands
  db.exec(`CREATE INDEX IF NOT EXISTS idx_cards_name_nocase ON cards(name COLLATE NOCASE)`);

  const count = (col, min) => `CASE WHEN typeof(${col}) IN ('integer', 'real') THEN CAST(MIN(MAX(${col}, ${min}), ${MAX}) AS INTEGER) ELSE ${min} END`;
  const bad = (col, min) => `(typeof(${col}) != 'integer' OR ${col} < ${min} OR ${col} > ${MAX})`;

  const fixed = db.prepare(`
    UPDATE deck_cards SET
      quantity = ${count('quantity', 1)},
      owned_quantity = ${count('owned_quantity', 0)},
      proxy_quantity = ${count('proxy_quantity', 0)},
      foil_quantity = ${count('foil_quantity', 0)},
      is_sideboard = CASE WHEN is_sideboard IN (0, 1) THEN is_sideboard ELSE 0 END,
      is_commander = CASE WHEN is_commander IN (0, 1) THEN is_commander ELSE 0 END,
      board_type = CASE WHEN board_type IS NULL OR board_type IN ('mainboard', 'sideboard', 'maybeboard') THEN board_type ELSE 'mainboard' END
    WHERE ${bad('quantity', 1)} OR ${bad('owned_quantity', 0)} OR ${bad('proxy_quantity', 0)} OR ${bad('foil_quantity', 0)}
      OR COALESCE(is_sideboard, 9) NOT IN (0, 1) OR COALESCE(is_commander, 9) NOT IN (0, 1)
      OR board_type NOT IN ('mainboard', 'sideboard', 'maybeboard')
  `).run().changes
    + db.prepare(`UPDATE owned_printings SET quantity = ${count('quantity', 1)} WHERE ${bad('quantity', 1)}`).run().changes
    + db.prepare(`UPDATE owned_cards SET quantity = ${count('quantity', 0)} WHERE ${bad('quantity', 0)}`).run().changes;

  const wild = (col) => `(typeof(${col}) != 'integer' OR ABS(${col}) > ${MAX})`;
  const guard = (table, columns, when) => {
    for (const [name, event] of [['insert', 'INSERT'], ['update', `UPDATE OF ${columns}`]]) {
      db.exec(`
        DROP TRIGGER IF EXISTS ${table}_counts_${name};
        CREATE TRIGGER ${table}_counts_${name} BEFORE ${event} ON ${table} WHEN ${when}
        BEGIN SELECT RAISE(ABORT, 'invalid card count or board'); END;
      `);
    }
  };
  // Older triggers trim owned, proxy and foil copies to the row's quantity, so those only need to be sane
  guard('deck_cards', 'quantity, owned_quantity, proxy_quantity, foil_quantity, is_sideboard, is_commander, board_type', [
    bad('NEW.quantity', 1), wild('NEW.owned_quantity'), wild('NEW.proxy_quantity'), wild('NEW.foil_quantity'),
    `COALESCE(NEW.is_sideboard, 0) NOT IN (0, 1)`, `COALESCE(NEW.is_commander, 0) NOT IN (0, 1)`,
    `COALESCE(NEW.board_type, 'mainboard') NOT IN ('mainboard', 'sideboard', 'maybeboard')`,
  ].join(' OR '));
  guard('owned_printings', 'quantity', bad('NEW.quantity', 0));
  guard('owned_cards', 'quantity', bad('NEW.quantity', 0));

  console.log(`✓ Added sign-out and card count checks${fixed ? ` (repaired ${fixed} rows)` : ''}`);
}

export function down(db) {
  for (const t of ['deck_cards', 'owned_printings', 'owned_cards']) {
    db.exec(`DROP TRIGGER IF EXISTS ${t}_counts_insert; DROP TRIGGER IF EXISTS ${t}_counts_update;`);
  }
  db.exec('DROP TABLE IF EXISTS revoked_sessions; DROP INDEX IF EXISTS idx_cards_name_nocase');
}
