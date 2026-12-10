/**
 * Mark a deck's stored bracket estimate stale as soon as its list changes: a card added, removed,
 * or changed in a way the estimate cares about (copies, printing, board, commander). The estimate
 * also compares a fingerprint of the list when it's read (bracketService.js), so this is what keeps
 * the stored `stale` flag honest for anything that reads the table directly.
 */
const COLUMNS = 'quantity, printing_id, board_type, is_sideboard, is_commander';

export function up(db) {
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS deck_brackets_stale_insert AFTER INSERT ON deck_cards
    BEGIN
      UPDATE deck_brackets SET stale = 1 WHERE deck_id = NEW.deck_id AND stale = 0;
    END;
    CREATE TRIGGER IF NOT EXISTS deck_brackets_stale_delete AFTER DELETE ON deck_cards
    BEGIN
      UPDATE deck_brackets SET stale = 1 WHERE deck_id = OLD.deck_id AND stale = 0;
    END;
    CREATE TRIGGER IF NOT EXISTS deck_brackets_stale_update AFTER UPDATE OF ${COLUMNS} ON deck_cards
    BEGIN
      UPDATE deck_brackets SET stale = 1 WHERE deck_id IN (OLD.deck_id, NEW.deck_id) AND stale = 0;
    END;
  `);
}

export function down(db) {
  db.exec(`
    DROP TRIGGER IF EXISTS deck_brackets_stale_insert;
    DROP TRIGGER IF EXISTS deck_brackets_stale_delete;
    DROP TRIGGER IF EXISTS deck_brackets_stale_update;
  `);
}
