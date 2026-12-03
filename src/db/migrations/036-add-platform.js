/**
 * Platform: per-user notification channels with a delivery log, and read-only API keys.
 *
 *  - notification_channels: where a user's events go. kind is 'ntfy' | 'discord' | 'webhook'.
 *    config is JSON ({ server, topic, token } for ntfy, { url } for the others). secret signs
 *    generic webhooks (HMAC-SHA256). event_types is a JSON array of event types, or ["*"].
 *    After repeated failed deliveries a channel turns itself off and says why in disabled_reason.
 *  - notification_deliveries: the last 50 deliveries per channel, for the delivery log.
 *  - api_keys.scope: 'full' (default, what every existing key keeps) or 'read' (GET only).
 */
export function up(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS notification_channels (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('ntfy', 'discord', 'webhook')),
      config TEXT NOT NULL DEFAULT '{}',
      secret TEXT,
      event_types TEXT NOT NULL DEFAULT '["*"]',
      enabled INTEGER NOT NULL DEFAULT 1,
      consecutive_failures INTEGER NOT NULL DEFAULT 0,
      disabled_reason TEXT,
      disabled_at DATETIME,
      last_delivery_at DATETIME,
      last_status TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_notification_channels_user ON notification_channels(user_id);

    CREATE TABLE IF NOT EXISTS notification_deliveries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      channel_id INTEGER NOT NULL,
      delivery_id TEXT NOT NULL,
      event_type TEXT NOT NULL,
      status TEXT NOT NULL,            -- pending | retrying | ok | failed
      status_code INTEGER,
      attempts INTEGER NOT NULL DEFAULT 0,
      error TEXT,
      is_test INTEGER NOT NULL DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (channel_id) REFERENCES notification_channels(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_notification_deliveries_channel ON notification_deliveries(channel_id, id);

    ALTER TABLE api_keys ADD COLUMN scope TEXT NOT NULL DEFAULT 'full';
  `);
  console.log('✓ Added notification channels, delivery log and API key scopes');
}

export function down(db) {
  db.exec(`
    DROP TABLE IF EXISTS notification_deliveries;
    DROP TABLE IF EXISTS notification_channels;
    ALTER TABLE api_keys DROP COLUMN scope;
  `);
  console.log('✓ Dropped notification channels and API key scopes');
}
