/**
 * Which cards Phase's rules engine handles (src/services/phaseCoverageService.js).
 *
 * phase_coverage has one row per card face, by lowercase name. `gaps` is NULL for a face that
 * works, or a JSON list of [kind, rules text] pairs for what doesn't (shared/phaseCoverage.js).
 * phase_coverage_state is a single row about the last download and check.
 *
 * Both are a copy of published data and are rebuilt from it, so backups leave them out.
 */
export function up(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS phase_coverage (
      name TEXT PRIMARY KEY,
      gaps TEXT
    ) WITHOUT ROWID;

    CREATE TABLE IF NOT EXISTS phase_coverage_state (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      etag TEXT,
      published_at DATETIME,          -- when Phase published this data
      card_data_hash TEXT,            -- first 16 hex digits of the card data's SHA-256
      installed_hash TEXT,            -- the same for the card data on PHASE_URL, when it answers
      total INTEGER,
      supported INTEGER,
      checked_at DATETIME,            -- last successful check for newer data
      error TEXT                      -- why the last check failed, or NULL
    );
  `);
  console.log('✓ Added Phase card support tables');
}

export function down(db) {
  db.exec(`DROP TABLE IF EXISTS phase_coverage; DROP TABLE IF EXISTS phase_coverage_state;`);
}
