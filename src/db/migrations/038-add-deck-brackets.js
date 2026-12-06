/**
 * Commander brackets: a bracket per deck, picked by hand or estimated from the list.
 *
 * deck_brackets: one row per deck that has been looked at.
 *   chosen      the bracket the user picked (1-5), or null to go with the suggestion. User data:
 *               backed up and restored (see bracketService.js bracketsForBackup/restoreBrackets).
 *   suggested   the last estimate, with the full explanation in `details` (JSON). A cache: it is
 *               worked out again whenever it's stale, so backups leave it out.
 *   deck_sig    fingerprint of the list it was worked out from (names, copies, commanders)
 *   data_sig    fingerprint of the data it used (Game Changers, card tags, combo data, rules)
 *   stale       set when either fingerprint no longer matches, or when the data is refreshed
 *
 * bracket_card_tags: Scryfall's lists behind the estimate (is:gamechanger, otag:mass-land-denial,
 * otag:extra-turn, cheap non-land otag:tutor), replaced wholesale by each sync. Reference data.
 *
 * cards.is_game_changer: MTGJSON's isGameChanger, filled by the card import.
 */
export function up(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS deck_brackets (
      deck_id INTEGER PRIMARY KEY,
      chosen INTEGER CHECK (chosen IS NULL OR chosen BETWEEN 1 AND 5),
      chosen_at DATETIME,
      suggested INTEGER,
      spellbook_tag TEXT,
      source TEXT,
      details TEXT,
      deck_sig TEXT,
      data_sig TEXT,
      stale INTEGER NOT NULL DEFAULT 1,
      computed_at DATETIME,
      FOREIGN KEY (deck_id) REFERENCES decks(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS bracket_card_tags (
      tag TEXT NOT NULL,
      card_key TEXT NOT NULL,
      name TEXT NOT NULL,
      PRIMARY KEY (tag, card_key)
    );
  `);
  const columns = new Set(db.prepare(`PRAGMA table_info(cards)`).all().map((c) => c.name));
  if (!columns.has('is_game_changer')) db.exec(`ALTER TABLE cards ADD COLUMN is_game_changer INTEGER NOT NULL DEFAULT 0`);
  console.log('✓ Added deck brackets');
}

export function down(db) {
  db.exec(`
    DROP TABLE IF EXISTS deck_brackets;
    DROP TABLE IF EXISTS bracket_card_tags;
  `);
  const columns = new Set(db.prepare(`PRAGMA table_info(cards)`).all().map((c) => c.name));
  if (columns.has('is_game_changer')) db.exec(`ALTER TABLE cards DROP COLUMN is_game_changer`);
}
