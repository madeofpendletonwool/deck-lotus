import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
// import rateLimit from 'express-rate-limit'; // Removed - not needed for self-hosted app
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

import { runMigrations, closeDb, getDb } from './db/index.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';

import authRoutes from './routes/auth.js';
import cardRoutes from './routes/cards.js';
import deckRoutes from './routes/decks.js';
import setRoutes from './routes/sets.js';
import adminRoutes from './routes/admin.js';
import shoppingRoutes from './routes/shopping.js';
import inventoryRoutes from './routes/inventory.js';
import priceMonitoringRoutes from './routes/priceMonitoring.js';
import manapoolRoutes from './routes/manapool.js';
import formatRoutes from './routes/formats.js';
import notificationRoutes from './routes/notifications.js';
import importRoutes from './routes/import.js';
import playLogRoutes from './routes/playLogs.js';
import tournamentRoutes from './routes/tournaments.js';
import intelRoutes from './routes/intel.js';
import { cartSplitRouter, newCardsRouter } from './routes/smartShopping.js';
import sealedRoutes from './routes/sealed.js';
import exchangeRoutes from './routes/exchange.js';
import phaseRoutes from './routes/phase.js';
import { phaseConfig, phaseConfigProblems } from './utils/phaseConfig.js';
import { setupPhaseCoverage } from './services/phaseCoverageService.js';
import { setupDailySync, isDatabaseLocked } from './services/syncService.js';
import { setupPriceMonitoringSchedule } from './services/priceMonitoringService.js';
import { setupLoanReminders } from './services/loanService.js';
import { setupSimulations } from './services/simService.js';
import priceHistoryRoutes from './routes/priceHistory.js';
import copiesRoutes from './routes/copies.js';
import healthRoutes from './routes/health.js';
import { setupPriceHistory } from './services/priceHistoryService.js';
import bracketRoutes from './routes/brackets.js';
import mcpRoutes from './routes/mcp.js';
import { getInternalSecret } from './services/mcpService.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const app = express();
const PORT = process.env.PORT || 3000;

// Rate limiting - REMOVED for self-hosted app
// const limiter = rateLimit({
//   windowMs: 15 * 60 * 1000, // 15 minutes
//   max: 100, // limit each IP to 100 requests per windowMs
//   standardHeaders: true,
//   legacyHeaders: false,
// });

// Middleware
app.use(helmet({
  contentSecurityPolicy: false  // Disable CSP for self-hosted app to avoid localhost/IP issues
})); // Security headers
app.use(cors()); // CORS
app.use(compression()); // Gzip compression
app.use('/api/phase/results', express.json({ limit: '32kb' })); // open to anyone with a results address
app.use(express.json({ limit: '10mb' })); // JSON body parser with increased limit for backups
// Express 5 leaves req.body undefined when a request has no JSON body; routes destructure it
app.use((req, res, next) => {
  if (req.body === undefined) req.body = {};
  next();
});
// app.use(limiter); // Rate limiting - REMOVED for self-hosted app

// Serve static files from client build (in production)
// IMPORTANT: Must come before API routes to serve assets correctly
if (process.env.NODE_ENV === 'production') {
  const clientBuildPath = join(__dirname, '../client/dist');
  app.use(express.static(clientBuildPath, {
    setHeaders(res, filePath) {
      // Vite fingerprints everything in /assets, so those files can be cached forever. The
      // HTML that points at them must always be revalidated or users get stuck on old builds.
      if (filePath.includes(`${join('dist', 'assets')}`)) {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      } else if (filePath.endsWith('.html')) {
        res.setHeader('Cache-Control', 'no-cache');
      }
    },
  }));
}

