/**
 * Deck Lotus's simulation runner: plays decks against each other with Phase's AI
 * (https://github.com/phase-rs/phase). A small HTTP API over a one-at-a-time queue; the
 * simulator itself (deck_sim.rs) only runs while there are games to play.
 *
 *   GET    /health         no token; for the container's health check
 *   GET    /info           Phase version, limits, and what's going on
 *   GET    /feeds          Phase's metagame decks: [{ id, name, format, updated, decks: [...] }]
 *   POST   /jobs           { format, difficulty, decks, games } → 201 { id, ... } (see job.js)
 *   GET    /jobs/:id       state, progress, and results after ?since=N
 *   DELETE /jobs/:id       stop it, or take it out of the queue
 *
 * Everything but /health needs `Authorization: Bearer <PHASE_SIM_TOKEN>`.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { DIFFICULTIES, FORMATS, parseJob } from './job.js';
import { SimQueue } from './queue.js';

const env = process.env;
const number = (name, fallback, min, max) => {
  const n = Number(env[name]);
  return env[name] && Number.isFinite(n) ? Math.min(max, Math.max(min, Math.floor(n))) : fallback;
};

const PORT = number('PHASE_SIM_PORT', 4100, 1, 65535);
const TOKEN = String(env.PHASE_SIM_TOKEN ?? '').trim();
const DATA = env.PHASE_DATA_DIR || '/opt/phase';
const BINARY = env.DECK_SIM_BIN || '/usr/local/bin/deck-sim';
const MAX_BODY = 1024 * 1024;
const limits = {
  threads: number('PHASE_SIM_THREADS', 3, 1, 16),
  max_games: number('PHASE_SIM_MAX_GAMES', 200, 1, 5000),
  game_timeout: number('PHASE_SIM_GAME_TIMEOUT', 900, 5, 3600),
  max_queue: number('PHASE_SIM_MAX_QUEUE', 20, 1, 200),
};

const log = (message) => console.log(`${new Date().toISOString()} ${message}`);
const queue = new SimQueue({
  command: [BINARY, path.join(DATA, 'card-data.json')],
  threads: limits.threads,
  timeoutSecs: limits.game_timeout,
  maxQueue: limits.max_queue,
  log,
});

const digest = (s) => createHash('sha256').update(s).digest();
const allowed = (req) => timingSafeEqual(digest(req.headers.authorization ?? ''), digest(`Bearer ${TOKEN}`));
const httpError = (statusCode, message) => Object.assign(new Error(message), { statusCode });

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw httpError(413, 'That job is too big');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw httpError(400, 'Send a job as JSON');
  }
}

/** The feeds shipped with this Phase version. Read when asked for, so they aren't kept in memory. */
function feeds() {
  const dir = path.join(DATA, 'feeds');
  return fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((file) => {
    const { id, name, format, updated, decks } = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
    return { id, name, format, updated, decks: decks.map((d) => ({ name: d.name, colors: d.colors, main: d.main, commander: d.commander })) };
  });
}

const version = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.join(DATA, 'version.json'), 'utf8'));
  } catch {
    return {};
  }
})();

async function route(req) {
  const url = new URL(req.url, 'http://runner');
  const is = (method, pathname) => req.method === method && url.pathname === pathname;
  if (is('GET', '/health')) return [200, { ok: true }];
  if (!TOKEN) throw httpError(503, 'PHASE_SIM_TOKEN is not set on the runner');
  if (!allowed(req)) throw httpError(401, 'Wrong or missing token');
  if (is('GET', '/info')) {
    return [200, { phase: version, limits, formats: Object.keys(FORMATS), difficulties: DIFFICULTIES, running: queue.current ? 1 : 0, waiting: queue.waiting().length }];
  }
  if (is('GET', '/feeds')) return [200, feeds()];
  if (is('POST', '/jobs')) {
    const { id } = queue.add(parseJob(await readJson(req), { maxGames: limits.max_games }));
    return [201, queue.view(id)];
  }
  const job = url.pathname.match(/^\/jobs\/([0-9a-f-]{36})$/)?.[1];
  if (job && req.method === 'GET') {
    const view = queue.view(job, Math.max(0, parseInt(url.searchParams.get('since'), 10) || 0));
    if (view) return [200, view];
  }
  if (job && req.method === 'DELETE' && queue.cancel(job)) return [200, queue.view(job)];
  throw httpError(404, 'Not found');
}

const server = http.createServer(async (req, res) => {
  let status;
  let body;
  try {
    [status, body] = await route(req);
  } catch (e) {
    status = e.statusCode || 500;
    body = { error: e.statusCode ? e.message : 'Something went wrong in the runner' };
    if (!e.statusCode) console.error(e);
  }
  // An unread oversized body would otherwise keep the connection waiting
  if (status === 413) res.setHeader('Connection', 'close');
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
});

server.listen(PORT, () => {
  log(`phase-sim listening on ${PORT} (Phase ${version.ref || 'unknown'}, ${limits.threads} at a time, ${limits.game_timeout}s per game)`);
  if (!TOKEN) console.warn('PHASE_SIM_TOKEN is not set: every request will be refused');
});

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    queue.close();
    server.close();
    server.closeAllConnections();
    setTimeout(() => process.exit(0), 200);
  });
}
