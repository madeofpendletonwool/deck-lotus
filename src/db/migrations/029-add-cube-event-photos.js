/**
 * Photos of players' decks, taken at the table during a cube event and read afterwards.
 * The image files live next to the database (event-photos/); rows say which event and seat
 * each belongs to. A photo whose seat is removed stays with the event, unassigned.
 */
export function up(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS cube_event_photos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_id INTEGER NOT NULL,
      seat_id INTEGER,
      filename TEXT NOT NULL UNIQUE,
      mime TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (event_id) REFERENCES cube_events(id) ON DELETE CASCADE,
      FOREIGN KEY (seat_id) REFERENCES cube_event_seats(id) ON DELETE SET NULL
    );
    CREATE INDEX IF NOT EXISTS idx_cube_event_photos_event ON cube_event_photos(event_id, seat_id);
  `);
  console.log('✓ Added cube event photos');
}

export function down(db) {
  db.exec(`DROP TABLE IF EXISTS cube_event_photos;`);
}
