/** The limits and ownership rules from the pre-1.0 security pass, end to end where that's cheap. */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';

const dir = mkdtempSync(join(tmpdir(), 'deck-lotus-hard-'));
Object.assign(process.env, { DATABASE_PATH: join(dir, 'test.db'), DATA_PATH: dir, JWT_SECRET: 'test-secret-test-secret-test-secret-1234' });
const quietly = async (fn) => {
  const { log, error, warn } = console;
  console.log = console.error = console.warn = () => {};
  try { return await fn(); } finally { Object.assign(console, { log, error, warn }); }
};
const { runMigrations, getDb, closeDb } = await import('./db/index.js');
await quietly(runMigrations);
const db = getDb();
const auth = await import('./services/authService.js');
const { ensureAdmin } = await import('./services/firstAdmin.js');
const decks = await import('./services/deckService.js');
const { parseDeckList } = await import('./services/importService.js');
const backup = await import('./services/backupService.js');
const prices = await import('./services/priceMonitoringService.js');
const { cleanDeckSettings, copiesOf } = await import('./utils/limits.js');
const { parseCollectionCsv } = await import('./utils/collectionCsv.js');
const { isValidEmail, passwordProblem } = await import('./utils/validators.js');
const { contentPolicy, inlineScriptHashes } = await import('./middleware/contentPolicy.js');
const { errorHandler } = await import('./middleware/errorHandler.js');
const { clientKey, trustProxy } = await import('./utils/clientKey.js');

const app = express();
app.use(express.json());
for (const [path, file] of [['auth', 'auth'], ['decks', 'decks'], ['price-monitoring', 'priceMonitoring']]) {
  app.use(`/api/${path}`, (await import(`./routes/${file}.js`)).default);
}
app.use(errorHandler);
const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
after(() => { server.close(); closeDb(); rmSync(dir, { recursive: true, force: true }); });
const call = async (method, path, { token, body, raw } = {}) => {
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
    body: raw ?? (body && JSON.stringify(body)),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
};

db.exec(`INSERT INTO sets (code, name) VALUES ('TST', 'Test')`);
db.exec(`INSERT INTO cards (id, name, type_line) VALUES (1, 'Shock', 'Instant'), (2, 'Fire // Ice', 'Instant')`);
db.exec(`INSERT INTO printings (id, card_id, uuid, set_code, collector_number) VALUES (1, 1, 'u1', 'TST', '1'), (2, 2, 'u2', 'TST', '2')`);

let n = 0;
const signUp = () => { n += 1; return auth.registerUser(`person${n}`, `person${n}@example.com`, 'first-password'); };

test('the first admin: no published password, and an account already there gets the set one', async () => {
  await assert.rejects(ensureAdmin({ ADMIN_PASSWORD: 'changeme123' }, () => {}), /example/);
  const squatter = await auth.registerUser('Admin', 'early@example.com', 'their-password');
  const lines = [];
  await ensureAdmin({ ADMIN_USERNAME: 'admin', ADMIN_PASSWORD: 'owner-password' }, (l) => lines.push(l));
  assert.equal(auth.userForAccessToken(squatter.accessToken), null);
  await assert.rejects(auth.loginUser('admin', 'their-password'), { statusCode: 401 });
  assert.equal((await auth.loginUser('admin', 'owner-password')).user.is_admin, 1);
  assert.ok(!lines.join('').includes('owner-password'));
});

test('signing out ends the session on the server', async () => {
  const { accessToken, refreshToken } = await signUp();
  assert.equal((await call('POST', '/auth/logout', { body: { refreshToken } })).status, 200);
  assert.equal(auth.userForAccessToken(accessToken), null);
  assert.equal(auth.refreshSession(refreshToken), null);
});

test('sign-in guesses run out, even all at once', async () => {
  const { user } = await signUp();
  const tries = await Promise.all(Array.from({ length: 30 }, () => call('POST', '/auth/login', { body: { username: user.username, password: 'wrong' } })));
  assert.ok(tries.some((r) => r.status === 429));
  assert.ok(tries.filter((r) => r.status === 401).length <= 10);
});

