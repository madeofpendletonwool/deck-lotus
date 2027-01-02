import { getDb } from '../db/index.js';
import { releaseExcess, fillDeck } from '../db/ownership.js';
import { eventsForBackup, restoreEvents } from './cubeEventService.js';
import { channelsForBackup, restoreChannels } from './notificationChannelService.js';
import { gamesForBackup, restoreGames } from './playLogService.js';
import { featuresForBackup, restoreFeatures } from './deckIntelService.js';
import { vendorSettingsForBackup, restoreVendorSettings } from './cartSplitService.js';
import { watchForBackup, restoreWatch } from './newCardService.js';
import { sealedForBackup, restoreSealed } from './sealedService.js';
import { exchangeForBackup, restoreExchange } from './exchangeBackup.js';
import { wantsForBackup, restoreWants } from './wantBackup.js';
import { copiesForBackup, restoreLocations, linkRestoredLocations, restoreStack } from './copiesService.js';
import { bracketsForBackup, restoreBrackets } from './bracketService.js';
import { snapshotFeeds, reinstateFeeds } from './phaseFeedService.js';
import { snapshotPlayTokens, reinstatePlayTokens } from './phasePlayService.js';
import { simsForBackup, restoreSims } from './simService.js';
import { restoreTournamentEvents, tournamentEventsForBackup } from './eventService.js';
import { tournamentsForBackup, restoreTournaments } from './tournamentService.js';
import { historyForBackup, restoreHistory } from './tournamentHistoryService.js';
import crypto from 'crypto';
import { MAX_DECKS, MAX_LIST_LINES, cleanDeckSettings } from '../utils/limits.js';
import { parseCurrency } from '../../shared/currency.js';
import { DEFAULT_PRICE_SOURCE, isValidPriceSource } from '../../shared/priceSources.js';
import fs from 'fs';
import path from 'path';
import cron from 'node-cron';
import { fileURLToPath } from 'url';
import { dirname } from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Backup configuration
const DATA_DIR = process.env.DATA_PATH || path.join(__dirname, '../../data');
const BACKUP_DIR = path.join(DATA_DIR, 'backups');

// Ensure backup directory exists
if (!fs.existsSync(BACKUP_DIR)) {
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
}

// Scheduled backup state
let scheduledBackupJob = null;
let backupConfig = {
  enabled: false,
  frequency: 'daily', // daily, 6hours, 12hours, weekly
  retainCount: 10, // Keep last N backups
  lastRun: null,
  lastError: null // shown to admins in Settings
};

/**
 * Create a backup of all user data (users, decks, deck_cards, api_keys)
 * Returns a JSON object with all user data
 */
