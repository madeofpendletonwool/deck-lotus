import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

import { runMigrations, closeDb, getDb } from './db/index.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { contentPolicy } from './middleware/contentPolicy.js';
import { trustProxy } from './utils/clientKey.js';

import authRoutes from './routes/auth.js';
import cardRoutes from './routes/cards.js';
import deckRoutes from './routes/decks.js';
import setRoutes from './routes/sets.js';
import adminRoutes from './routes/admin.js';
import shoppingRoutes from './routes/shopping.js';
import wantsRoutes from './routes/wants.js';
import inventoryRoutes from './routes/inventory.js';
import priceMonitoringRoutes from './routes/priceMonitoring.js';
import manapoolRoutes from './routes/manapool.js';
import formatRoutes from './routes/formats.js';
import notificationRoutes from './routes/notifications.js';
import importRoutes from './routes/import.js';
import playLogRoutes from './routes/playLogs.js';
import tournamentRoutes from './routes/tournaments.js';
import liveRoutes from './routes/live.js';
import eventRoutes from './routes/events.js';
import intelRoutes from './routes/intel.js';
import { cartSplitRouter, newCardsRouter } from './routes/smartShopping.js';
import sealedRoutes from './routes/sealed.js';
import exchangeRoutes from './routes/exchange.js';
import phaseRoutes from './routes/phase.js';
import { setupExchangeRates } from './services/exchangeRateService.js';
import { priceSourceFromRequest } from './utils/priceSource.js';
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

// Middleware
// ?name=a&name=b is the last one, always text: no route expects a list or an object
app.set('query parser', (text) => Object.fromEntries(new URLSearchParams(text)));
app.set('trust proxy', trustProxy()); // which reverse proxies to believe about who is calling
app.use(helmet({
  contentSecurityPolicy: contentPolicy(),
  // Only what this app is served from, not the owner's whole domain
  strictTransportSecurity: { includeSubDomains: false },
}));
// Phase runs on its own address and reads decks from here. Nothing else is for other websites.
app.use(['/api/phase/feed', '/api/phase/play', '/api/phase/results'], cors());
app.use(compression()); // Gzip compression
app.use('/api/phase/results', express.json({ limit: '32kb' })); // open to anyone with a results address
app.use('/api/live', express.json({ limit: '4kb' })); // the same for a tournament's public page
app.use('/api/auth', express.json({ limit: '16kb' })); // also open to anyone
app.use(express.json({ limit: '10mb' })); // JSON body parser with increased limit for backups
// Express 5 leaves req.body undefined when a request has no JSON body; routes destructure it
app.use((req, res, next) => {
  if (req.body === undefined) req.body = {};
  next();
});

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
  res.set('Cache-Control', 'private, no-store'); // a route can say otherwise
  next();
});
app.use('/api', (req, res, next) => {
  if (req.method === 'GET' || !isDatabaseLocked() || WRITES_DURING_SYNC.has(req.path)) return next();
  res.status(503).json({ error: 'Card data is updating, so changes are paused. Try again in a minute.' });
});

app.use('/api', priceSourceFromRequest);

app.use('/api/auth', authRoutes);
app.use('/api/cards', cardRoutes);
app.use('/api/decks', deckRoutes);
app.use('/api/sets', setRoutes);
app.use('/api/shopping', shoppingRoutes);
app.use('/api/wants', wantsRoutes);
app.use('/api/inventory', inventoryRoutes);
app.use('/api/price-monitoring', priceMonitoringRoutes);
app.use('/api/manapool', manapoolRoutes);
app.use('/api/formats', formatRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/import', importRoutes);
app.use('/api/intel', intelRoutes);
app.use('/api/tournaments', tournamentRoutes);
app.use('/api/events', eventRoutes);
app.use('/api/live', liveRoutes);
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
  // A tournament's public page: small, with none of the app around it
  app.get('/t/:token', (req, res) => {
    res.sendFile(join(clientBuildPath, 'live.html'), { headers: { 'Cache-Control': 'no-cache', 'X-Robots-Tag': 'noindex' } });
  });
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

    // Before anything can sign up. Throws, and stops the server, if there would be no admin.
    const { ensureAdmin } = await import('./services/firstAdmin.js');
    await ensureAdmin();

    // Check if we need to import card data
    const db = getDb();
    const cardCount = db.prepare('SELECT COUNT(*) as count FROM cards').get();
    const priceCount = db.prepare('SELECT COUNT(*) as count FROM prices').get();
    const setCount = db.prepare('SELECT COUNT(*) as count FROM sets').get();

    const forced = process.env.FORCE_REIMPORT === 'true';
    const needsImport = forced || cardCount.count === 0 || priceCount.count === 0 || setCount.count === 0;

    if (needsImport) {
      console.log(forced
        ? '\n⚠️  FORCE_REIMPORT is on: updating card data from MTGJSON on every start until you turn it off...'
        : '\n⚠️  Missing data detected. Importing from MTGJSON...');
      console.log(`   Cards: ${cardCount.count}, Prices: ${priceCount.count}, Sets: ${setCount.count}`);
      console.log('   This may take several minutes.');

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
    setupExchangeRates();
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
