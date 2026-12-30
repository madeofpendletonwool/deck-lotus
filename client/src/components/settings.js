import api from '../services/api.js';
import { showLoading, hideLoading, showModal, showToast, confirmDialog } from '../utils/ui.js';
import { setupSyncPanel, loadSyncStatus } from './syncPanel.js';
import { setupPriceHistoryAdmin, loadPriceHistoryAdmin } from './priceHistoryAdmin.js';
import { loadPrivateTargetsToggle } from './notifications.js';
import { setupThemePicker } from './themePicker.js';
import { openApiKeyDialog, renderApiKeyList } from './apiDocs.js';
import { setupMcpSettings } from './mcpSettings.js';

function setupPasswordForm() {
  const form = document.getElementById('password-form');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const { current, next, again } = Object.fromEntries(new FormData(form));
    if (next !== again) {
      showToast("The new passwords don't match", 'error');
      return;
    }
    const button = form.querySelector('button');
    button.disabled = true;
    try {
      await api.changePassword(current, next);
      form.reset();
      showToast('Password changed. Other devices are signed out.', 'success');
    } catch (error) {
      showToast(error.message, 'error');
    } finally {
      button.disabled = false;
    }
  });
}

export function setupSettings() {
  setupThemePicker();
  setupMcpSettings();
  setupPasswordForm();
  api.getAuthConfig()
    .then(({ version }) => { document.getElementById('app-version').textContent = version ? `Deck Lotus ${version}` : ''; })
    .catch(() => {});

  const generateApiKeyBtn = document.getElementById('generate-api-key-btn');
  const refreshDbBtn = document.getElementById('refresh-db-btn');
  const backupDataBtn = document.getElementById('backup-data-btn');
  const restoreDataBtn = document.getElementById('restore-data-btn');
  const restoreFileInput = document.getElementById('restore-file-input');
  const createBackupNowBtn = document.getElementById('create-backup-now-btn');
  const saveBackupConfigBtn = document.getElementById('save-backup-config-btn');
  const refreshBackupsBtn = document.getElementById('refresh-backups-btn');

  // Backup data
  backupDataBtn.addEventListener('click', async () => {
    try {
      showLoading();
      const backup = await api.createBackup();
      hideLoading();

      // Create a download link
      const dataStr = JSON.stringify(backup, null, 2);
      const dataBlob = new Blob([dataStr], { type: 'application/json' });
      const url = URL.createObjectURL(dataBlob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `deck-lotus-backup-${new Date().toISOString().split('T')[0]}.json`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);

      showToast('Backup created successfully!', 'success');
    } catch (error) {
      hideLoading();
      showToast('Failed to create backup: ' + error.message, 'error');
    }
  });

  // Restore data
  restoreDataBtn.addEventListener('click', () => {
    restoreFileInput.click();
  });

  restoreFileInput.addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;

    if (!file.name.endsWith('.json')) {
      showToast('Please select a valid JSON backup file', 'error');
      return;
    }

    const overwrite = await confirmDialog({
      title: 'Restore backup',
      message: 'Overwrite replaces all current data with the backup. Merge keeps your existing data and adds the backup (may create duplicates).',
      confirmText: 'Overwrite',
      cancelText: 'Merge',
      danger: true,
    });

    try {
      showLoading();
      const reader = new FileReader();
      reader.onload = async (event) => {
        try {
          const backup = JSON.parse(event.target.result);
          const result = await api.restoreBackup(backup, overwrite);
          hideLoading();

          showModal('Backup Restored', `
            <p>Successfully restored backup!</p>
            <ul style="text-align: left; margin: 1rem 0;">
              <li>Users: ${result.results.users}</li>
              <li>Owned Cards: ${result.results.owned_cards || 0}</li>
              <li>Owned Printings: ${result.results.owned_printings || 0}</li>
              <li>Price Watches: ${result.results.price_watches || 0}</li>
              <li>Decks: ${result.results.decks}</li>
              <li>Deck Cards: ${result.results.deck_cards}</li>
              <li>API Keys: ${result.results.api_keys}</li>
              <li>Deck Shares: ${result.results.deck_shares}</li>
            </ul>
            ${result.results.errors.length > 0 ? `
              <p style="color: var(--danger); margin-top: 1rem;">Errors: ${result.results.errors.length}</p>
              <details style="margin-top: 0.5rem;">
                <summary>Show errors</summary>
                <pre style="font-size: 0.75rem; max-height: 200px; overflow-y: auto;">${result.results.errors.join('\n')}</pre>
              </details>
            ` : ''}
            <p style="margin-top: 1rem;">Refreshing page...</p>
          `);

          // Refresh the page after 2 seconds
          setTimeout(() => {
            window.location.reload();
          }, 2000);
        } catch (error) {
          hideLoading();
          showToast('Invalid backup file: ' + error.message, 'error');
        }
      };
      reader.readAsText(file);
    } catch (error) {
      hideLoading();
      showToast('Failed to restore backup: ' + error.message, 'error');
    } finally {
      // Clear the file input so the same file can be selected again
      restoreFileInput.value = '';
    }
  });

  // Name and scope are picked in a dialog; the new key is shown once
  generateApiKeyBtn.addEventListener('click', () => openApiKeyDialog(loadApiKeys));

  setupSyncPanel(refreshDbBtn);
  setupPriceHistoryAdmin();

  // Create backup now
  createBackupNowBtn.addEventListener('click', async () => {
    try {
      showLoading();
      const result = await api.createBackupNow();
      hideLoading();
      showToast(`Backup created: ${result.filename}`, 'success');
      await loadBackups();
      await loadBackupConfig();
    } catch (error) {
      hideLoading();
      showToast('Failed to create backup: ' + error.message, 'error');
    }
  });

  // Save backup configuration
  saveBackupConfigBtn.addEventListener('click', async () => {
    try {
      const enabled = document.getElementById('backup-schedule-enabled').checked;
      const frequency = document.getElementById('backup-frequency').value;
      const retainCount = parseInt(document.getElementById('backup-retain-count').value);

      if (retainCount < 1 || retainCount > 100) {
        showToast('Retain count must be between 1 and 100', 'error');
        return;
      }

      showLoading();
      const config = await api.saveBackupConfig({ enabled, frequency, retainCount });
      hideLoading();

      showToast('Backup schedule saved successfully!', 'success');
      await loadBackupConfig();
    } catch (error) {
      hideLoading();
      showToast('Failed to save backup config: ' + error.message, 'error');
    }
  });

  // Refresh backups list
  refreshBackupsBtn.addEventListener('click', async () => {
    await loadBackups();
  });

  // Price check schedule
  const priceSchedulePreset = document.getElementById('price-schedule-preset');
  const priceScheduleCustomWrap = document.getElementById('price-schedule-custom-wrap');
  const priceScheduleCustom = document.getElementById('price-schedule-custom');

  priceSchedulePreset.addEventListener('change', () => {
    priceScheduleCustomWrap.style.display = priceSchedulePreset.value === 'custom' ? '' : 'none';
  });

  document.getElementById('save-price-schedule-btn').addEventListener('click', async () => {
    const schedule = priceSchedulePreset.value === 'custom'
      ? priceScheduleCustom.value.trim()
      : priceSchedulePreset.value;
    if (!schedule) return showToast('Enter a cron expression', 'error');
    try {
      await api.setPriceCheckSchedule(schedule);
      document.getElementById('price-schedule-current').textContent = `Active: ${schedule}`;
      showToast('Price check schedule updated', 'success');
    } catch (err) {
      showToast(err.message || 'Failed to update schedule', 'error');
    }
  });

  async function loadPriceSchedule() {
    try {
      const { schedule } = await api.getPriceCheckSchedule();
      const knownPresets = ['0 * * * *', '0 */3 * * *', '0 */6 * * *', '0 */12 * * *', '0 3 * * *'];
      if (knownPresets.includes(schedule)) {
        priceSchedulePreset.value = schedule;
        priceScheduleCustomWrap.style.display = 'none';
      } else {
        priceSchedulePreset.value = 'custom';
        priceScheduleCustom.value = schedule;
        priceScheduleCustomWrap.style.display = '';
      }
      document.getElementById('price-schedule-current').textContent = `Active: ${schedule}`;
    } catch {}
  }

  window.addEventListener('page:settings', async () => {
    await loadApiKeys();
    // Card data refresh and price history status are admin-only; don't ask for them otherwise
    if (await checkAdminAndLoadUsers()) {
      loadSyncStatus();
      loadPriceHistoryAdmin();
      loadPrivateTargetsToggle();
    }
    await loadPriceSchedule();
  });
}

