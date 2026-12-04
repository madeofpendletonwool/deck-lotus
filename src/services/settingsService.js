import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { dirname } from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Stored alongside backups in the data directory — deliberately file-based (not a DB
// table) so it works regardless of migration state.
const DATA_DIR = process.env.DATA_PATH || path.join(__dirname, '../../data');
const SETTINGS_FILE = path.join(DATA_DIR, 'app-settings.json');

const DEFAULTS = {
  registrationEnabled: true,
  allowPrivateNotificationTargets: false,
};

function readFile() {
  try {
    const raw = fs.readFileSync(SETTINGS_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * Returns all app settings, merged over defaults.
 * An env override (REGISTRATION_ENABLED=false) always wins so a headless/hardened
 * deploy can force registration off without touching the file.
 */
export function getSettings() {
  const settings = { ...DEFAULTS, ...readFile() };
  if (process.env.REGISTRATION_ENABLED !== undefined) {
    settings.registrationEnabled =
      process.env.REGISTRATION_ENABLED.toLowerCase() === 'true';
    settings.registrationLockedByEnv = true;
  }
  // Notification channels may only reach private-network addresses (LAN, localhost) when allowed
  if (process.env.NOTIFY_ALLOW_PRIVATE_TARGETS !== undefined) {
    settings.allowPrivateNotificationTargets = process.env.NOTIFY_ALLOW_PRIVATE_TARGETS.toLowerCase() === 'true';
    settings.allowPrivateNotificationTargetsLockedByEnv = true;
  }
  return settings;
}

export function isRegistrationEnabled() {
  return getSettings().registrationEnabled !== false;
}

/**
 * Merge and persist a partial settings patch. Only known keys are accepted.
 * Ignored when the value is locked by an env var.
 */
export function updateSettings(patch = {}) {
  const current = { ...DEFAULTS, ...readFile() };
  if (typeof patch.registrationEnabled === 'boolean') {
    current.registrationEnabled = patch.registrationEnabled;
  }
  if (typeof patch.allowPrivateNotificationTargets === 'boolean') {
    current.allowPrivateNotificationTargets = patch.allowPrivateNotificationTargets;
  }
  // Canadian Highlander points, pasted from canadianhighlander.ca ("Card Name|points" per line)
  if (typeof patch.canlanderPoints === 'string') {
    current.canlanderPoints = patch.canlanderPoints.slice(0, 50000);
    current.canlanderPointsUpdatedAt = new Date().toISOString();
  }
  // Price history: which printings to keep history for, for how long, and whether to capture daily
  if (patch.priceHistory && typeof patch.priceHistory === 'object') {
    const next = { ...(current.priceHistory || {}) };
    const { scope, retentionDays, dailyCapture, backfilledAt } = patch.priceHistory;
    if (scope === 'all' || scope === 'tracked') next.scope = scope;
    if (Number.isInteger(retentionDays) && retentionDays >= 0 && retentionDays <= 3650) next.retentionDays = retentionDays;
    if (typeof dailyCapture === 'boolean') next.dailyCapture = dailyCapture;
    if (typeof backfilledAt === 'string') next.backfilledAt = backfilledAt;
    current.priceHistory = next;
  }
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(SETTINGS_FILE, JSON.stringify(current, null, 2));
  } catch (err) {
    throw new Error(`Failed to save settings: ${err.message}`);
  }
  return getSettings();
}
