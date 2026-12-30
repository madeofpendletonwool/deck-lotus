/**
 * Standalone Swiss tournaments (cube nights have their own tables, see 028). `data` is the whole
 * tournament as JSON, in the shape shared/tournament.js describes. `rev` goes up with every save, so
 * two devices can't overwrite each other unawares; `writer` is the page that saved last and `ref`
 * the id the browser gave it, which make a save safe to send again when its answer got lost.
 */
export function up(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS tournaments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      ref TEXT NOT NULL,
      data TEXT NOT NULL,
      rev INTEGER NOT NULL DEFAULT 1,
      writer TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (user_id, ref)
    );
  `);
  console.log('✓ Added tournaments');
}

export function down(db) {
  db.exec(`DROP TABLE IF EXISTS tournaments`);
}
