import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';

const dir = mkdtempSync(join(tmpdir(), 'deck-lotus-prices-'));
Object.assign(process.env, { DATABASE_PATH: join(dir, 'test.db'), DATA_PATH: dir, JWT_SECRET: 'test-secret-test-secret-test-secret-1234' });
const log = console.log;
console.log = () => {};
const { runMigrations, getDb, closeDb } = await import('../db/index.js');
await runMigrations();
console.log = log;
const auth = await import('./authService.js');
const { getDeckPrice } = await import('./pricingService.js');
const { getInventoryStats } = await import('./inventoryService.js');
const { getUserDecks } = await import('./deckService.js');
const { browseCards } = await import('./cardService.js');
const { getSetCompletion } = await import('./setCompletionService.js');
const { getSpares } = await import('./sellService.js');
const { writeSnapshots } = await import('./priceHistoryService.js');
const { createBackup, restoreBackup } = await import('./backupService.js');
const { withPriceSource, priceSourceFromRequest } = await import('../utils/priceSource.js');
const { PRICE_SOURCES } = await import('../../shared/priceSources.js');

const db = getDb();
const { accessToken } = await auth.registerUser('ann', 'ann@example.com', 'first-password');
const userId = db.prepare('SELECT id FROM users').get().id;
db.exec(`
  INSERT INTO sets (code, name) VALUES ('TST', 'Test');
  INSERT INTO cards (id, name, type_line) VALUES (1, 'Shock', 'Instant'), (2, 'Opt', 'Instant');
  INSERT INTO printings (id, card_id, uuid, set_code, collector_number) VALUES (1, 1, 'u1', 'TST', '1'), (2, 2, 'u2', 'TST', '2');
  INSERT INTO prices (printing_uuid, provider, price_type, price) VALUES
    ('u1', 'tcgplayer', 'normal', 10), ('u1', 'cardkingdom', 'normal', 12), ('u1', 'cardmarket', 'normal', 7),
    ('u2', 'cardkingdom', 'normal', 3);
  INSERT INTO decks (id, user_id, name) VALUES (1, ${userId}, 'Burn');
  INSERT INTO deck_cards (deck_id, printing_id, quantity, board_type) VALUES (1, 1, 2, 'mainboard'), (1, 2, 1, 'mainboard');
  INSERT INTO owned_printings (user_id, printing_id, quantity, finish) VALUES (${userId}, 1, 2, 'nonfoil'), (${userId}, 2, 1, 'nonfoil');
`);

const app = express();
app.use(express.json());
app.use('/api', priceSourceFromRequest);
app.use('/api/auth', (await import('../routes/auth.js')).default);
app.use('/api/decks', (await import('../routes/decks.js')).default);
const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
after(() => { server.close(); closeDb(); rmSync(dir, { recursive: true, force: true }); });
const call = async (method, path, { source, body } = {}) => {
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}`, ...(source && { 'X-Price-Source': source }) },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, source: res.headers.get('X-Price-Source'), body: await res.json() };
};

test('every source prices in one currency', () => {
  for (const s of PRICE_SOURCES) assert.equal(s.providers.includes('cardmarket'), s.currency === 'EUR', s.id);
});

test('a deck is priced by the source, and cards it has no price for are counted, not filled in', () => {
  const at = (id) => { const p = withPriceSource(id, () => getDeckPrice(1)); return [p.total, p.unpricedCount, p.currency]; };
  assert.deepEqual(at('market'), [23, 0, 'USD']);
  assert.deepEqual(at('tcgplayer'), [20, 1, 'USD']);
  assert.deepEqual(at('cardkingdom'), [27, 0, 'USD']);
  assert.deepEqual(at('cardmarket'), [14, 1, 'EUR']);
  assert.deepEqual(at('nonsense'), [23, 0, 'USD']);
});

test('the collection, deck list, sets, sell list and card sorting follow it too', () => {
  const read = () => ({
    stats: getInventoryStats(userId).estimatedValue,
    deck: getUserDecks(userId)[0].total_price,
    set: getSetCompletion(userId, 'TST').summary.value,
    spares: getSpares(userId, { keep: 0 }).cards.reduce((n, c) => n + c.value, 0),
  });
  assert.deepEqual(withPriceSource('market', read), { stats: 23, deck: 23, set: 23, spares: 23 });
  assert.deepEqual(withPriceSource('cardmarket', read), { stats: 14, deck: 14, set: 14, spares: 14 });
  const cheapest = () => browseCards({ sort: 'price-asc', limit: 10 }).cards.map((c) => c.name);
  db.exec(`INSERT INTO prices (printing_uuid, provider, price_type, price) VALUES ('u2', 'tcgplayer', 'normal', 1)`);
  assert.deepEqual(withPriceSource('tcgplayer', cheapest), ['Opt', 'Shock']);
  assert.deepEqual(withPriceSource('cardmarket', cheapest), ['Shock', 'Opt'], 'prices cached for one source are not used for another');
  db.exec(`DELETE FROM prices WHERE printing_uuid = 'u2' AND provider = 'tcgplayer'`);
});

test('value history is kept per source', () => {
  withPriceSource('cardmarket', () => writeSnapshots(userId, 1));
  assert.equal(db.prepare('SELECT value_cents FROM collection_value_snapshots WHERE day = 1').get().value_cents, 2300);
  assert.equal(db.prepare('SELECT value_cents FROM deck_value_snapshots WHERE day = 1').get().value_cents, 2300);
  writeSnapshots(userId, 1, 'cardmarket');
  assert.deepEqual(db.prepare('SELECT source, value_cents AS v FROM collection_value_snapshots WHERE day = 1 ORDER BY source').all().map((r) => [r.source, r.v]), [['cardmarket', 1400], ['market', 2300]]);
});

test('the setting is saved, and only a request that names a source leaves dollars', async () => {
  assert.equal((await call('GET', '/auth/me')).body.user.price_source, 'market');
  assert.equal((await call('PUT', '/auth/me/price-source', { body: { priceSource: 'ebay' } })).status, 400);
  assert.equal((await call('PUT', '/auth/me/price-source', { body: { priceSource: 'cardmarket' } })).status, 200);
  assert.equal((await call('GET', '/auth/me')).body.user.price_source, 'cardmarket');
  assert.equal((await auth.loginUser('ann', 'first-password')).user.price_source, 'cardmarket');
  assert.equal((await call('GET', '/decks/1/price')).body.currency, 'USD');
  const [eur, usd] = await Promise.all([call('GET', '/decks/1/price', { source: 'cardmarket' }), call('GET', '/decks/1/price', { source: 'market' })]);
  assert.deepEqual([eur.body.total, eur.body.currency, usd.body.total, usd.body.currency], [14, 'EUR', 23, 'USD']);
});

test('a backup keeps it', () => {
  const backup = JSON.parse(JSON.stringify(createBackup()));
  db.exec('UPDATE users SET price_source = NULL');
  restoreBackup(backup, false);
  assert.equal(auth.getUserById(userId).price_source, 'cardmarket');
});

test('the response names the source it used, so a misspelt one shows', async () => {
  const used = async (source) => (await call('GET', '/decks', { source })).source;
  assert.deepEqual([await used(), await used('cardmarket'), await used('cardmarkt')], ['market', 'cardmarket', 'market']);
});