async function checkAdminAndLoadUsers() {
  try {
    const profile = await api.getProfile();
    const userManagementSection = document.getElementById('user-management-section');
    const accessControlSection = document.getElementById('access-control-section');
    const backupSection = document.getElementById('backup-section');
    const databaseSection = document.getElementById('database-section');
    const serverBackups = document.getElementById('server-backups-admin');
    const createBackupNowBtn = document.getElementById('create-backup-now-btn');

    // Backup section is available to all users (they can backup their own data)
    if (backupSection) backupSection.style.display = 'block';

    if (profile.user.is_admin) {
      // User is an admin, show admin-only sections
      if (userManagementSection) userManagementSection.style.display = 'block';
      if (accessControlSection) accessControlSection.style.display = 'block';
      if (databaseSection) databaseSection.style.display = 'block';
      if (serverBackups) serverBackups.style.display = 'block';
      if (createBackupNowBtn) createBackupNowBtn.style.display = '';
      await loadUsers();
      await loadAccessControl();
      await loadBackupConfig();
      await loadBackups();
    } else {
      // Hide admin-only sections for non-admins
      if (userManagementSection) userManagementSection.style.display = 'none';
      if (accessControlSection) accessControlSection.style.display = 'none';
      if (databaseSection) databaseSection.style.display = 'none';
      if (serverBackups) serverBackups.style.display = 'none';
      if (createBackupNowBtn) createBackupNowBtn.style.display = 'none';
    }
    return !!profile.user.is_admin;
  } catch (error) {
    console.error('Failed to check admin status:', error);
    return false;
  }
}