test('emails and passwords are checked quickly and strictly', () => {
  const start = performance.now();
  assert.equal(isValidEmail(`${'a.'.repeat(50_000)}@`), false);
  assert.ok(performance.now() - start < 100);
  assert.equal(isValidEmail('"><img src=x>@example.com'), false);
  assert.equal(isValidEmail('me+decks@example.co.uk'), true);
  assert.ok(passwordProblem('x'.repeat(73)));
  assert.ok(!passwordProblem('long enough'));
});

test('a deck price is only for its owner', async () => {
  const [a, b] = [await signUp(), await signUp()];
  const deck = decks.createDeck(a.user.id, 'Mine', 'modern');
  assert.equal((await call('GET', `/decks/${deck.id}/price`, { token: a.accessToken })).status, 200);
  assert.equal((await call('GET', `/decks/${deck.id}/price`, { token: b.accessToken })).status, 404);
});

test('price checks: your own watches, and the schedule is for admins', async () => {
  const [a, b] = [await signUp(), await signUp()];
  prices.createWatch?.(a.user.id, { cardName: 'Shock', maxPrice: 1 });
  assert.equal((await call('POST', '/price-monitoring/schedule', { token: b.accessToken, body: { schedule: '0 */6 * * *' } })).status, 403);
  await quietly(() => call('POST', '/price-monitoring/check-now', { token: b.accessToken }));
  assert.equal((await call('POST', '/price-monitoring/check-now', { token: b.accessToken })).status, 429);
  assert.throws(() => prices.assertGentleSchedule('* * * * *'));
  assert.throws(() => prices.assertGentleSchedule('*/5 * * * *'));
  assert.throws(() => prices.assertGentleSchedule('* * * * * *'));
  prices.assertGentleSchedule('*/15 * * * *');
  prices.assertGentleSchedule('0 */6 * * *');
});

test('copies are whole numbers within reason, in the code and in the database', async () => {
  const { user, accessToken } = await signUp();
  const deck = decks.createDeck(user.id, 'Counts', 'modern');
  for (const quantity of [9e18, -1, 1.5, '<img>', NaN]) assert.throws(() => copiesOf(quantity), { statusCode: 400 });
  assert.equal(copiesOf('3'), 3);
  const add = (body) => call('POST', `/decks/${deck.id}/cards`, { token: accessToken, body });
  assert.equal((await add({ printingId: 1, quantity: 9e18 })).status, 400);
  assert.equal((await add({ printingId: 1, quantity: 2, boardType: '<b>' })).status, 400);
  assert.equal((await add({ printingId: 1, quantity: 2 })).status < 300, true);
  assert.throws(() => db.prepare('UPDATE deck_cards SET quantity = 99999 WHERE deck_id = ?').run(deck.id), /invalid card count/);
  assert.throws(() => db.prepare(`INSERT INTO owned_printings (user_id, printing_id, quantity) VALUES (?, 1, 'x')`).run(user.id), /invalid card count/);
});

test('deck settings keep their types', () => {
  assert.deepEqual(cleanDeckSettings({ targetSize: '<img>', seats: '6', singleton: 'yes', cardPool: 'pauper', archetypes: [1] }),
    { seats: 6, singleton: false, cardPool: 'pauper', archetypes: [1] });
});

test('long lists and files are refused, not chewed on', () => {
  assert.throws(() => parseDeckList('1 Shock\n'.repeat(10_001)), { statusCode: 400 });
  const start = performance.now();
  parseDeckList(Array.from({ length: 300 }, () => `1 ${' '.repeat(20_000)}x (`).join('\n'));
  assert.ok(performance.now() - start < 1000);
  assert.match(parseCollectionCsv(`Name,${'x,'.repeat(200)}\nShock`).error, /columns/);
});

test('finding a card by its front name uses the index', () => {
  const plan = db.prepare(`EXPLAIN QUERY PLAN SELECT id FROM cards WHERE name LIKE 'Fire // %'`).all().map((r) => r.detail).join();
  assert.match(plan, /USING .*INDEX/);
});