export function createBackup(userId = null) {
  const db = getDb();

  const backup = {
    // 1.1 adds owned_printings (per-printing quantities with finish) and price_watches;
    // 1.2 adds copy details on owned_printings, storage_locations and copy_settings
    version: '1.2',
    timestamp: new Date().toISOString(),
    data: {}
  };

  // If userId is provided, only backup that user's data
  // Otherwise, backup all users
  const userFilter = userId ? `WHERE id = ${userId}` : '';
  const userIdFilter = userId ? `WHERE user_id = ${userId}` : '';

  // Backup users
  // Your own export has no use for password and key hashes (restoring it ignores them), and it's a
  // file people pass around
  backup.data.users = db.prepare(`
    SELECT id, username, email, ${userId ? '' : 'password_hash, '}is_admin, theme, price_source, created_at, updated_at
    FROM users
    ${userFilter}
  `).all();

  // Get list of user IDs to backup
  const userIds = backup.data.users.map(u => u.id);

  if (userIds.length === 0) {
    return backup; // No users to backup
  }

  const userIdsStr = userIds.join(',');

  // Backup API keys
  backup.data.api_keys = userId ? [] : db.prepare(`
    SELECT id, user_id, key_hash, name, scope, last_used, created_at
    FROM api_keys
    WHERE user_id IN (${userIdsStr})
  `).all();

  // Backup owned cards (with card names for stability across imports)
  backup.data.owned_cards = db.prepare(`
    SELECT oc.id, oc.user_id, oc.quantity, oc.created_at, oc.updated_at,
           c.name as card_name
    FROM owned_cards oc
    JOIN cards c ON oc.card_id = c.id
    WHERE oc.user_id IN (${userIdsStr})
  `).all();

  // Backup owned printings: the per-printing, per-finish collection the app and
  // scanner write to. Printing UUIDs stay stable across MTGJSON re-imports.
  // Copy details (condition, language, location, purchase price) arrive with 031; one row per stack.
  backup.data.owned_printings = db.prepare(`
    SELECT op.user_id, op.quantity, op.finish, op.condition, op.language, op.location_id,
           op.purchase_price, op.purchase_currency, op.acquired_at, op.notes, op.created_at, op.updated_at,
           p.uuid as printing_uuid
    FROM owned_printings op
    JOIN printings p ON op.printing_id = p.id
    WHERE op.user_id IN (${userIdsStr})
  `).all();

  // Storage locations and copy feature settings (location ids are remapped on restore)
  Object.assign(backup.data, copiesForBackup(userIds));

  // Backup price watches (card name is the stable key; card_id is re-resolved on restore)
  backup.data.price_watches = db.prepare(`
    SELECT id, user_id, card_name, max_price, condition, notes, is_active, expires_at,
           last_checked, last_price, last_notified, created_at,
           scryfall_id, image_url, set_code, set_name, rule_type, pct_change, window_days, sealed_uuid, currency
    FROM price_watches
    WHERE user_id IN (${userIdsStr})
  `).all();

  backup.data.want_list = wantsForBackup(userIds);

  // Backup decks
  backup.data.decks = db.prepare(`
    SELECT id, user_id, name, format, description, settings, created_at, updated_at
    FROM decks
    WHERE user_id IN (${userIdsStr})
  `).all();

  // Get deck IDs
  const deckIds = backup.data.decks.map(d => d.id);

  if (deckIds.length > 0) {
    const deckIdsStr = deckIds.join(',');

    // Backup deck_cards with UUIDs (stable across imports)
    backup.data.deck_cards = db.prepare(`
      SELECT dc.id, dc.deck_id, dc.quantity, dc.is_sideboard, dc.is_commander,
             dc.board_type, dc.added_at, dc.tags, dc.color_category, dc.notes, dc.owned_quantity, dc.proxy_quantity, dc.foil_quantity, p.uuid as printing_uuid
      FROM deck_cards dc
      JOIN printings p ON dc.printing_id = p.id
      WHERE dc.deck_id IN (${deckIdsStr})
    `).all();

    // Backup deck shares
    backup.data.deck_shares = db.prepare(`
      SELECT id, deck_id, user_id, share_token, is_active, created_at, expires_at
      FROM deck_shares
      WHERE deck_id IN (${deckIdsStr})
    `).all();

    // Cube history and saved versions use card names, so they survive card data re-imports
    backup.data.deck_changes = db.prepare(`
      SELECT id, deck_id, action, card_name, quantity, board_type, created_at
      FROM deck_changes
      WHERE deck_id IN (${deckIdsStr})
      ORDER BY id
    `).all();
    backup.data.deck_versions = db.prepare(`
      SELECT id, deck_id, name, cards, sideboard, commanders, kind, card_count, last_change_id, printings, created_at
      FROM deck_versions
      WHERE deck_id IN (${deckIdsStr})
      ORDER BY id
    `).all();
  } else {
    backup.data.deck_cards = [];
    backup.data.deck_shares = [];
    backup.data.deck_changes = [];
    backup.data.deck_versions = [];
  }

  // Cube event records (seats hold decks by card name, so they survive re-imports too)
  Object.assign(backup.data, eventsForBackup(deckIds));
  // Play logs (games point at versions by id; restore remaps them)
  Object.assign(backup.data, gamesForBackup(deckIds));
  // Finished deck simulations
  Object.assign(backup.data, simsForBackup(deckIds));
  // Standalone tournaments, and the events that some are drafts of
  backup.data.tournament_events = tournamentEventsForBackup(userIds, { whole: !userId });
  backup.data.tournaments = tournamentsForBackup(userIds, { whole: !userId });
  // Matches played in tournaments that are gone, or, for one person, that are somebody else's
  backup.data.tournament_history = historyForBackup(userIds, { whole: !userId });
  // Per-user feature switches (deck intelligence)
  Object.assign(backup.data, featuresForBackup(userIds));
  // Commander brackets picked by hand (the estimates are a cache, worked out again)
  Object.assign(backup.data, bracketsForBackup(deckIds));

  // Smart shopping: store costs, new-card watch settings, dismissals and muted decks
  backup.data.vendor_settings = vendorSettingsForBackup(userIds);
  Object.assign(backup.data, watchForBackup(userIds, deckIds));
  // Sealed product lots and openings (products by MTGJSON uuid, stable across re-imports)
  Object.assign(backup.data, sealedForBackup(userIds));
  // Loans, sales, trades and exchange settings (stored by printing UUID)
  Object.assign(backup.data, exchangeForBackup(userIds));
  // What collections and decks were worth on past days. Price history itself is reference data
  // anyone can rebuild from MTGJSON, so it stays out of backups.
  backup.data.collection_value_snapshots = db.prepare(`
    SELECT user_id, day, source, value_cents, nonfoil_cents, foil_cents, card_count
    FROM collection_value_snapshots WHERE user_id IN (${userIdsStr})
  `).all();
  backup.data.deck_value_snapshots = deckIds.length ? db.prepare(`
    SELECT deck_id, day, source, value_cents, card_count FROM deck_value_snapshots WHERE deck_id IN (${deckIds.join(',')})
  `).all() : [];

  // phase_feeds and phase_play are left out on purpose: their tokens open a user's decks, or log
  // games on them, for anyone who has them. Restores keep the ones already here (reinstateFeeds).

  // Notification channels (ntfy, Discord, webhooks); the delivery log is not kept
  backup.data.notification_channels = channelsForBackup(userIds);

  return backup;
}

/**
 * Restore user data from a backup JSON object
 * Options:
 * - overwrite: if true, delete existing data before restore (default: false)
 * - userId: if provided, only restore data for this user (requires matching user in backup)
 */
