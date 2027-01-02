import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'deck-lotus-sealed-'));
Object.assign(process.env, { DATABASE_PATH: join(dir, 'test.db'), DATA_PATH: dir, JWT_SECRET: 'test-secret-test-secret-test-secret-1234', EXCHANGE_RATES_URL: 'off' });
const log = console.log;
console.log = () => {};
after(() => { console.log = log; });
const { runMigrations, getDb, closeDb } = await import('../db/index.js');
await runMigrations();
const auth = await import('./authService.js');
const sealed = await import('./sealedService.js');
const { saveRates, setLegacyCurrency, getLegacyAmounts } = await import('./exchangeRateService.js');
const { addWant } = await import('./wantService.js');
const { runPriceChecks } = await import('./priceMonitoringService.js');
const { createBackup, restoreBackup } = await import('./backupService.js');
const { importCardmarketSealed } = await import('../../scripts/import-sealed.js');
const { withPriceSource } = await import('../utils/priceSource.js');

const db = getDb();
await auth.registerUser('ann', 'ann@example.com', 'first-password');
const userId = db.prepare('SELECT id FROM users').get().id;
db.exec(`
  INSERT INTO sets (code, name) VALUES ('TST', 'Test');
  INSERT INTO sealed_products (uuid, name, set_code, category, cardmarket_id, contents) VALUES
    ('box', 'Test Box', 'TST', 'booster_box', '10', '{"card":[{"uuid":"u1","name":"Shock","set":"TST","number":"1"}]}'), ('odd', 'Odd Thing', 'TST', 'bundle', NULL, '{}');
  INSERT INTO sealed_prices (sealed_uuid, provider, price_type, price) VALUES ('box', 'cardkingdom', 'normal', 120), ('odd', 'cardkingdom', 'normal', 9);
  INSERT INTO cards (id, name, type_line) VALUES (1, 'Shock', 'Instant');
  INSERT INTO printings (id, card_id, uuid, set_code, collector_number) VALUES (1, 1, 'u1', 'TST', '1');
  INSERT INTO prices (printing_uuid, provider, price_type, price) VALUES ('u1', 'tcgplayer', 'normal', 10), ('u1', 'cardmarket', 'normal', 7);
  INSERT INTO owned_sealed (user_id, sealed_uuid, quantity, purchase_price) VALUES (${userId}, 'box', 2, 100);
`);
saveRates({ day: '2026-12-29', rates: { USD: 1.25 } });
after(() => { closeDb(); rmSync(dir, { recursive: true, force: true }); });
const euros = (fn) => withPriceSource('cardmarket', fn);

test("Cardmarket's prices are matched by product id, and each source reads its own", () => {
  assert.equal(importCardmarketSealed(db, new Map([['10', 90], ['99', 1]])), 1);
  const prices = () => sealed.searchProducts(userId, { sort: 'name' }).products.map((p) => p.price);
  assert.deepEqual([prices(), euros(prices)], [[9, 120], [null, 90]]);
  assert.deepEqual([sealed.getProduct(userId, 'box').opened_value.value, euros(() => sealed.getProduct(userId, 'box')).opened_value.value], [10, 7]);
});

test('a cost in the other currency is converted, and the old ones follow the answer', () => {
  assert.equal(getLegacyAmounts(userId).sealed, 2);
  const totals = () => { const { cost, value, gain } = sealed.getOwned(userId).totals; return [cost, value, gain]; };
  assert.deepEqual([totals(), euros(totals)], [[200, 240, 40], [160, 180, 20]]);
  setLegacyCurrency(userId, 'EUR');
  assert.deepEqual(euros(totals), [200, 180, -20]);
});

test('a lot keeps the currency it was entered in', () => {
  const lot = euros(() => sealed.addOwned(userId, { uuid: 'odd', purchasePrice: 8, manualValue: 12 }));
  assert.deepEqual([lot.currency, lot.unit_value], ['EUR', 12]);
  const usd = sealed.updateOwned(userId, lot.id, { condition: 'torn' });
  assert.deepEqual([usd.currency, usd.purchase_price, usd.cost_each, usd.unit_value], ['EUR', 8, 10, 15]);
  assert.throws(() => sealed.updateOwned(userId, lot.id, { currency: 'nope!' }), /currency code/);
});

test('openings record one currency and read in either', () => {
  const lot = sealed.getOwned(userId).lots.find((l) => l.sealed_uuid === 'box');
  euros(() => sealed.openLot(userId, lot.id));
  const read = () => { const o = sealed.getOpenings(userId)[0]; return [o.cost, o.market_value, o.pulls_value, o.current_value, o.converted]; };
  assert.deepEqual([euros(read), read()], [[100, 90, 7, 7, false], [125, 112.5, 8.75, 10, true]]);
});

test('a sealed alert in euros reads Cardmarket', async () => {
  const want = euros(() => addWant(userId, { sealedUuid: 'box', targetPrice: 95 }));
  assert.deepEqual([want.target_currency, want.display_printing.price], ['EUR', 90]);
  const [r] = await runPriceChecks({ userId });
  assert.deepEqual([r.foundPrice, r.notified], [90, true]);
});

test('a backup keeps the currencies', () => {
  const backup = JSON.parse(JSON.stringify(createBackup()));
  db.exec('DELETE FROM owned_sealed; DELETE FROM sealed_openings');
  restoreBackup(backup, false);
  assert.deepEqual(db.prepare('SELECT currency FROM owned_sealed ORDER BY currency').pluck().all(), [null, 'EUR']);
  assert.equal(db.prepare('SELECT currency FROM sealed_openings').pluck().get(), 'EUR');
});