let accessControlWired = false;
async function loadAccessControl() {
  const toggle = document.getElementById('toggle-registration');
  const lockedNote = document.getElementById('registration-locked-note');
  if (!toggle) return;
  try {
    const settings = await api.getAdminSettings();
    toggle.checked = settings.registrationEnabled !== false;
    const locked = !!settings.registrationLockedByEnv;
    toggle.disabled = locked;
    if (lockedNote) lockedNote.classList.toggle('hidden', !locked);
  } catch (error) {
    console.error('Failed to load access settings:', error);
  }

  const pointsInput = document.getElementById('canlander-points');
  const pointsStatus = document.getElementById('canlander-points-status');
  const describePoints = (settings) => {
    const count = (settings.canlanderPoints || '').split('\n').filter((l) => l.trim() && !l.trim().startsWith('#')).length;
    pointsStatus.textContent = count
      ? `${count} cards${settings.canlanderPointsUpdatedAt ? `, updated ${new Date(settings.canlanderPointsUpdatedAt).toLocaleDateString()}` : ''}`
      : 'Not set: Canadian Highlander checks skip points.';
  };
  try {
    const settings = await api.getAdminSettings();
    if (pointsInput) {
      pointsInput.value = settings.canlanderPoints || '';
      describePoints(settings);
    }
  } catch {
    // Shown as unset
  }

  if (!accessControlWired) {
    accessControlWired = true;
    document.getElementById('save-canlander-points')?.addEventListener('click', async () => {
      try {
        const updated = await api.updateAdminSettings({ canlanderPoints: pointsInput.value });
        describePoints(updated);
        showToast('Points list saved', 'success');
      } catch (error) {
        showToast('Failed to save points list: ' + error.message, 'error');
      }
    });
    toggle.addEventListener('change', async () => {
      const enabled = toggle.checked;
      try {
        const updated = await api.updateAdminSettings({ registrationEnabled: enabled });
        toggle.checked = updated.registrationEnabled !== false;
        showToast(enabled ? 'Public registration enabled' : 'Public registration disabled', 'success');
      } catch (error) {
        toggle.checked = !enabled; // revert on failure
        showToast('Failed to update setting: ' + error.message, 'error');
      }
    });
  }
}

