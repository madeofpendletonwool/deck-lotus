import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'deck-lotus-currency-'));
Object.assign(process.env, { DATABASE_PATH: join(dir, 'test.db'), DATA_PATH: dir, JWT_SECRET: 'test-secret-test-secret-test-secret-1234', EXCHANGE_RATES_URL: 'off' });
const log = console.log;
console.log = () => {};
const { runMigrations, getDb, closeDb } = await import('../db/index.js');
await runMigrations();
console.log = log;
const auth = await import('./authService.js');
const { getCostReport, getCardStacks, updateStack } = await import('./copiesService.js');
const { bulkAddToInventory, getInventoryIndex } = await import('./inventoryService.js');
const { markSold, listSales } = await import('./sellService.js');
const { createBackup, restoreBackup } = await import('./backupService.js');
const { parseRates, saveRates, setLegacyCurrency, getLegacyAmounts } = await import('./exchangeRateService.js');
const { withPriceSource } = await import('../utils/priceSource.js');

const db = getDb();
await auth.registerUser('ann', 'ann@example.com', 'first-password');
const userId = db.prepare('SELECT id FROM users').get().id;
db.exec(`
  UPDATE users SET track_purchase_price = 1;
  INSERT INTO sets (code, name) VALUES ('TST', 'Test');
  INSERT INTO cards (id, name, type_line) VALUES (1, 'Shock', 'Instant'), (2, 'Opt', 'Instant');
  INSERT INTO printings (id, card_id, uuid, set_code, collector_number) VALUES (1, 1, 'u1', 'TST', '1'), (2, 2, 'u2', 'TST', '2');
  INSERT INTO prices (printing_uuid, provider, price_type, price) VALUES
    ('u1', 'tcgplayer', 'normal', 10), ('u1', 'cardmarket', 'normal', 7), ('u2', 'cardmarket', 'normal', 4);
  INSERT INTO owned_printings (user_id, printing_id, quantity, purchase_price) VALUES (${userId}, 1, 2, 5);
`);
after(() => { closeDb(); rmSync(dir, { recursive: true, force: true }); });
const euros = (fn) => withPriceSource('cardmarket', fn);
const shock = () => db.prepare('SELECT * FROM owned_printings WHERE printing_id = 1').get();

test("reads the European Central Bank's file", () => {
  const xml = "<Cube><Cube time='2026-12-29'><Cube currency='USD' rate='1.25'/><Cube currency='JPY' rate='160.5'/></Cube></Cube>";
  assert.deepEqual(parseRates(xml), { day: '2026-12-29', rates: { USD: 1.25, JPY: 160.5 } });
  assert.equal(parseRates('<html>Down for maintenance</html>'), null);
});

test('without a rate, a cost in another currency is left out, not mixed in', () => {
  const r = euros(() => getCostReport(userId));
  assert.deepEqual([r.summary.cost, r.exchange.missing, r.exchange.converted], [0, 2, 0]);
  assert.equal(getCostReport(userId).summary.gain, 10);
});

test('old amounts count as dollars until the user says otherwise, and never change', () => {
  saveRates({ day: '2026-12-29', rates: { USD: 1.25 } });
  assert.deepEqual(getLegacyAmounts(userId), { copies: 2, sales: 0, sealed: 0, legacyCurrency: null });
  assert.deepEqual([euros(() => getCostReport(userId)).summary.cost, euros(() => getCostReport(userId)).exchange.converted], [8, 2]);
  setLegacyCurrency(userId, 'EUR');
  const r = euros(() => getCostReport(userId));
  assert.deepEqual([r.summary.cost, r.summary.gain, r.exchange.converted], [10, 4, 0]);
  assert.throws(() => setLegacyCurrency(userId, 'GBP'), /USD or EUR/);
  setLegacyCurrency(userId, 'USD');
  assert.equal(shock().purchase_price, 5);
});

test('a new price is in the price source’s currency, and two currencies average at the rate', () => {
  euros(() => bulkAddToInventory(userId, [{ printingId: 2, quantity: 1, purchasePrice: '3' }, { printingId: 1, quantity: 2, purchasePrice: '4' }]));
  const opt = db.prepare('SELECT * FROM owned_printings WHERE printing_id = 2').get();
  assert.deepEqual([opt.purchase_price, opt.purchase_currency], [3, 'EUR']);
  // 2 at $5 and 2 at €4 = $5
  assert.deepEqual([shock().quantity, shock().purchase_price], [4, 5]);
  const [stack] = euros(() => getInventoryIndex(userId)).cards.find((c) => c.name === 'Opt').printings[0].at(-1);
  assert.deepEqual(stack.slice(-2), ['EUR', 3]);
});

test('editing keeps the currency unless the price or currency changes', () => {
  const id = db.prepare('SELECT id FROM owned_printings WHERE printing_id = 2').get().id;
  const opt = () => getCardStacks(userId, 2).stacks[0];
  updateStack(userId, id, { purchasePrice: '3', notes: 'x' });
  assert.equal(opt().purchase_currency, 'EUR');
  updateStack(userId, id, { purchasePrice: '3.5', purchaseCurrency: 'EUR' });
  assert.deepEqual([opt().purchase_price, opt().purchase_currency], [3.5, 'EUR']);
  updateStack(userId, id, { purchasePrice: '4' });
  assert.equal(opt().purchase_currency, 'USD');
  assert.throws(() => updateStack(userId, id, { purchaseCurrency: 'euro' }), /currency code/);
});

test('sales keep their currency and add up in the current one', () => {
  euros(() => markSold(userId, { items: [{ printingUuid: 'u1', quantity: 2, unitPrice: 8 }] }));
  markSold(userId, { items: [{ printingUuid: 'u1', quantity: 1, unitPrice: 10 }] });
  assert.equal(euros(() => listSales(userId)).totals.revenue, 24);
  const { sales, totals } = listSales(userId);
  assert.equal(totals.revenue, 30);
  assert.deepEqual(sales.map((s) => s.currency).sort(), ['EUR', 'USD']);
});

test('a backup keeps currencies and the answer', () => {
  const id = db.prepare('SELECT id FROM owned_printings WHERE printing_id = 2').get().id;
  updateStack(userId, id, { purchasePrice: '6', purchaseCurrency: 'EUR' });
  setLegacyCurrency(userId, 'EUR');
  const backup = JSON.parse(JSON.stringify(createBackup()));
  db.exec("UPDATE users SET legacy_currency = NULL; DELETE FROM owned_printings; DELETE FROM card_sales;");
  restoreBackup(backup, false);
  assert.equal(db.prepare('SELECT purchase_currency AS c FROM owned_printings WHERE printing_id = 2').get().c, 'EUR');
  assert.equal(getLegacyAmounts(userId).legacyCurrency, 'EUR');
  assert.deepEqual(db.prepare('SELECT currency FROM card_sales ORDER BY currency').all().map((s) => s.currency), ['EUR', 'USD']);
});
