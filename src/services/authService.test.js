import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'deck-lotus-auth-'));
process.env.DATABASE_PATH = join(dir, 'test.db');
process.env.DATA_PATH = dir;
process.env.JWT_SECRET = 'test-secret-test-secret-test-secret-1234';
const log = console.log;
console.log = () => {};
const { runMigrations, getDb, closeDb } = await import('../db/index.js');
await runMigrations();
console.log = log;
const auth = await import('./authService.js');
const { default: jwt } = await import('jsonwebtoken');
after(() => { closeDb(); rmSync(dir, { recursive: true, force: true }); });

let n = 0;
const signUp = () => auth.registerUser(`user${++n}`, `user${n}@example.com`, 'first-password');

test('changing your password signs out other sessions and keeps this one', async () => {
  const other = await signUp();
  const mine = await auth.changePassword(other.user.id, 'first-password', 'second-password');
  assert.equal(auth.userForAccessToken(other.accessToken), null);
  assert.equal(auth.refreshSession(other.refreshToken), null);
  assert.equal(auth.userForAccessToken(mine.accessToken).id, other.user.id);
  assert.ok(auth.refreshSession(mine.refreshToken));
  await assert.rejects(auth.loginUser('user1', 'first-password'), { statusCode: 401 });
  assert.ok(await auth.loginUser('user1', 'second-password'));
});

test('a wrong current password or a short new one changes nothing', async () => {
  const { user, accessToken } = await signUp();
  await assert.rejects(auth.changePassword(user.id, 'nope', 'second-password'), { statusCode: 400 });
  await assert.rejects(auth.changePassword(user.id, 'first-password', 'short'), { statusCode: 400 });
  assert.ok(auth.userForAccessToken(accessToken));
});

test('losing admin, or the account, takes effect at once', async () => {
  const { user } = await signUp();
  auth.updateUser(user.id, { is_admin: 1 });
  const session = await auth.loginUser(user.username, 'first-password');
  assert.equal(auth.userForAccessToken(session.accessToken).is_admin, true);
  auth.updateUser(user.id, { is_admin: 0 });
  assert.equal(auth.userForAccessToken(session.accessToken).is_admin, false);
  auth.deleteUser(user.id);
  assert.equal(auth.userForAccessToken(session.accessToken), null);
  assert.equal(auth.refreshSession(session.refreshToken), null);
});

test('access and refresh tokens are not interchangeable, and tokens from before 1.0 still work', async () => {
  const { user, accessToken, refreshToken } = await signUp();
  assert.equal(auth.refreshSession(accessToken), null);
  assert.equal(auth.userForAccessToken(refreshToken), null);
  const old = jwt.sign({ userId: user.id, username: user.username, isAdmin: false }, process.env.JWT_SECRET);
  assert.ok(auth.userForAccessToken(old));
  assert.ok(auth.refreshSession(old));
  assert.equal(getDb().prepare('SELECT session_version FROM users WHERE id = ?').get(user.id).session_version, 0);
});
