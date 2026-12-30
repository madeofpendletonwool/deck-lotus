/**
 * Making sure there is an admin before the server takes requests. Runs at startup, and throws when
 * it can't: a server with no admin and sign-up open is one a stranger could end up running.
 */
import bcrypt from 'bcrypt';
import crypto from 'crypto';
import db from '../db/connection.js';
import { createAdminUser, resetUserPassword, revokeAllKeys } from './authService.js';

// Passwords our own docs have shown. Anyone can try these.
const PUBLISHED = ['changeme123', 'changeme', 'admin123', 'password'];

export async function ensureAdmin(env = process.env, log = console.log) {
  const admins = db.all('SELECT id, username, password_hash FROM users WHERE is_admin = 1 LIMIT 20');
  if (admins.length) {
    log('✓ Admin user exists');
    for (const admin of admins) {
      for (const password of PUBLISHED.slice(0, 2)) {
        if (await bcrypt.compare(password, admin.password_hash)) {
          log(`\n⚠️  '${admin.username}' is an admin and still uses the example password from the docs.`);
          log('   Anyone who can reach this server can sign in with it. Change it in Settings now.\n');
        }
      }
    }
    return;
  }

  log('\n⚠️  No admin user found in database!');
  const username = String(env.ADMIN_USERNAME || 'admin').trim();
  const email = String(env.ADMIN_EMAIL || 'admin@example.com').trim();
  const password = env.ADMIN_PASSWORD;

  if (password) {
    if (PUBLISHED.includes(password.toLowerCase())) {
      throw new Error('ADMIN_PASSWORD is an example from the docs, which anyone can try. Pick your own, or leave it empty to have one made for you.');
    }
    const existing = db.get('SELECT id, username FROM users WHERE username = ? COLLATE NOCASE', [username]);
    if (existing) {
      // Whoever signed up with this name may not be you, so it gets your password, and what they
      // were signed in with stops working
      await resetUserPassword(existing.id, password);
      revokeAllKeys(existing.id);
      db.run('UPDATE users SET is_admin = 1 WHERE id = ?', [existing.id]);
      log(`✓ '${existing.username}' is now an admin, with the ADMIN_PASSWORD you set`);
    } else {
      await createAdminUser(username, email, password);
      log(`✓ Admin user created: ${username}, with the ADMIN_PASSWORD you set`);
    }
    return;
  }

  // Someone may have signed up with the name or email already
  const free = (n, e) => !db.get('SELECT 1 FROM users WHERE username = ? COLLATE NOCASE OR email = ? COLLATE NOCASE', [n, e]);
  let name = username;
  let address = email;
  while (!free(name, address)) {
    const suffix = crypto.randomBytes(3).toString('hex');
    name = `admin_${suffix}`;
    address = `admin-${suffix}@example.com`;
  }
  const generated = crypto.randomBytes(16).toString('hex');
  await createAdminUser(name, address, generated);
  const line = (text) => log(`║  ${text.padEnd(58)}║`);
  log(`╔${'═'.repeat(60)}╗`);
  line('YOUR ADMIN ACCOUNT');
  line(`Username: ${name}`);
  line(`Password: ${generated}`);
  line('Save this now, it is not shown again. You can change it in');
  line('Settings after signing in.');
  log(`╚${'═'.repeat(60)}╝\n`);
}
