/**
 * Foils in decks. deck_cards.foil_quantity is how many of a row's copies are foil (or etched).
 * It never passes the row's quantity; the triggers keep that.
 */
export function up(db) {
  db.exec(`
    ALTER TABLE deck_cards ADD COLUMN foil_quantity INTEGER NOT NULL DEFAULT 0;

    CREATE TRIGGER IF NOT EXISTS deck_cards_foil_cap_insert
    AFTER INSERT ON deck_cards
    WHEN NEW.foil_quantity < 0 OR NEW.foil_quantity > MAX(NEW.quantity, 0)
    BEGIN
      UPDATE deck_cards SET foil_quantity = MAX(0, MIN(NEW.foil_quantity, NEW.quantity)) WHERE id = NEW.id;
    END;

    CREATE TRIGGER IF NOT EXISTS deck_cards_foil_cap_update
    AFTER UPDATE OF quantity, foil_quantity ON deck_cards
    WHEN NEW.foil_quantity < 0 OR NEW.foil_quantity > MAX(NEW.quantity, 0)
    BEGIN
      UPDATE deck_cards SET foil_quantity = MAX(0, MIN(NEW.foil_quantity, NEW.quantity)) WHERE id = NEW.id;
    END;
  `);
  console.log('✓ Added foils in decks');
}

export function down(db) {
  db.exec(`
    DROP TRIGGER IF EXISTS deck_cards_foil_cap_insert;
    DROP TRIGGER IF EXISTS deck_cards_foil_cap_update;
    ALTER TABLE deck_cards DROP COLUMN foil_quantity;
  `);
  console.log('✓ Removed foils in decks');
}