test('your own export has no password in it, and restoring one keeps to your account', async () => {
  const { user } = await signUp();
  const deck = decks.createDeck(user.id, 'Kept', 'modern');
  decks.addCardToDeck(deck.id, user.id, 1, 4);
  const mine = JSON.parse(JSON.stringify(backup.createBackup(user.id)));
  assert.ok(!JSON.stringify(mine).includes('$2'));
  assert.equal(mine.data.api_keys.length, 0);
  assert.throws(() => backup.restoreBackup(mine, { overwrite: true }), { statusCode: 400 }); // over everyone
  mine.data.deck_cards[0].quantity = 9e18;
  const result = await quietly(() => backup.restoreBackup(mine, { userId: user.id }));
  assert.equal(result.decks, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM deck_cards WHERE quantity > 9999').get().n, 0);
});

test('a full restore over a rebuilt server ends sessions that would now be someone else', async () => {
  const { user, accessToken } = await signUp();
  const full = JSON.parse(JSON.stringify(backup.createBackup()));
  const kept = await signUp(); // not in the backup
  full.data.users.find((u) => u.id === user.id).username = 'somebody-else';
  await quietly(() => backup.restoreBackup(full, { overwrite: true }));
  assert.equal(auth.userForAccessToken(accessToken), null);
  assert.equal(auth.userForAccessToken(kept.accessToken), null);
});

test('backup files are for the server alone', () => {
  const file = join(dir, 'b.json');
  backup.exportBackupToFile(backup.createBackup(), file);
  assert.equal(statSync(file).mode & 0o077, 0);
});

test('errors say nothing about the inside of the server', async () => {
  const seen = [];
  const { error } = console;
  console.error = (...a) => seen.push(a.join(' '));
  const bad = await call('POST', '/auth/login', { raw: '{"username":"a","password":"hunter2-secret"' });
  console.error = error;
  assert.equal(bad.status, 400);
  assert.ok(!JSON.stringify([seen, bad.body]).includes('hunter2'));
  const answer = (err) => {
    let out;
    const res = { status(c) { out = { status: c }; return this; }, json(b) { out.body = b; return this; } };
    return quietly(() => { errorHandler(err, { path: '/', method: 'GET' }, res, () => {}); return out; });
  };
  assert.ok(!JSON.stringify(await answer(new TypeError('x.y is undefined'))).includes('x.y'));
  assert.equal((await answer(new Error('Deck not found or access denied'))).status, 404);
});

test('who is calling: IPv6 by network, and a proxy only when told', () => {
  assert.equal(clientKey({ ip: '2001:db8:1:2:3::4' }), clientKey({ ip: '2001:db8:1:2:ffff::1' }));
  assert.equal(clientKey({ ip: '10.0.0.1' }), '10.0.0.1');
  assert.equal(trustProxy(''), false);
  assert.equal(trustProxy('1'), 1);
});

test('only the app\'s own scripts run: no inline handlers in the client, one hashed inline script', () => {
  const root = new URL('../client/', import.meta.url);
  const html = readFileSync(new URL('index.html', root), 'utf8');
  assert.equal(inlineScriptHashes(html).length, 1);
  const { scriptSrc } = contentPolicy(() => html).directives;
  assert.equal(scriptSrc.length, 2);
  assert.ok(!scriptSrc.join().includes('unsafe'));
  const files = ['components', 'utils', 'services'].flatMap((d) => readdirSync(new URL(`src/${d}/`, root)).filter((f) => f.endsWith('.js')).map((f) => new URL(`src/${d}/${f}`, root)));
  for (const file of [...files, new URL('src/main.js', root)]) {
    const source = readFileSync(file, 'utf8');
    assert.doesNotMatch(source, /<[^>`]*\son[a-z]+="/, file.pathname);
    assert.doesNotMatch(source, /return div\.innerHTML/, `${file.pathname}: use utils/escape.js`);
  }
  assert.doesNotMatch(html, /\son[a-z]+="/);
});
