import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'deck-lotus-history-'));
Object.assign(process.env, { DATABASE_PATH: join(dir, 'test.db'), DATA_PATH: dir, JWT_SECRET: 'test-secret-test-secret-test-secret-1234', EXCHANGE_RATES_URL: 'off' });
delete process.env.NTFY_TOPIC;
const log = console.log;
console.log = () => {};
after(() => { console.log = log; });
const { runMigrations, getDb, closeDb } = await import('../db/index.js');
await runMigrations();
const auth = await import('./authService.js');
const h = await import('./priceHistoryService.js');
const { createHistoryRecorder } = await import('../db/priceHistory.js');
const { createWatch, runPriceChecks } = await import('./priceMonitoringService.js');
const { addWant, updateWant } = await import('./wantService.js');
const { createBackup, restoreBackup } = await import('./backupService.js');
const { withPriceSource } = await import('../utils/priceSource.js');
const { describeEvent } = await import('../../shared/notificationEvents.js');
const { todayDay } = await import('../../shared/priceHistory.js');

const db = getDb();
await auth.registerUser('ann', 'ann@example.com', 'first-password');
const userId = db.prepare('SELECT id FROM users').get().id;
db.exec(`
  INSERT INTO sets (code, name) VALUES ('TST', 'Test');
  INSERT INTO cards (id, name, type_line) VALUES (1, 'Shock', 'Instant');
  INSERT INTO printings (id, card_id, uuid, set_code, collector_number) VALUES (1, 1, 'u1', 'TST', '1');
  INSERT INTO prices (printing_uuid, provider, price_type, price) VALUES ('u1', 'tcgplayer', 'normal', 10), ('u1', 'cardmarket', 'normal', 7);
  INSERT INTO owned_printings (user_id, printing_id, quantity) VALUES (${userId}, 1, 2);
`);
after(() => { closeDb(); rmSync(dir, { recursive: true, force: true }); });
const euros = (fn) => withPriceSource('cardmarket', fn);
const today = todayDay();
const record = (provider, points) => {
  const r = createHistoryRecorder(db, { source: 'today' });
  r.record('u1', provider, 'normal', points);
  r.finish();
};

test('a server from before Cardmarket was recorded offers to fetch it, once somebody uses it', () => {
  record('tcgplayer', [[today - 40, 800], [today, 1000]]);
  assert.equal(h.getHistoryStatus().offerEuroBackfill, false);
  assert.deepEqual(euros(h.coverage), { firstDay: null, lastDay: null, days: 0 });
  db.exec("UPDATE users SET price_source = 'cardmarket'");
  assert.equal(h.getHistoryStatus().offerEuroBackfill, true);
  record('cardmarket', [[today - 35, 500], [today - 5, 500], [today, 700]]);
  assert.equal(h.getHistoryStatus().offerEuroBackfill, false);
  assert.equal(euros(h.coverage).firstDay, today - 35);
  assert.equal(h.coverage().firstDay, today - 40);
});

test('charts, movers and signals read one currency only', () => {
  const stores = () => h.getCardHistory(1).printings[0].series.map((s) => s.provider);
  assert.deepEqual([stores(), euros(stores)], [['tcgplayer'], ['cardmarket']]);
  const last = () => h.getCollectionValue(userId, 30).historical.at(-1)[1];
  assert.deepEqual([last(), euros(last)], [2000, 1400]);
  const mover = () => h.getMarketMovers({ window: 7 }).gainers.map((m) => [m.from, m.to]);
  assert.deepEqual([mover(), euros(mover), mover()], [[[800, 1000]], [[500, 700]], [[800, 1000]]]);
});

test('snapshots are written for the US market and the source somebody uses', () => {
  h.writeAllSnapshots();
  const rows = db.prepare('SELECT source, value_cents AS v FROM collection_value_snapshots ORDER BY source').all();
  assert.deepEqual(rows.map((r) => [r.source, r.v]), [['cardmarket', 1400], ['market', 2000]]);
  assert.deepEqual(euros(() => h.getCollectionValue(userId, 30)).snapshots.map((s) => s.value_cents), [1400]);
});

test('an alert is judged in the currency it was made in', async () => {
  const eur = euros(() => createWatch(userId, { cardName: 'Shock', maxPrice: 7.5 }));
  assert.equal(eur.currency, 'EUR');
  const [r] = await runPriceChecks({ userId });
  assert.deepEqual([r.foundPrice, r.notified], [7, true]);
  const rise = { cardName: 'Shock', ruleType: 'pct', pctChange: 30, windowDays: 7 };
  createWatch(userId, rise);
  euros(() => createWatch(userId, rise));
  assert.deepEqual((await h.evaluateMoveWatches()).map((x) => [x.latest, x.hit]), [[1000, false], [700, true]]);
  assert.match(describeEvent('price.watch_hit', { card_name: 'Shock', found_price: 7, threshold: 7.5, currency: 'EUR' }).message, /€7\.00, below your €7\.50/);
});

test('a target price keeps its currency, and a new one in another currency replaces the alert', () => {
  const want = addWant(userId, { cardId: 1, targetPrice: 5 });
  assert.equal(want.target_currency, 'USD');
  const changed = euros(() => updateWant(userId, want.id, { targetPrice: 4 }));
  assert.equal(changed.target_currency, 'EUR');
  const linked = db.prepare("SELECT w.max_price, w.currency FROM price_watches w WHERE w.notes = 'Want list'").all();
  assert.deepEqual(linked.map((w) => [w.max_price, w.currency]), [[4, 'EUR']]);
});

test('a backup keeps sources and currencies; an older one is US market', () => {
  const backup = JSON.parse(JSON.stringify(createBackup()));
  db.exec('DELETE FROM collection_value_snapshots');
  restoreBackup(backup, false);
  assert.deepEqual(db.prepare('SELECT source FROM collection_value_snapshots ORDER BY source').pluck().all(), ['cardmarket', 'market']);
  assert.equal(db.prepare('SELECT target_currency FROM want_list').pluck().get(), 'EUR');
  assert.deepEqual(db.prepare('SELECT currency FROM price_watches ORDER BY id').pluck().all(), backup.data.price_watches.map((w) => w.currency));
  db.exec('DELETE FROM collection_value_snapshots');
  backup.data.collection_value_snapshots = [{ user_id: userId, day: 3, value_cents: 5 }];
  restoreBackup(backup, false);
  assert.equal(db.prepare('SELECT source FROM collection_value_snapshots WHERE day = 3').pluck().get(), 'market');
});