// Health check endpoint
app.get('/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// API routes
// A sync holds SQLite's write lock while it swaps card data in. A write would block the whole
// server until it timed out, so turn them away. Reads carry on against the old data.
const WRITES_DURING_SYNC = new Set(['/auth/login', '/auth/refresh']);
app.use('/api', (req, res, next) => {
  if (req.method === 'GET' || !isDatabaseLocked() || WRITES_DURING_SYNC.has(req.path)) return next();
  res.status(503).json({ error: 'Card data is updating, so changes are paused. Try again in a minute.' });
});

app.use('/api/auth', authRoutes);
app.use('/api/cards', cardRoutes);
app.use('/api/decks', deckRoutes);
app.use('/api/sets', setRoutes);
app.use('/api/shopping', shoppingRoutes);
app.use('/api/inventory', inventoryRoutes);
app.use('/api/price-monitoring', priceMonitoringRoutes);
app.use('/api/manapool', manapoolRoutes);
app.use('/api/formats', formatRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/import', importRoutes);
app.use('/api/intel', intelRoutes);
app.use('/api/tournaments', tournamentRoutes);
app.use('/api/cart-split', cartSplitRouter);
app.use('/api/new-cards', newCardsRouter);
app.use('/api/sealed', sealedRoutes);
app.use('/api/exchange', exchangeRoutes);
app.use('/api/price-history', priceHistoryRoutes);
app.use('/api/copies', copiesRoutes);
app.use('/api/health', healthRoutes);
app.use('/api/brackets', bracketRoutes);
app.use('/api/phase', phaseRoutes);
app.use('/api/mcp', mcpRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api', playLogRoutes);

// SPA catch-all route (MUST be last)
if (process.env.NODE_ENV === 'production') {
  const clientBuildPath = join(__dirname, '../client/dist');
  // Express 5 (path-to-regexp 8) needs the wildcard named; the braces also match "/"
  app.get('/{*splat}', (req, res) => {
    res.sendFile(join(clientBuildPath, 'index.html'), { headers: { 'Cache-Control': 'no-cache' } });
  });
}

// Error handling
app.use(notFoundHandler);
app.use(errorHandler);

// Initialize database and start server
async function start() {
  try {
    console.log('Initializing database...');
    await runMigrations();
    console.log('✓ Database initialized');

    for (const problem of phaseConfigProblems()) console.warn(`⚠️  Phase: ${problem}`);
    if (phaseConfig().enabled) console.log(`✓ Phase integration on (${phaseConfig().url})`);
    // The secret the MCP sidecar presents; written beside the database on first start
    if (getInternalSecret()) console.log('✓ MCP internal secret ready');

    // Deck photos whose event, cube or account is gone
    try {
      const { prunePhotoFiles } = await import('./services/cubeEventService.js');
      const removed = prunePhotoFiles();
      if (removed) console.log(`✓ Removed ${removed} orphaned event photo(s)`);
    } catch (error) {
      console.error('Event photo cleanup failed:', error.message);
    }

    // New-card watch: notice cards a command-line import added since the server last ran
    try {
      const { runWatch } = await import('./services/newCardService.js');
      await runWatch();
    } catch (error) {
      console.error('New-card watch failed:', error.message);
    }

    // Ensure at least one admin user exists
    const { createAdminUser } = await import('./services/authService.js');
    const crypto = await import('crypto');

    try {
      const db = getDb();
      // Check if ANY admin user exists
      const adminExists = db.prepare('SELECT id FROM users WHERE is_admin = 1 LIMIT 1').get();

      if (!adminExists) {
        console.log('\n⚠️  No admin user found in database!');

        // Check if environment variables are provided
        if (process.env.ADMIN_USERNAME && process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD) {
          // Check if user with that username exists but is not admin
          const existingUser = db.prepare('SELECT id, is_admin FROM users WHERE username = ?').get(process.env.ADMIN_USERNAME);

          if (existingUser && !existingUser.is_admin) {
            // Promote existing user to admin
            console.log(`   Found existing user '${process.env.ADMIN_USERNAME}', promoting to admin...`);
            db.prepare('UPDATE users SET is_admin = 1 WHERE id = ?').run(existingUser.id);
            console.log(`✓ User '${process.env.ADMIN_USERNAME}' promoted to admin`);
          } else if (!existingUser) {
            // Create new admin user
            console.log('   Creating admin user from environment variables...');
            await createAdminUser(
              process.env.ADMIN_USERNAME,
              process.env.ADMIN_EMAIL,
              process.env.ADMIN_PASSWORD
            );
            console.log(`✓ Admin user created: ${process.env.ADMIN_USERNAME}`);
            console.log(`   Email: ${process.env.ADMIN_EMAIL}`);
            console.log(`   Password: ${process.env.ADMIN_PASSWORD}`);
            console.log('\n⚠️  IMPORTANT: Change the admin password immediately after first login!');
          }
        } else {
          // Auto-generate admin credentials
          console.log('   No admin credentials found in environment variables.');
          console.log('   Auto-generating admin user...\n');

          const autoUsername = 'admin';
          const autoEmail = 'admin@localhost';
          const autoPassword = crypto.randomBytes(16).toString('hex');

          await createAdminUser(autoUsername, autoEmail, autoPassword);

          console.log('╔════════════════════════════════════════════════════════════╗');
          console.log('║  AUTO-GENERATED ADMIN CREDENTIALS                          ║');
          console.log('╠════════════════════════════════════════════════════════════╣');
          console.log(`║  Username: ${autoUsername.padEnd(47)} ║`);
          console.log(`║  Email:    ${autoEmail.padEnd(47)} ║`);
          console.log(`║  Password: ${autoPassword.padEnd(47)} ║`);
          console.log('╠════════════════════════════════════════════════════════════╣');
          console.log('║  ⚠️  SAVE THESE CREDENTIALS NOW!                           ║');
          console.log('║  They will not be shown again.                             ║');
          console.log('║  Change the password after first login!                    ║');
          console.log('╚════════════════════════════════════════════════════════════╝\n');
        }
      } else {
        console.log('✓ Admin user exists');
      }
    } catch (error) {
      console.error('⚠️  Failed to check/create admin user:', error.message);
    }

    // Check if we need to import card data
    const db = getDb();
    const cardCount = db.prepare('SELECT COUNT(*) as count FROM cards').get();
    const priceCount = db.prepare('SELECT COUNT(*) as count FROM prices').get();
    const setCount = db.prepare('SELECT COUNT(*) as count FROM sets').get();

    const needsImport = cardCount.count === 0 || priceCount.count === 0 || setCount.count === 0;

    if (needsImport) {
      console.log('\n⚠️  Missing data detected. Importing from MTGJSON...');
      console.log(`   Cards: ${cardCount.count}, Prices: ${priceCount.count}, Sets: ${setCount.count}`);
      console.log('   This is a one-time process and may take several minutes.');

      try {
        // Dynamic import of the import script
        const { fileURLToPath } = await import('url');
        const { dirname, join } = await import('path');
        const { execSync } = await import('child_process');

        const __filename = fileURLToPath(import.meta.url);
        const __dirname = dirname(__filename);
        const scriptPath = join(__dirname, '../scripts/import-mtgjson.js');

        // Run import script with environment variables
        execSync(`node "${scriptPath}"`, {
          stdio: 'inherit',
          env: { ...process.env }
        });
        console.log('✓ Data imported successfully');
      } catch (error) {
        console.error('⚠️  Failed to auto-import data:', error.message);
        console.log('   You can manually import later by running: node scripts/import-mtgjson.js');
      }
    } else {
      console.log(`✓ Found ${cardCount.count} cards, ${priceCount.count} prices, ${setCount.count} sets in database`);
    }

    // Setup daily sync schedule
    setupDailySync();
    setupPriceMonitoringSchedule();
    setupLoanReminders();
    setupSimulations();
    setupPriceHistory();
    setupPhaseCoverage();

    app.listen(PORT, '0.0.0.0', () => {
      console.log(`\n🚀 Deck Lotus server running on port ${PORT}`);
      console.log(`   Accessible at: http://0.0.0.0:${PORT}`);
      console.log(`   Health check: http://0.0.0.0:${PORT}/health`);
      console.log(`   API: http://0.0.0.0:${PORT}/api`);

      if (process.env.NODE_ENV === 'development') {
        console.log(`\n📝 Development mode enabled`);
      }
    });
  } catch (error) {
    console.error('Failed to start server:', error);
    process.exit(1);
  }
}

// Graceful shutdown
process.on('SIGTERM', () => {
  console.log('\nSIGTERM signal received: closing HTTP server');
  closeDb();
  process.exit(0);
});

process.on('SIGINT', () => {
  console.log('\nSIGINT signal received: closing HTTP server');
  closeDb();
  process.exit(0);
});

start();