async function loadUsers() {
  try {
    showLoading();
    const result = await api.getAllUsers();
    renderUsers(result.users);
    hideLoading();
  } catch (error) {
    hideLoading();
    console.error('Failed to load users:', error);
    showToast('Failed to load users: ' + error.message, 'error');
  }
}

function renderUsers(users) {
  const usersList = document.getElementById('users-list');

  if (users.length === 0) {
    usersList.innerHTML = '<p style="color: var(--text-secondary);">No users yet</p>';
    return;
  }

  usersList.innerHTML = users.map(user => `
    <div class="user-item" style="display: flex; justify-content: space-between; align-items: center; padding: 1rem; background: var(--bg-tertiary); border-radius: 8px; margin-bottom: 0.5rem;">
      <div style="flex: 1;">
        <div style="display: flex; align-items: center; gap: 0.5rem;">
          <strong>${user.username}</strong>
          ${user.is_admin ? '<span class="badge" style="background: var(--primary); color: var(--on-primary); padding: 0.25rem 0.5rem; border-radius: 4px; font-size: 0.75rem;">Admin</span>' : ''}
        </div>
        <div style="font-size: 0.875rem; color: var(--text-secondary); margin-top: 0.25rem;">
          ${user.email}<br>
          Created: ${new Date(user.created_at).toLocaleDateString()}
        </div>
      </div>
      <div style="display: flex; gap: 0.5rem;">
        ${user.is_admin ?
          `<button class="btn btn-secondary btn-sm" onclick="toggleAdminStatus(${user.id}, false)">Remove Admin</button>` :
          `<button class="btn btn-secondary btn-sm" onclick="toggleAdminStatus(${user.id}, true)">Make Admin</button>`
        }
        <button class="btn btn-secondary btn-sm" onclick="resetUserPassword(${user.id}, '${user.username}')">Reset Password</button>
        <button class="btn btn-danger btn-sm" onclick="deleteUserConfirm(${user.id}, '${user.username}')">Delete</button>
      </div>
    </div>
  `).join('');
}

window.toggleAdminStatus = async function(userId, makeAdmin) {
  const action = makeAdmin ? 'promote to admin' : 'remove admin status from';
  const ok = await confirmDialog({
    title: makeAdmin ? 'Promote to admin?' : 'Remove admin status?',
    message: `Are you sure you want to ${action} this user?`,
    confirmText: makeAdmin ? 'Promote' : 'Remove',
    danger: !makeAdmin,
  });
  if (!ok) return;

  try {
    showLoading();
    await api.updateUser(userId, { is_admin: makeAdmin ? 1 : 0 });
    await loadUsers();
    hideLoading();
    showToast(makeAdmin ? 'User promoted to admin' : 'Admin status removed', 'success');
  } catch (error) {
    hideLoading();
    showToast('Failed to update user: ' + error.message, 'error');
  }
};

window.deleteUserConfirm = async function(userId, username) {
  const ok = await confirmDialog({
    title: 'Delete user?',
    message: `Delete user "${username}"? This cannot be undone and removes all their decks and data.`,
    confirmText: 'Delete user',
    danger: true,
  });
  if (!ok) return;

  try {
    showLoading();
    await api.deleteUser(userId);
    await loadUsers();
    hideLoading();
    showToast('User deleted successfully', 'success');
  } catch (error) {
    hideLoading();
    showToast('Failed to delete user: ' + error.message, 'error');
  }
};

