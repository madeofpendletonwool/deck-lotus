import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// A real database with every migration applied, so these break if a schema change does
const dir = mkdtempSync(join(tmpdir(), 'deck-lotus-wants-'));
process.env.DATABASE_PATH = join(dir, 'test.db');
process.env.DATA_PATH = dir;
process.env.JWT_SECRET = 'test-secret-test-secret-test-secret-1234';
const log = console.log;
console.log = () => {};
const { runMigrations, getDb, closeDb } = await import('./index.js');
await runMigrations();
console.log = log;
const { takeCardWants, putCardWants } = await import('./wants.js');
const { addWant, listWants, transitionWant, updateWant } = await import('../services/wantService.js');
const { createBackup, restoreBackup } = await import('../services/backupService.js');
after(() => { closeDb(); rmSync(dir, { recursive: true, force: true }); });

const db = getDb();
const run = (sql, ...a) => db.prepare(sql).run(...a);
const get = (sql, ...a) => db.prepare(sql).get(...a);

/** Card data as a sync writes it: same names and uuids, new ids. */
function importCards({ skipPrinting = null, skipCard = null } = {}) {
  run('DELETE FROM printings');
  run('DELETE FROM cards');
  for (const [name, prints] of [['Sol Ring', [['sol-a', 'nonfoil, foil'], ['sol-b', 'foil']]], ['Opt', [['opt-a', 'nonfoil']]]]) {
    if (name === skipCard) continue;
    const cardId = run('INSERT INTO cards (name) VALUES (?)', name).lastInsertRowid;
    for (const [uuid, finishes] of prints) {
      if (uuid === skipPrinting) continue;
      run('INSERT INTO printings (card_id, uuid, set_code, collector_number, finishes, scryfall_id) VALUES (?, ?, ?, ?, ?, ?)', cardId, uuid, uuid.toUpperCase(), '1', finishes, `sf-${uuid}`);
    }
  }
}
function reset() {
  run('DELETE FROM users');
  importCards();
  run(`INSERT INTO users (id, username, email, password_hash) VALUES (1, 'ann', 'ann@example.com', 'x')`);
}
const card = (name) => get('SELECT id FROM cards WHERE name = ?', name).id;
const printing = (uuid) => get('SELECT id FROM printings WHERE uuid = ?', uuid).id;
const sync = (opts) => db.transaction(() => { const rows = takeCardWants(db); importCards(opts); return putCardWants(db, rows); })();

test('wants survive a sync, including any-printing and one-printing wants for the same card', () => {
  reset();
  addWant(1, { cardId: card('Sol Ring'), quantity: 2 });
  addWant(1, { cardId: card('Sol Ring'), printingId: printing('sol-a'), targetPrice: 3, status: 'ordered' });
  const oldId = card('Sol Ring');
  assert.deepEqual(sync(), { restored: 2, lost: 0 });
  assert.notEqual(card('Sol Ring'), oldId);
  const [any, exact] = listWants(1).sort((a, b) => a.id - b.id);
  assert.deepEqual([any.quantity, any.printing_id, any.status], [2, null, 'wanted']);
  assert.deepEqual([exact.printing_id, exact.status, exact.target_price], [printing('sol-a'), 'ordered', 3]);
  assert.ok(exact.watch_id && get('SELECT 1 FROM price_watches WHERE id = ?', exact.watch_id));
});

test('a want whose printing is gone joins the any-printing want; one whose card is gone takes its alert along', () => {
  reset();
  addWant(1, { cardId: card('Sol Ring'), printingId: printing('sol-a'), quantity: 3, targetPrice: 2 });
  addWant(1, { cardId: card('Sol Ring'), quantity: 1 });
  addWant(1, { cardId: card('Opt'), targetPrice: 1 });
  assert.deepEqual(sync({ skipPrinting: 'sol-a', skipCard: 'Opt' }), { restored: 2, lost: 1 });
  const list = listWants(1);
  assert.deepEqual(list.map((w) => [w.name, w.printing_id, w.quantity]), [['Sol Ring', null, 4]]);
  assert.equal(get('SELECT COUNT(*) AS n FROM price_watches').n, 0);
});

test('an alert follows the wanted printing, not the cheapest one', () => {
  reset();
  const want = addWant(1, { cardId: card('Sol Ring'), printingId: printing('sol-a'), targetPrice: 5 });
  const watched = () => get('SELECT scryfall_id FROM price_watches WHERE id = ?', want.watch_id).scryfall_id;
  assert.equal(watched(), 'sf-sol-a');
  updateWant(1, want.id, { printingId: printing('sol-b') });
  assert.equal(watched(), 'sf-sol-b');
  updateWant(1, want.id, { printingId: null });
  assert.equal(watched(), null);
});

test('wanting something already ordered leaves the order alone', () => {
  reset();
  addWant(1, { cardId: card('Opt'), quantity: 4, targetPrice: 1, status: 'ordered' });
  const again = addWant(1, { cardId: card('Opt') });
  assert.deepEqual([again.status, again.quantity, again.target_price], ['ordered', 4, 1]);
  assert.ok(again.ordered_at);
  assert.equal(get('SELECT is_active FROM price_watches WHERE id = ?', again.watch_id).is_active, 0);
});