export function restoreBackup(backupData, options = {}) {
  const db = getDb();
  const { overwrite = false, userId = null } = options;

  const results = {
    users: 0,
    api_keys: 0,
    owned_cards: 0,
    owned_printings: 0,
    storage_locations: 0,
    price_watches: 0,
    want_list: 0,
    decks: 0,
    deck_cards: 0,
    deck_shares: 0,
    deck_changes: 0,
    deck_versions: 0,
    cube_events: 0,
    notification_channels: 0,
    deck_games: 0,
    value_snapshots: 0,
    errors: []
  };

  // Validate backup format
  if (!backupData.version || !backupData.data) {
    throw Object.assign(new Error('Invalid backup format'), { statusCode: 400 });
  }

  // If userId is specified, filter backup to only that user
  let usersToRestore = backupData.data.users || [];
  if (userId) {
    usersToRestore = usersToRestore.filter(u => u.id === userId);
    if (usersToRestore.length === 0) {
      throw new Error(`User ${userId} not found in backup`);
    }
  }

  if (!Array.isArray(usersToRestore)) throw Object.assign(new Error('Invalid backup format'), { statusCode: 400 });
  // One person's own export has no passwords in it. Overwriting everyone with it would lock the server.
  if (!userId && overwrite && usersToRestore.some((u) => !u.password_hash)) {
    throw Object.assign(new Error("This is one person's export, not a full backup, so it can't replace everything. Restore it while signed in as them, or without overwriting."), { statusCode: 400 });
  }
  if (userId) {
    const { n } = db.prepare('SELECT COUNT(*) AS n FROM decks WHERE user_id = ?').get(userId);
    if ((backupData.data.decks || []).length + (overwrite ? 0 : n) > MAX_DECKS) {
      throw Object.assign(new Error(`You can have at most ${MAX_DECKS} decks`), { statusCode: 400 });
    }
  }

  // Start transaction
  const restore = db.transaction(() => {
    const before = new Map(userId ? [] : db.prepare('SELECT id, username, password_hash, session_version FROM users').all().map((u) => [u.id, u]));
    const phaseFeeds = overwrite && !userId ? snapshotFeeds() : [];
    const phasePlay = overwrite && !userId ? snapshotPlayTokens() : [];
    // If overwrite is enabled, delete existing data
    if (overwrite && userId) {
      // api_keys are left alone: scoped restores don't bring keys back
      db.prepare('DELETE FROM owned_cards WHERE user_id = ?').run(userId);
      db.prepare('DELETE FROM owned_printings WHERE user_id = ?').run(userId);
      db.prepare('DELETE FROM storage_locations WHERE user_id = ?').run(userId);
      // Backups from before the want list have none to put back, so leave it alone
      if (backupData.data.want_list) db.prepare('DELETE FROM want_list WHERE user_id = ?').run(userId);
      db.prepare('DELETE FROM price_watches WHERE user_id = ?').run(userId);
      db.prepare('DELETE FROM deck_cards WHERE deck_id IN (SELECT id FROM decks WHERE user_id = ?)').run(userId);
      db.prepare('DELETE FROM deck_shares WHERE deck_id IN (SELECT id FROM decks WHERE user_id = ?)').run(userId);
      db.prepare('DELETE FROM deck_changes WHERE deck_id IN (SELECT id FROM decks WHERE user_id = ?)').run(userId);
      db.prepare('DELETE FROM deck_versions WHERE deck_id IN (SELECT id FROM decks WHERE user_id = ?)').run(userId);
      db.prepare('DELETE FROM decks WHERE user_id = ?').run(userId);
      // The user row itself is never touched by a scoped restore
    } else if (overwrite && !userId) {
      db.prepare('DELETE FROM deck_cards').run();
      db.prepare('DELETE FROM deck_shares').run();
      db.prepare('DELETE FROM deck_changes').run();
      db.prepare('DELETE FROM deck_versions').run();
      db.prepare('DELETE FROM decks').run();
      db.prepare('DELETE FROM api_keys').run();
      db.prepare('DELETE FROM owned_cards').run();
      db.prepare('DELETE FROM owned_printings').run();
      db.prepare('DELETE FROM storage_locations').run();
      db.prepare('DELETE FROM users').run();
    }

    // Restore users. This must update in place, not INSERT OR REPLACE: REPLACE deletes
    // the old row first, and with foreign keys on that cascades away every deck, owned
    // card, price watch and API key the user has that isn't in the backup. It would also
    // delete a different user whose username or email collides.
    const insertUser = db.prepare(`
      INSERT INTO users (id, username, email, password_hash, is_admin, theme, price_source, created_at, updated_at, session_version)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        session_version = excluded.session_version,
        username = excluded.username,
        email = excluded.email,
        password_hash = excluded.password_hash,
        is_admin = excluded.is_admin,
        theme = excluded.theme,
        price_source = excluded.price_source,
        created_at = excluded.created_at,
        updated_at = excluded.updated_at
    `);

    // A scoped (non-admin) restore never writes the users table: the caller
    // already exists, and taking is_admin/password_hash from an uploaded file
    // would let anyone promote themselves or change their credentials.
    for (const user of userId ? [] : usersToRestore) {
      try {
        const was = before.get(user.id);
        if (!user.password_hash) {
          // From their own export: their data comes back below, and the account stays as it is
          if (!was) throw new Error("this export has no password for them. Create the account first, then restore it signed in as them.");
          continue;
        }
        // Ids are handed out again on a rebuilt server, so a session from before could belong to
        // someone else. Only an account that is exactly as it was keeps its sessions.
        const same = was && was.username === user.username && was.password_hash === user.password_hash;
        insertUser.run(
          user.id,
          user.username,
          user.email,
          user.password_hash,
          user.is_admin || 0,
          user.theme ?? null,
          user.price_source ?? null,
          user.created_at,
          user.updated_at,
          same ? was.session_version : crypto.randomInt(1, 2 ** 31)
        );
        results.users++;
      } catch (e) {
        results.errors.push(`User ${user.username}: ${e.message}`);
      }
    }

    reinstateFeeds(phaseFeeds);
    reinstatePlayTokens(phasePlay);

    const restoredUserIds = usersToRestore.map(u => u.id);

    // Restore API keys (admin restores only: an uploaded key_hash must not become a credential)
    const apiKeys = userId ? [] : (backupData.data.api_keys || []).filter(k =>
      restoredUserIds.includes(k.user_id)
    );

    const insertApiKey = db.prepare(`
      INSERT OR REPLACE INTO api_keys (id, user_id, key_hash, name, last_used, created_at, scope)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);

    for (const key of apiKeys) {
      try {
        insertApiKey.run(
          key.id,
          key.user_id,
          key.key_hash,
          key.name,
          key.last_used,
          key.created_at,
          key.scope === 'read' ? 'read' : 'full'
        );
        results.api_keys++;
      } catch (e) {
        results.errors.push(`API key ${key.name}: ${e.message}`);
      }
    }

    // Restore owned cards (using card names to find current card_ids)
    const ownedCards = (backupData.data.owned_cards || []).filter(oc =>
      restoredUserIds.includes(oc.user_id)
    );

    const getCardId = db.prepare(`
      SELECT id FROM cards WHERE name = ? LIMIT 1
    `);

    const insertOwnedCard = db.prepare(`
      INSERT OR REPLACE INTO owned_cards (user_id, card_id, quantity, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?)
    `);

    for (const ownedCard of ownedCards) {
      try {
        const card = getCardId.get(ownedCard.card_name);
        if (card) {
          insertOwnedCard.run(
            userId || ownedCard.user_id,
            card.id,
            ownedCard.quantity,
            ownedCard.created_at,
            ownedCard.updated_at
          );
          results.owned_cards++;
        } else {
          results.errors.push(`Card "${ownedCard.card_name}" not found in database`);
        }
      } catch (e) {
        results.errors.push(`Owned card ${ownedCard.card_name}: ${e.message}`);
      }
    }

    // Restore owned printings (using UUIDs to find current printing_ids).
    // Backups from before 1.1 don't have them; their owned_cards still restore above.
    const ownedPrintings = (backupData.data.owned_printings || []).filter(op =>
      restoredUserIds.includes(op.user_id)
    );

    const getOwnedPrinting = db.prepare(`
      SELECT id, card_id FROM printings WHERE uuid = ? LIMIT 1
    `);

    // Locations first, so restored stacks can point at them (backup id -> id here)
    const locationIdMap = restoreLocations(backupData.data, restoredUserIds, (uid) => userId || uid, results.errors);
    results.storage_locations = locationIdMap.size;
    const restoredStacks = new Set();

    // owned_cards is the card-level "do I own this" flag other queries still read
    const markCardOwned = db.prepare(`
      INSERT OR IGNORE INTO owned_cards (user_id, card_id, quantity) VALUES (?, ?, 1)
    `);

    for (const owned of ownedPrintings) {
      try {
        const printing = getOwnedPrinting.get(owned.printing_uuid);
        const quantity = Number(owned.quantity);
        if (!printing) {
          results.errors.push(`Owned printing UUID ${owned.printing_uuid} not found in database`);
          continue;
        }
        if (!Number.isInteger(quantity) || quantity < 1) {
          results.errors.push(`Owned printing ${owned.printing_uuid}: invalid quantity ${owned.quantity}`);
          continue;
        }
        const targetUserId = userId || owned.user_id;
        // A restored row sets the quantity of its stack rather than adding to it, matching how
        // the other tables are restored with INSERT OR REPLACE
        restoreStack(targetUserId, printing.id, { ...owned, quantity }, locationIdMap, restoredStacks);
        markCardOwned.run(targetUserId, printing.card_id);
        results.owned_printings++;
      } catch (e) {
        results.errors.push(`Owned printing ${owned.printing_uuid}: ${e.message}`);
      }
    }

    // Restore price watches. Scoped restores get fresh ids, like decks.
    const priceWatches = (backupData.data.price_watches || []).filter(w =>
      restoredUserIds.includes(w.user_id)
    );

    const getCardIdByName = db.prepare(`SELECT id FROM cards WHERE name = ? LIMIT 1`);
    const watchColumns = `user_id, card_name, max_price, condition, notes, is_active, expires_at,
      last_checked, last_price, last_notified, created_at, card_id, scryfall_id, image_url, set_code, set_name,
      rule_type, pct_change, window_days, sealed_uuid, currency`;
    const insertWatch = db.prepare(`
      INSERT INTO price_watches (id, ${watchColumns})
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, datetime('now')), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        user_id = excluded.user_id, card_name = excluded.card_name, max_price = excluded.max_price,
        condition = excluded.condition, notes = excluded.notes, is_active = excluded.is_active,
        expires_at = excluded.expires_at, last_checked = excluded.last_checked,
        last_price = excluded.last_price, last_notified = excluded.last_notified,
        created_at = excluded.created_at, card_id = excluded.card_id, scryfall_id = excluded.scryfall_id,
        image_url = excluded.image_url, set_code = excluded.set_code, set_name = excluded.set_name,
        rule_type = excluded.rule_type, pct_change = excluded.pct_change, window_days = excluded.window_days,
        sealed_uuid = excluded.sealed_uuid, currency = excluded.currency
    `);
    const insertScopedWatch = db.prepare(`
      INSERT INTO price_watches (${watchColumns})
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, datetime('now')), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    // Backup watch id -> watch id here, so restored wants find their alerts
    const watchIdMap = new Map();

    for (const watch of priceWatches) {
      try {
        const values = [
          userId || watch.user_id,
          String(watch.card_name).slice(0, 200),
          Number(watch.max_price) || null,
          String(watch.condition || 'nm').slice(0, 20),
          watch.notes == null ? null : String(watch.notes).slice(0, 1000),
          watch.is_active === 0 || watch.is_active === false ? 0 : 1,
          watch.expires_at ?? null,
          watch.last_checked ?? null,
          Number(watch.last_price) || null,
          watch.last_notified ?? null,
          watch.created_at ?? null,
          getCardIdByName.get(watch.card_name)?.id ?? null,
          watch.scryfall_id ?? null,
          /^https:\/\//.test(watch.image_url) ? String(watch.image_url).slice(0, 500) : null,
          watch.set_code ?? null,
          watch.set_name ?? null,
          ['price', 'pct', 'new_low'].includes(watch.rule_type) ? watch.rule_type : 'price',
          Number(watch.pct_change) || null,
          Number(watch.window_days) || null,
          watch.sealed_uuid == null ? null : String(watch.sealed_uuid).slice(0, 100),
          parseCurrency(watch.currency)
        ];
        if (userId) {
          watchIdMap.set(watch.id, Number(insertScopedWatch.run(...values).lastInsertRowid));
        } else {
          insertWatch.run(watch.id, ...values);
          watchIdMap.set(watch.id, watch.id);
        }
        results.price_watches++;
      } catch (e) {
        results.errors.push(`Price watch ${watch.card_name}: ${e.message}`);
      }
    }

    results.want_list = restoreWants(backupData.data, { userId, restoredUserIds, watchIdMap }, results.errors);

    // Restore decks
    const decks = (backupData.data.decks || []).filter(d =>
      restoredUserIds.includes(d.user_id)
    );

    // Update in place for the same reason as users: REPLACE would cascade away the
    // deck's change history and any cards added since the backup
    const insertDeck = db.prepare(`
      INSERT INTO decks (id, user_id, name, format, description, settings, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        user_id = excluded.user_id,
        name = excluded.name,
        format = excluded.format,
        description = excluded.description,
        settings = excluded.settings,
        created_at = excluded.created_at,
        updated_at = excluded.updated_at
    `);

    // Scoped restores get fresh deck ids so a crafted file can't REPLACE another user's deck
    const insertScopedDeck = db.prepare(`
      INSERT INTO decks (user_id, name, format, description, settings, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);

    const cleanSettings = (raw) => {
      try {
        const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? JSON.stringify(cleanDeckSettings(parsed)) : null;
      } catch {
        return null;
      }
    };

    // Backup deck id -> deck id in this database
    const deckIdMap = new Map();

    for (const deck of decks) {
      try {
        if (userId) {
          const info = insertScopedDeck.run(
            userId,
            deck.name,
            deck.format,
            deck.description,
            cleanSettings(deck.settings),
            deck.created_at,
            deck.updated_at
          );
          deckIdMap.set(deck.id, Number(info.lastInsertRowid));
        } else {
          insertDeck.run(
            deck.id,
            deck.user_id,
            deck.name,
            deck.format,
            deck.description,
            cleanSettings(deck.settings),
            deck.created_at,
            deck.updated_at
          );
          deckIdMap.set(deck.id, deck.id);
        }
        results.decks++;
      } catch (e) {
        results.errors.push(`Deck ${deck.name}: ${e.message}`);
      }
    }

    const restoredDeckIds = [...deckIdMap.keys()];
    linkRestoredLocations(backupData.data, locationIdMap, deckIdMap);

    // Restore deck_cards (using UUIDs to find current printing_ids)
    const deckCards = (backupData.data.deck_cards || []).filter(dc =>
      restoredDeckIds.includes(dc.deck_id)
    );

    const getPrintingId = db.prepare(`
      SELECT id FROM printings WHERE uuid = ? LIMIT 1
    `);

    const insertDeckCard = db.prepare(`
      INSERT OR REPLACE INTO deck_cards (deck_id, printing_id, quantity, is_sideboard, is_commander, board_type, added_at, tags, color_category, notes, owned_quantity, proxy_quantity, foil_quantity)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    // Backups from before per-deck ownership don't say which deck holds which copies
    const legacyDeckCards = deckCards.length > 0 && deckCards.every((dc) => dc.owned_quantity === undefined);

    const rowsIn = new Map();
    for (const deckCard of deckCards) {
      try {
        const rows = (rowsIn.get(deckCard.deck_id) || 0) + 1;
        rowsIn.set(deckCard.deck_id, rows);
        if (rows > MAX_LIST_LINES) {
          if (rows === MAX_LIST_LINES + 1) results.errors.push(`A deck keeps at most ${MAX_LIST_LINES} different cards; the rest were left out`);
          continue;
        }
        const printing = getPrintingId.get(deckCard.printing_uuid);
        if (printing) {
          insertDeckCard.run(
            deckIdMap.get(deckCard.deck_id),
            printing.id,
            deckCard.quantity,
            deckCard.is_sideboard,
            deckCard.is_commander,
            deckCard.board_type || 'mainboard',
            deckCard.added_at,
            deckCard.tags ?? null,
            deckCard.color_category ?? null,
            deckCard.notes ?? null,
            Number(deckCard.owned_quantity) || 0,
            Number(deckCard.proxy_quantity) || 0,
            Number(deckCard.foil_quantity) || 0
          );
          results.deck_cards++;
        } else {
          results.errors.push(`Printing UUID ${deckCard.printing_uuid} not found in database`);
        }
      } catch (e) {
        results.errors.push(`Deck card: ${e.message}`);
      }
    }

    // Restore cube history and versions. A deck restored over itself already has its own
    // history rows, so only decks that arrived empty of them get the backup's.
    const hasChanges = db.prepare('SELECT 1 FROM deck_changes WHERE deck_id = ? LIMIT 1');
    const hasVersions = db.prepare('SELECT 1 FROM deck_versions WHERE deck_id = ? LIMIT 1');
    const insertChange = db.prepare(`
      INSERT INTO deck_changes (deck_id, action, card_name, quantity, board_type, created_at)
      VALUES (?, ?, ?, ?, ?, COALESCE(?, CURRENT_TIMESTAMP))
    `);
    const insertVersion = db.prepare(`
      INSERT INTO deck_versions (deck_id, name, cards, sideboard, commanders, kind, card_count, last_change_id, printings, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, CURRENT_TIMESTAMP))
    `);
    // Backup version id -> version id here, so restored games point at the right list
    const versionIdMap = new Map();
    const sameVersion = db.prepare('SELECT id FROM deck_versions WHERE deck_id = ? AND name = ? AND created_at = ? LIMIT 1');
    const jsonListOrNull = (v) => {
      if (v == null) return null;
      const text = typeof v === 'string' ? v : JSON.stringify(v);
      return Array.isArray(JSON.parse(text)) ? text : null;
    };
    const skipChanges = new Set(restoredDeckIds.filter((id) => hasChanges.get(deckIdMap.get(id))));
    const skipVersions = new Set(restoredDeckIds.filter((id) => hasVersions.get(deckIdMap.get(id))));
    // Versions point at history rows by id, and restored rows get new ids: deck -> [[old, highest new so far]]
    const changeIds = new Map();
    for (const change of backupData.data.deck_changes || []) {
      if (!deckIdMap.has(change.deck_id) || skipChanges.has(change.deck_id)) continue;
      if (!['add', 'remove'].includes(change.action) || !change.card_name) continue;
      try {
        const info = insertChange.run(deckIdMap.get(change.deck_id), change.action, String(change.card_name), Number(change.quantity) || 1, change.board_type || 'mainboard', change.created_at ?? null);
        if (change.id != null) {
          if (!changeIds.has(change.deck_id)) changeIds.set(change.deck_id, []);
          changeIds.get(change.deck_id).push([Number(change.id), Number(info.lastInsertRowid)]);
        }
        results.deck_changes++;
      } catch (e) {
        results.errors.push(`Deck change: ${e.message}`);
      }
    }
    for (const list of changeIds.values()) {
      list.sort((a, b) => a[0] - b[0]);
      for (let i = 1; i < list.length; i++) list[i][1] = Math.max(list[i][1], list[i - 1][1]);
    }
    /** The newest restored row at or before an old id, or 0. */
    const lastChangeBefore = (deckId, oldId) => {
      const list = changeIds.get(deckId) || [];
      let lo = 0;
      let hi = list.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (list[mid][0] <= oldId) lo = mid + 1;
        else hi = mid;
      }
      return lo ? list[lo - 1][1] : 0;
    };
    for (const version of backupData.data.deck_versions || []) {
      if (!deckIdMap.has(version.deck_id)) continue;
      if (skipVersions.has(version.deck_id)) {
        // The deck kept its own versions: games can still find the same one by name and time
        const existing = version.id != null && sameVersion.get(deckIdMap.get(version.deck_id), String(version.name || ''), version.created_at ?? '');
        if (existing) versionIdMap.set(version.id, existing.id);
        continue;
      }
      try {
        const cards = typeof version.cards === 'string' ? version.cards : JSON.stringify(version.cards || []);
        if (!Array.isArray(JSON.parse(cards))) throw new Error('cards must be a list');
        // The newest restored row at or before the old marker; without one, fall back to the time
        const lastChange = version.last_change_id != null ? lastChangeBefore(version.deck_id, version.last_change_id) : null;
        const kind = ['manual', 'auto', 'restore', 'package'].includes(version.kind) ? version.kind : 'manual';
        const info = insertVersion.run(deckIdMap.get(version.deck_id), String(version.name || 'Version').slice(0, 80), cards,
          jsonListOrNull(version.sideboard), jsonListOrNull(version.commanders), kind, Number(version.card_count) || 0, lastChange,
          // Printings by uuid (backups from before 040 have none: those restore by name)
          jsonListOrNull(version.printings), version.created_at ?? null);
        if (version.id != null) versionIdMap.set(version.id, Number(info.lastInsertRowid));
        results.deck_versions++;
      } catch (e) {
        results.errors.push(`Deck version: ${e.message}`);
      }
    }

    // Restore cube event records for decks that came back without their own
    const cubeEvents = { events: new Map(), seats: new Map() };
    results.cube_events = restoreEvents(backupData.data, deckIdMap, results.errors, cubeEvents);
    results.deck_games = restoreGames(backupData.data, deckIdMap, versionIdMap, results.errors);
    results.deck_sims = restoreSims(backupData.data, deckIdMap, versionIdMap, results.errors);

    const { restored, events } = restoreTournamentEvents(backupData.data.tournament_events, { userId, restoredUserIds, deckIdMap }, results.errors);
    results.tournament_events = restored;
    results.tournaments = restoreTournaments(backupData.data.tournaments, { userId, restoredUserIds, deckIdMap, events, cubeEvents }, results.errors);
    results.tournament_history = restoreHistory(backupData.data.tournament_history, { userId, restoredUserIds, deckIdMap }, results.errors);

    // Feature switches, for the users this restore brought back (upserts, never deletes)
    results.user_features = restoreFeatures(backupData.data, restoredUserIds, results.errors);
    // Hand-picked Commander brackets for the decks that came back (sets picks, never clears them)
    results.deck_brackets = restoreBrackets(backupData.data, deckIdMap, results.errors);
    // Smart shopping settings (adds and updates, never deletes)
    results.vendor_settings = restoreVendorSettings(backupData.data.vendor_settings, { userId, restoredUserIds }, results.errors);
    results.new_card_watch = restoreWatch(backupData.data, { userId, restoredUserIds, deckIdMap }, results.errors);
    // Sealed lots and openings merge in; nothing already there is deleted
    Object.assign(results, restoreSealed(backupData.data, { restoredUserIds, userId, deckIdMap }, results.errors));
    // Value snapshots: rows already there win, so a restore only fills in days that are missing
    const snapSource = (snap) => (isValidPriceSource(snap.source) ? snap.source : DEFAULT_PRICE_SOURCE);
    const insertCollectionSnap = db.prepare(`
      INSERT INTO collection_value_snapshots (user_id, day, source, value_cents, nonfoil_cents, foil_cents, card_count)
      VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(user_id, source, day) DO NOTHING
    `);
    for (const snap of backupData.data.collection_value_snapshots || []) {
      if (!restoredUserIds.includes(snap.user_id) || !Number.isInteger(snap.day)) continue;
      try {
        results.value_snapshots += insertCollectionSnap.run(userId || snap.user_id, snap.day, snapSource(snap), Number(snap.value_cents) || 0,
          Number(snap.nonfoil_cents) || 0, Number(snap.foil_cents) || 0, Number(snap.card_count) || 0).changes;
      } catch (e) {
        results.errors.push(`Value snapshot: ${e.message}`);
      }
    }
    const insertDeckSnap = db.prepare(`
      INSERT INTO deck_value_snapshots (deck_id, day, source, value_cents, card_count)
      VALUES (?, ?, ?, ?, ?) ON CONFLICT(deck_id, source, day) DO NOTHING
    `);
    for (const snap of backupData.data.deck_value_snapshots || []) {
      if (!deckIdMap.has(snap.deck_id) || !Number.isInteger(snap.day)) continue;
      try {
        results.value_snapshots += insertDeckSnap.run(deckIdMap.get(snap.deck_id), snap.day, snapSource(snap), Number(snap.value_cents) || 0, Number(snap.card_count) || 0).changes;
      } catch (e) {
        results.errors.push(`Deck value snapshot: ${e.message}`);
      }
    }

    // Notification channels are only ever added, never replaced
    results.notification_channels = restoreChannels(backupData.data.notification_channels, { restoredUserIds, scopedUserId: userId }, results.errors);

    // Restore deck shares (admin restores only: an uploaded share_token could clobber someone else's link)
    const deckShares = userId ? [] : (backupData.data.deck_shares || []).filter(ds =>
      restoredDeckIds.includes(ds.deck_id)
    );

    const insertDeckShare = db.prepare(`
      INSERT OR REPLACE INTO deck_shares (id, deck_id, user_id, share_token, is_active, created_at, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);

    for (const share of deckShares) {
      try {
        insertDeckShare.run(
          share.id,
          share.deck_id,
          share.user_id,
          share.share_token,
          share.is_active,
          share.created_at,
          share.expires_at
        );
        results.deck_shares++;
      } catch (e) {
        results.errors.push(`Deck share: ${e.message}`);
      }
    }

    // Loans first: copies out on loan aren't available to decks, so they matter to the step below
    results.exchange = restoreExchange(backupData.data, { userId, restoredUserIds, deckIdMap }, results.errors);

    // Keep each card's copies in decks within what the collection holds, and hand copies out
    // oldest deck first when the backup predates per-deck ownership
    const deckOwner = db.prepare(`SELECT user_id FROM decks WHERE id = ?`);
    const restoredUsers = new Set(restoredDeckIds.map((id) => deckOwner.get(deckIdMap.get(id))?.user_id).filter((u) => u != null));
    for (const uid of restoredUsers) {
      releaseExcess(db, uid);
      if (legacyDeckCards) {
        const decks = db.prepare(`SELECT id FROM decks WHERE user_id = ? ORDER BY created_at, id`).all(uid);
        for (const d of decks) fillDeck(db, uid, d.id);
      }
    }
  });

  restore();
  return results;
}

/**
 * Export backup to a file
 */
export function exportBackupToFile(backupData, filePath) {
  // Password hashes and tokens are in here: for the server's own account only
  fs.writeFileSync(filePath, JSON.stringify(backupData, null, 2), { encoding: 'utf8', mode: 0o600 });
}

/**
 * Import backup from a file
 */
export function importBackupFromFile(filePath) {
  const data = fs.readFileSync(filePath, 'utf8');
  return JSON.parse(data);
}

/**
 * Create and save a backup to the backups directory
 */
export function createScheduledBackup() {
  const backup = createBackup(); // Backup all users
  const timestamp = new Date().toISOString().split('T')[0]; // YYYY-MM-DD
  const filename = `scheduled-backup-${timestamp}-${Date.now()}.json`;
  const filepath = path.join(BACKUP_DIR, filename);

  exportBackupToFile(backup, filepath);
  backupConfig.lastRun = new Date().toISOString();
  backupConfig.lastError = null;

  console.log(`✓ Scheduled backup created: ${filename}`);

  // Clean up old backups based on retention policy
  cleanupOldBackups();

  return { filename, filepath, timestamp: backup.timestamp };
}

/**
 * Clean up old backups, keeping only the most recent N backups
 */
export function cleanupOldBackups() {
  try {
    const files = fs.readdirSync(BACKUP_DIR)
      .filter(f => f.startsWith('scheduled-backup-') && f.endsWith('.json'))
      .map(f => ({
        name: f,
        path: path.join(BACKUP_DIR, f),
        mtime: fs.statSync(path.join(BACKUP_DIR, f)).mtime.getTime()
      }))
      .sort((a, b) => b.mtime - a.mtime); // Sort by modified time, newest first

    const toDelete = files.slice(backupConfig.retainCount);

    toDelete.forEach(file => {
      fs.unlinkSync(file.path);
      console.log(`  🗑️  Deleted old backup: ${file.name}`);
    });

    if (toDelete.length > 0) {
      console.log(`✓ Cleaned up ${toDelete.length} old backup(s), kept ${Math.min(files.length, backupConfig.retainCount)}`);
    }
  } catch (error) {
    console.error('Error cleaning up old backups:', error.message);
  }
}

/**
 * Get list of available backup files
 */
export function listBackups() {
  try {
    const files = fs.readdirSync(BACKUP_DIR)
      .filter(f => f.endsWith('.json'))
      .map(f => {
        const filepath = path.join(BACKUP_DIR, f);
        const stats = fs.statSync(filepath);
        return {
          filename: f,
          size: stats.size,
          created: stats.mtime.toISOString(),
          type: f.startsWith('scheduled-backup-') ? 'scheduled' :
                f.startsWith('pre-sync-safety') ? 'pre-sync' : 'manual'
        };
      })
      .sort((a, b) => new Date(b.created) - new Date(a.created)); // Newest first

    return files;
  } catch (error) {
    console.error('Error listing backups:', error.message);
    return [];
  }
}

/**
 * Resolve a backup filename to a path inside BACKUP_DIR.
 * Only plain `*.json` names are accepted, so `../` and absolute paths can't escape.
 */
function resolveBackupPath(filename) {
  if (typeof filename !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]*\.json$/.test(filename)) {
    throw new Error('Invalid backup filename');
  }
  const filepath = path.resolve(BACKUP_DIR, filename);
  if (path.dirname(filepath) !== path.resolve(BACKUP_DIR)) {
    throw new Error('Invalid backup filename');
  }
  return filepath;
}

/**
 * Load a backup file by filename
 */
export function loadBackupFile(filename) {
  const filepath = resolveBackupPath(filename);
  if (!fs.existsSync(filepath)) {
    throw new Error(`Backup file not found: ${filename}`);
  }
  return importBackupFromFile(filepath);
}

/**
 * Delete a backup file
 */
export function deleteBackupFile(filename) {
  const filepath = resolveBackupPath(filename);
  if (!fs.existsSync(filepath)) {
    throw new Error(`Backup file not found: ${filename}`);
  }
  fs.unlinkSync(filepath);
  console.log(`✓ Deleted backup: ${filename}`);
  return { success: true };
}

/**
 * Configure scheduled backups
 */
export function configureScheduledBackups(config) {
  const { enabled, frequency, retainCount } = config;

  if (enabled !== undefined) backupConfig.enabled = enabled === true;
  if (['6hours', '12hours', 'daily', 'weekly'].includes(frequency)) backupConfig.frequency = frequency;
  const keep = Number(retainCount);
  if (retainCount !== undefined && Number.isInteger(keep) && keep >= 1 && keep <= 1000) backupConfig.retainCount = keep;

  // Stop existing job if any
  if (scheduledBackupJob) {
    scheduledBackupJob.destroy();
    scheduledBackupJob = null;
  }

  // Start new job if enabled
  if (backupConfig.enabled) {
    let cronExpression;

    switch (backupConfig.frequency) {
      case '6hours':
        cronExpression = '0 */6 * * *'; // Every 6 hours
        break;
      case '12hours':
        cronExpression = '0 */12 * * *'; // Every 12 hours
        break;
      case 'daily':
        cronExpression = '0 2 * * *'; // Every day at 2 AM
        break;
      case 'weekly':
        cronExpression = '0 2 * * 0'; // Every Sunday at 2 AM
        break;
      default:
        cronExpression = '0 2 * * *'; // Default to daily
    }

    scheduledBackupJob = cron.schedule(cronExpression, () => {
      console.log(`\n⏰ Running scheduled backup (${backupConfig.frequency})...`);
      try {
        createScheduledBackup();
      } catch (error) {
        console.error('Scheduled backup failed:', error.message);
        backupConfig.lastError = `${new Date().toISOString()}: ${error.message}`;
      }
    });

    console.log(`✓ Scheduled backups enabled: ${backupConfig.frequency} (keeping last ${backupConfig.retainCount})`);
  } else {
    console.log('✓ Scheduled backups disabled');
  }

  return backupConfig;
}

/**
 * Get current backup configuration
 */
export function getBackupConfig() {
  return { ...backupConfig };
}