window.resetUserPassword = async function(userId, username) {
  const newPassword = prompt(`Enter new password for user "${username}" (minimum 8 characters):`);
  if (!newPassword) {
    return;
  }

  if (newPassword.length < 8) {
    showToast('Password must be at least 8 characters long', 'error');
    return;
  }

  try {
    showLoading();
    await api.resetUserPassword(userId, newPassword);
    hideLoading();
    showToast(`Password reset successfully for ${username}`, 'success');
  } catch (error) {
    hideLoading();
    showToast('Failed to reset password: ' + error.message, 'error');
  }
};

async function loadApiKeys() {
  try {
    showLoading();
    const result = await api.getApiKeys();
    renderApiKeys(result.apiKeys);
    hideLoading();
  } catch (error) {
    hideLoading();
    console.error('Failed to load API keys:', error);
  }
}

function renderApiKeys(apiKeys) {
  renderApiKeyList(document.getElementById('api-keys-list'), apiKeys, loadApiKeys);
}

// Make this global so the onclick handler can access it
window.revokeApiKey = async function(keyId) {
  const ok = await confirmDialog({
    title: 'Revoke API key?',
    message: 'This cannot be undone. Any integration using this key will stop working.',
    confirmText: 'Revoke',
    danger: true,
  });
  if (!ok) return;

  try {
    showLoading();
    await api.request(`/auth/api-keys/${keyId}`, { method: 'DELETE' });
    await loadApiKeys();
    hideLoading();
    showToast('API key revoked', 'success');
  } catch (error) {
    hideLoading();
    showToast('Failed to revoke API key: ' + error.message, 'error');
  }
};

async function loadBackupConfig() {
  try {
    const config = await api.getBackupConfig();

    document.getElementById('backup-schedule-enabled').checked = config.enabled;
    document.getElementById('backup-frequency').value = config.frequency;
    document.getElementById('backup-retain-count').value = config.retainCount;

    const lastRunEl = document.getElementById('backup-last-run');
    if (config.lastRun) {
      const date = new Date(config.lastRun);
      lastRunEl.textContent = `Last backup: ${date.toLocaleString()}`;
    } else {
      lastRunEl.textContent = 'Last backup: Never';
    }
  } catch (error) {
    console.error('Failed to load backup config:', error);
  }
}

async function loadBackups() {
  try {
    showLoading();
    const result = await api.getBackups();
    renderBackups(result.backups);
    hideLoading();
  } catch (error) {
    hideLoading();
    console.error('Failed to load backups:', error);
    showToast('Failed to load backups: ' + error.message, 'error');
  }
}

function renderBackups(backups) {
  const backupsList = document.getElementById('backups-list');

  if (backups.length === 0) {
    backupsList.innerHTML = '<p style="color: var(--text-secondary); text-align: center; padding: 2rem;">No backups available</p>';
    return;
  }

  backupsList.innerHTML = backups.map(backup => {
    const date = new Date(backup.created);
    const sizeKB = (backup.size / 1024).toFixed(2);
    const typeBadge = backup.type === 'scheduled' ? 'Scheduled' :
                      backup.type === 'pre-sync' ? 'Pre-Sync Safety' : 'Manual';
    const typeBadgeColor = backup.type === 'scheduled' ? 'var(--success)' :
                           backup.type === 'pre-sync' ? 'var(--warning)' : 'var(--primary)';

    return `
      <div class="backup-item" style="display: flex; justify-content: space-between; align-items: center; padding: 1rem; background: var(--bg-tertiary); border-radius: 8px;">
        <div style="flex: 1;">
          <div style="display: flex; align-items: center; gap: 0.5rem; margin-bottom: 0.25rem;">
            <strong>${backup.filename}</strong>
            <span style="background: ${typeBadgeColor}; color: white; padding: 0.125rem 0.5rem; border-radius: 4px; font-size: 0.75rem;">${typeBadge}</span>
          </div>
          <div style="font-size: 0.875rem; color: var(--text-secondary);">
            ${date.toLocaleString()} • ${sizeKB} KB
          </div>
        </div>
        <div style="display: flex; gap: 0.5rem;">
          <button class="btn btn-secondary btn-sm" onclick="downloadBackup('${backup.filename}')">
            <i class="ph ph-download-simple"></i> Download
          </button>
          <button class="btn btn-primary btn-sm" onclick="restoreFromBackup('${backup.filename}')">
            <i class="ph ph-arrow-counter-clockwise"></i> Restore
          </button>
          <button class="btn btn-danger btn-sm" onclick="deleteBackup('${backup.filename}')">
            <i class="ph ph-trash"></i>
          </button>
        </div>
      </div>
    `;
  }).join('');
}