test('receiving part of an order keeps the rest on the way', () => {
  reset();
  const want = addWant(1, { cardId: card('Opt'), quantity: 4, status: 'ordered' });
  assert.equal(transitionWant(1, want.id, 'received', { quantity: 1 }).remaining, 3);
  assert.deepEqual(listWants(1).map((w) => [w.status, w.quantity, w.owned]), [['ordered', 3, 1]]);
  assert.equal(transitionWant(1, want.id, 'received').remaining, 0);
  assert.equal(listWants(1).length, 0);
  assert.equal(get('SELECT SUM(quantity) AS n FROM owned_printings').n, 4);
});

test('received copies take a finish the printing comes in', () => {
  reset();
  const want = addWant(1, { cardId: card('Sol Ring'), printingId: printing('sol-b') });
  assert.throws(() => transitionWant(1, want.id, 'received', { finish: 'nonfoil' }), /come in nonfoil/);
  assert.equal(transitionWant(1, want.id, 'received').finish, 'foil');
});

test('backups carry wants and their alerts, and restoring twice adds nothing', () => {
  reset();
  addWant(1, { cardId: card('Sol Ring'), printingId: printing('sol-a'), quantity: 2, targetPrice: 5, notes: 'for the cube' });
  run(`INSERT INTO sealed_products (uuid, name) VALUES ('box-1', 'A Box') ON CONFLICT DO NOTHING`);
  addWant(1, { sealedUuid: 'box-1', targetPrice: 90 });
  const backup = JSON.parse(JSON.stringify(createBackup()));
  importCards(); // wipes the card want, as losing the data would
  run('DELETE FROM want_list');
  run('DELETE FROM price_watches');
  const check = () => {
    const list = listWants(1).sort((a, b) => a.kind.localeCompare(b.kind));
    assert.deepEqual(list.map((w) => [w.kind, w.quantity, w.target_price, w.notes]), [['card', 2, 5, 'for the cube'], ['sealed', 1, 90, null]]);
    assert.equal(list[0].printing_id, printing('sol-a'));
    assert.equal(get('SELECT sealed_uuid FROM price_watches WHERE id = ?', list[1].watch_id).sealed_uuid, 'box-1');
    assert.equal(get('SELECT COUNT(*) AS n FROM price_watches').n, 2);
  };
  assert.deepEqual(restoreBackup(backup).errors, []);
  check();
  restoreBackup(backup);
  check();
  restoreBackup(backup, { userId: 1 });
  check();
  restoreBackup(backup, { userId: 1, overwrite: true });
  check();
});

test('bad counts, prices, ids and text are refused', () => {
  importCards();
  const uid = Number(run(`INSERT INTO users (username, email, password_hash) VALUES ('strict', 'strict@example.com', 'x')`).lastInsertRowid);
  const cardId = get(`SELECT id FROM cards WHERE name = 'Opt'`).id;
  const is400 = (e) => e.statusCode === 400;
  for (const quantity of [0, -1, 1.5, 10000, 'x', {}, '<b>']) assert.throws(() => addWant(uid, { cardId, quantity }), is400);
  for (const targetPrice of [-1, 'abc', {}, Infinity]) assert.throws(() => addWant(uid, { cardId, targetPrice }), is400);
  assert.throws(() => addWant(uid, { cardId: {} }), is400);
  assert.throws(() => addWant(uid, { sealedUuid: {} }), is400);
  assert.throws(() => addWant(uid, { cardId, notes: 'x'.repeat(1001) }), is400);
  assert.throws(() => addWant(uid, { cardId, source: { a: 1 } }), is400);
  assert.equal(listWants(uid).length, 0);
  const want = addWant(uid, { cardId: String(cardId), quantity: '2' });
  assert.equal(want.quantity, 2);
  assert.throws(() => updateWant(uid, want.id, { quantity: 10000 }), is400);
  assert.throws(() => transitionWant(uid, want.id, 'received', { quantity: 0 }), is400);
  assert.throws(() => updateWant(uid + 1, want.id, { quantity: 3 }), (e) => e.statusCode === 404);
});

test('a restore clamps counts and skips junk', () => {
  importCards();
  const uid = Number(run(`INSERT INTO users (username, email, password_hash) VALUES ('clamp', 'clamp@example.com', 'x')`).lastInsertRowid);
  addWant(uid, { cardId: get(`SELECT id FROM cards WHERE name = 'Opt'`).id });
  const backup = JSON.parse(JSON.stringify(createBackup(uid)));
  Object.assign(backup.data.want_list[0], { quantity: 1e12, ordered_at: { a: 1 }, created_at: 5 });
  backup.data.want_list.push(null, 'x');
  restoreBackup(backup, { overwrite: true, userId: uid });
  assert.deepEqual(listWants(uid).map((w) => w.quantity), [9999]);
});
