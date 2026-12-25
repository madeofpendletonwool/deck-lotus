/**
 * Private deck feed URLs for Phase (src/services/phaseFeedService.js), one per user.
 *
 * The token is stored as it is, not hashed: Settings has to show the URL again. It unlocks only
 * a read-only copy of the user's deck lists, which sit in this same file, so hashing it would hide
 * nothing from anyone who can read the database. Backups travel further, so they leave it out.
 */
export function up(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS phase_feeds (
      user_id INTEGER PRIMARY KEY,
      token TEXT NOT NULL UNIQUE,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      last_read_at DATETIME,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );
  `);
  console.log('✓ Added Phase deck feeds');
}

export function down(db) {
  db.exec(`DROP TABLE IF EXISTS phase_feeds;`);
}