window.downloadBackup = async function(filename) {
  try {
    showLoading();
    const backup = await api.downloadBackupFile(filename);
    hideLoading();

    // Create a download link
    const dataStr = JSON.stringify(backup, null, 2);
    const dataBlob = new Blob([dataStr], { type: 'application/json' });
    const url = URL.createObjectURL(dataBlob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);

    showToast('Backup downloaded successfully!', 'success');
  } catch (error) {
    hideLoading();
    showToast('Failed to download backup: ' + error.message, 'error');
  }
};

window.restoreFromBackup = async function(filename) {
  const overwrite = await confirmDialog({
    title: `Restore from "${filename}"?`,
    message: 'Overwrite replaces all current data with the backup. Merge keeps your existing data and adds the backup (may create duplicates).',
    confirmText: 'Overwrite',
    cancelText: 'Merge',
    danger: true,
  });

  try {
    showLoading();
    const result = await api.restoreFromBackupFile(filename, overwrite);
    hideLoading();

    showModal('Backup Restored', `
      <p>Successfully restored from ${filename}!</p>
      <ul style="text-align: left; margin: 1rem 0;">
        <li>Users: ${result.results.users}</li>
        <li>Owned Cards: ${result.results.owned_cards || 0}</li>
        <li>Owned Printings: ${result.results.owned_printings || 0}</li>
        <li>Price Watches: ${result.results.price_watches || 0}</li>
        <li>Decks: ${result.results.decks}</li>
        <li>Deck Cards: ${result.results.deck_cards}</li>
        <li>API Keys: ${result.results.api_keys}</li>
        <li>Deck Shares: ${result.results.deck_shares}</li>
      </ul>
      ${result.results.errors.length > 0 ? `
        <p style="color: var(--danger); margin-top: 1rem;">Errors: ${result.results.errors.length}</p>
        <details style="margin-top: 0.5rem;">
          <summary>Show errors</summary>
          <pre style="font-size: 0.75rem; max-height: 200px; overflow-y: auto;">${result.results.errors.join('\n')}</pre>
        </details>
      ` : ''}
      <p style="margin-top: 1rem;">Refreshing page...</p>
    `);

    // Refresh the page after 2 seconds
    setTimeout(() => {
      window.location.reload();
    }, 2000);
  } catch (error) {
    hideLoading();
    showToast('Failed to restore backup: ' + error.message, 'error');
  }
};

window.deleteBackup = async function(filename) {
  const ok = await confirmDialog({
    title: 'Delete backup?',
    message: `Delete "${filename}"? This cannot be undone.`,
    confirmText: 'Delete',
    danger: true,
  });
  if (!ok) return;

  try {
    showLoading();
    await api.deleteBackupFile(filename);
    await loadBackups();
    hideLoading();
    showToast('Backup deleted successfully', 'success');
  } catch (error) {
    hideLoading();
    showToast('Failed to delete backup: ' + error.message, 'error');
  }
};
