/**
 * Collection imports from other apps (ManaBox, Dragon Shield, Moxfield, TCGplayer, Delver Lens,
 * Deckbox, Archidekt, Collectr, or any CSV with a name column).
 *
 * Flow: startPreview() parses the file (src/utils/collectionCsv.js) and starts a background job
 * that matches every row to a printing, in chunks so a 20k-row file doesn't block the server.
 * The client polls getJob() for progress, pages through rows by status, picks printings for
 * ambiguous rows, then calls commitImport() with merge or replace. Jobs live in memory for 30
 * minutes; nothing is written until commit.
 *
 * Matching, most exact first:
 *   1. Scryfall id (ManaBox, Archidekt, Delver Lens when exported) → that printing.
 *   2. Card name (full name or either face of a double-faced card) + set + collector number.
 *   3. Name + set with no number: one printing in that set → matched; several → ambiguous.
 *   4. Set + collector number when the name doesn't match (foreign-language names) → matched if
 *      exactly one card has that number in the set.
 *   5. Name only, or a set we don't know (TCGplayer's LIST): ambiguous over every printing,
 *      with the usual default printing preselected.
 *
 * Copy details (condition, language, purchase price, location) are carried on every row and land
 * on copy-detail stacks through db/stacks.js; a location is matched by name or created. Rows that
 * say nothing get the default stack (near mint, English, no location).
 */
import { currentPriceSource } from '../utils/priceSource.js';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { getDb } from '../db/connection.js';
import { defaultPrintingOrderSql } from './pricingService.js';
import { releaseExcess, fillDeck } from '../db/ownership.js';
import { createBackup, exportBackupToFile } from './backupService.js';
import { parseCollectionCsv, COLLECTION_FORMATS } from '../utils/collectionCsv.js';
import { emit } from './eventBus.js';
import { matchRow, normalizeName, normalizeNumber, groupForWrite } from '../utils/collectionMatch.js';
import { addToStack } from '../db/stacks.js';

export { COLLECTION_FORMATS };

const JOB_TTL_MS = 30 * 60 * 1000;
const CHUNK = 1000;
const MAX_ROWS = 100_000;

const badRequest = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });

// ── Card index ───────────────────────────────────────────────────────────────

let index = null; // { builtAt, byName, byCard, bySetNumber, byScryfall, setCodes, setByName, setNames }

/** Everything matching needs, loaded once (about a second) and reused for 10 minutes. */
function cardIndex() {
  if (index && Date.now() - index.builtAt < 10 * 60 * 1000) return index;
  const db = getDb();
  const byName = new Map();
  const faces = [];
  for (const c of db.prepare('SELECT id, name FROM cards').iterate()) {
    byName.set(normalizeName(c.name), c.id);
    if (c.name.includes(' // ')) faces.push(c);
  }
  // Faces only where no card has that name outright ("Fire" stays Fire, not Fire // Ice)
  for (const c of faces) {
    for (const face of c.name.split(' // ')) {
      const key = normalizeName(face);
      if (!byName.has(key)) byName.set(key, c.id);
    }
  }

  const byCard = new Map();
  const bySetNumber = new Map();
  const byScryfall = new Map();
  // Double-faced cards have a row per face for one physical printing: keep the lowest id
  for (const p of db.prepare('SELECT id, card_id, set_code, collector_number, scryfall_id FROM printings ORDER BY id').iterate()) {
    const set = String(p.set_code || '').toUpperCase();
    const cn = normalizeNumber(p.collector_number);
    const entry = { id: p.id, cardId: p.card_id, set, cn: p.collector_number };
    if (!byCard.has(p.card_id)) byCard.set(p.card_id, []);
    const list = byCard.get(p.card_id);
    if (!list.some((x) => x.set === set && normalizeNumber(x.cn) === cn)) list.push(entry);
    const key = `${set}|${cn}`;
    if (!bySetNumber.has(key)) bySetNumber.set(key, []);
    const atNumber = bySetNumber.get(key);
    if (!atNumber.some((x) => x.cardId === p.card_id)) atNumber.push(entry);
    if (p.scryfall_id && !byScryfall.has(p.scryfall_id)) byScryfall.set(p.scryfall_id, entry);
  }

  const setCodes = new Set();
  const setByName = new Map();
  const setNames = new Map();
  for (const s of db.prepare('SELECT code, name FROM sets').iterate()) {
    const code = String(s.code).toUpperCase();
    setCodes.add(code);
    setNames.set(code, s.name);
    setByName.set(s.name.toLowerCase(), code);
  }
  index = { builtAt: Date.now(), byName, byCard, bySetNumber, byScryfall, setCodes, setByName, setNames };
  index.orderPrintings = (cardId) => orderedPrintings(cardId, index);
  return index;
}

const cardNames = new Map(); // card id -> name, filled as rows match
function cardName(cardId) {
  if (!cardNames.has(cardId)) cardNames.set(cardId, getDb().prepare('SELECT name FROM cards WHERE id = ?').get(cardId)?.name ?? null);
  return cardNames.get(cardId);
}

/** A card's printings in default-printing order (cheapest paper printing first). */
function orderedPrintings(cardId, idx) {
  const order = getDb().prepare(`SELECT p.id FROM printings p WHERE p.card_id = ? ORDER BY ${defaultPrintingOrderSql()}`).all(cardId).map((r) => r.id);
  const rank = new Map(order.map((id, i) => [id, i]));
  return [...(idx.byCard.get(cardId) || [])].sort((a, b) => (rank.get(a.id) ?? 1e9) - (rank.get(b.id) ?? 1e9));
}

// ── Jobs ─────────────────────────────────────────────────────────────────────

const jobs = new Map();

function pruneJobs() {
  const now = Date.now();
  for (const [id, job] of jobs) if (now - job.createdAt > JOB_TTL_MS) jobs.delete(id);
}

function ownJob(userId, jobId) {
  pruneJobs();
  const job = jobs.get(jobId);
  if (!job || job.userId !== userId) throw badRequest('Import not found or expired. Start the preview again.', 404);
  return job;
}

function summarize(job) {
  const counts = { matched: 0, ambiguous: 0, unmatched: 0, skipped: job.skipped.length };
  const copiesBy = { matched: 0, ambiguous: 0, unmatched: 0 };
  for (const r of job.rows) {
    if (!r.status) continue;
    counts[r.status]++;
    copiesBy[r.status] += r.quantity;
  }
  return { rows: job.rows.length, copies: copiesBy.matched + copiesBy.ambiguous, ...counts, copiesByStatus: copiesBy };
}

function jobView(job) {
  return {
    id: job.id,
    status: job.status,
    phase: job.phase,
    done: job.done,
    total: job.rows.length,
    percent: job.rows.length ? Math.floor((job.done / job.rows.length) * 100) : 100,
    format: job.format,
    fileName: job.fileName,
    summary: summarize(job),
    current: job.current,
    error: job.error,
    result: job.result,
  };
}

async function runMatching(job) {
  try {
    job.phase = 'Loading card data';
    await new Promise((r) => setImmediate(r));
    const idx = cardIndex();
    job.phase = 'Matching cards';
    for (let i = 0; i < job.rows.length; i += CHUNK) {
      for (const row of job.rows.slice(i, i + CHUNK)) Object.assign(row, matchRow(row, idx));
      job.done = Math.min(i + CHUNK, job.rows.length);
      await new Promise((r) => setImmediate(r)); // let other requests in
    }
    job.phase = 'Ready';
    job.status = 'ready';
  } catch (err) {
    job.status = 'failed';
    job.error = err.message;
    console.error('Collection import matching failed:', err);
  }
}

/** Parse a file and start matching it. Returns the job (poll getJob for progress). */
export function startPreview(userId, { text, format = null, fileName = null } = {}) {
  if (typeof text !== 'string' || !text.trim()) throw badRequest('Send the file contents as text');
  const parsed = parseCollectionCsv(text, { formatId: format || null });
  if (parsed.error) throw badRequest(parsed.error);
  if (!parsed.rows.length) throw badRequest(`No cards found (${parsed.skipped.length} rows skipped)`);
  if (parsed.rows.length > MAX_ROWS) throw badRequest(`At most ${MAX_ROWS} rows per import`);
  pruneJobs();
  // One preview per user at a time is plenty; drop older ones
  for (const [id, job] of jobs) if (job.userId === userId && job.status !== 'committing') jobs.delete(id);
  const job = {
    id: crypto.randomUUID(),
    userId,
    createdAt: Date.now(),
    status: 'matching',
    phase: 'Starting',
    done: 0,
    format: parsed.format,
    fileName: fileName ? String(fileName).slice(0, 200) : null,
    headers: parsed.headers,
    rows: parsed.rows.map((r) => ({ ...r, status: null })),
    skipped: parsed.skipped,
    current: currentCollectionSize(userId),
    error: null,
    result: null,
  };
  jobs.set(job.id, job);
  runMatching(job);
  return jobView(job);
}

export function getJob(userId, jobId) {
  return jobView(ownJob(userId, jobId));
}

/** A page of a job's rows, filtered by status ('matched' | 'ambiguous' | 'unmatched' | 'skipped'). */
export function getJobRows(userId, jobId, { status = 'all', offset = 0, limit = 100, q = '' } = {}) {
  const job = ownJob(userId, jobId);
  const query = String(q || '').trim().toLowerCase();
  const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 100, 1), 500);
  const safeOffset = Math.max(parseInt(offset, 10) || 0, 0);
  if (status === 'skipped') {
    const list = job.skipped.filter((s) => !query || String(s.name || '').toLowerCase().includes(query));
    return { total: list.length, rows: list.slice(safeOffset, safeOffset + safeLimit) };
  }
  const list = job.rows.filter((r) => (status === 'all' || r.status === status) && (!query || String(r.name || '').toLowerCase().includes(query)));
  return {
    total: list.length,
    rows: list.slice(safeOffset, safeOffset + safeLimit).map((r) => {
      const printing = r.printingId ? r.candidates?.find((c) => c.id === r.printingId) : null;
      return {
        line: r.line, name: r.name, setCode: r.setCode, setName: r.setName, collectorNumber: r.collectorNumber,
        quantity: r.quantity, finish: r.finish, condition: r.condition, language: r.language, purchasePrice: r.purchasePrice, currency: r.currency,
        location: r.location, status: r.status, note: r.note || null, printingId: r.printingId,
        cardName: r.cardId ? cardName(r.cardId) : null,
        printing: printing || (r.printingId ? printingLabel(r.printingId) : null),
        candidates: r.status === 'ambiguous' ? r.candidates : undefined,
      };
    }),
  };
}

function printingLabel(printingId) {
  const p = getDb().prepare('SELECT p.id, p.set_code, p.collector_number, s.name AS set_name FROM printings p LEFT JOIN sets s ON s.code = p.set_code WHERE p.id = ?').get(printingId);
  return p ? { id: p.id, set: String(p.set_code).toUpperCase(), set_name: p.set_name || p.set_code, cn: p.collector_number } : null;
}

function currentCollectionSize(userId) {
  const r = getDb().prepare(
    `SELECT COALESCE(SUM(op.quantity), 0) AS copies, COUNT(DISTINCT p.card_id) AS cards
     FROM owned_printings op JOIN printings p ON p.id = op.printing_id WHERE op.user_id = ?`
  ).get(userId);
  return { copies: r.copies, cards: r.cards };
}

// ── Writing ──────────────────────────────────────────────────────────────────

function snapshotBeforeReplace(userId) {
  try {
    const __dirname = path.dirname(fileURLToPath(import.meta.url));
    const dir = path.join(process.env.DATA_PATH || path.join(__dirname, '../../data'), 'backups');
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const filename = `pre-import-user${userId}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
    exportBackupToFile(createBackup(userId), path.join(dir, filename));
    // Keep the last few of each user's
    const mine = fs.readdirSync(dir).filter((f) => f.startsWith(`pre-import-user${userId}-`)).sort();
    for (const old of mine.slice(0, -3)) fs.unlinkSync(path.join(dir, old));
    return filename;
  } catch (err) {
    throw badRequest(`Could not save a backup before replacing your collection: ${err.message}`, 500);
  }
}

/**
 * Write a previewed import. options: { mode: 'merge' | 'replace', picks: { line: printingId },
 * exclude: [line], includeAmbiguous (default true: ambiguous rows use their preselected printing),
 * fillDecks (default true: decks missing copies take the new ones, oldest deck first) }.
 * Replace saves a backup of the user's data first, then swaps the whole collection out.
 */
export function commitImport(userId, jobId, options = {}) {
  const job = ownJob(userId, jobId);
  if (job.status !== 'ready') throw badRequest(job.status === 'done' ? 'This import was already written' : 'Matching is not finished yet', 409);
  const mode = options.mode === 'replace' ? 'replace' : 'merge';
  const picks = options.picks && typeof options.picks === 'object' ? options.picks : {};
  const exclude = new Set((options.exclude || []).map(Number));
  const includeAmbiguous = options.includeAmbiguous !== false;
  const db = getDb();

  // Apply picks (only to printings of the row's own card)
  const rows = [];
  for (const r of job.rows) {
    if (exclude.has(r.line) || r.status === 'unmatched') continue;
    if (r.status === 'ambiguous' && !includeAmbiguous && picks[r.line] == null) continue;
    let printingId = r.printingId;
    const pick = Number(picks[r.line]);
    if (picks[r.line] != null && Number.isInteger(pick)) {
      const p = db.prepare('SELECT id, card_id FROM printings WHERE id = ?').get(pick);
      if (p && p.card_id === r.cardId) printingId = p.id;
    }
    if (printingId) rows.push({ ...r, printingId });
  }
  if (!rows.length && mode === 'merge') throw badRequest('Nothing to import');

  const groups = groupForWrite(rows);

  job.status = 'committing';
  const backupFile = mode === 'replace' ? snapshotBeforeReplace(userId) : null;

  // Locations come in by name: reuse the user's location with that name, or make one
  const findLocation = db.prepare('SELECT id FROM storage_locations WHERE user_id = ? AND lower(name) = lower(?) ORDER BY id LIMIT 1');
  const nextOrder = db.prepare('SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM storage_locations WHERE user_id = ?');
  const makeLocation = db.prepare("INSERT INTO storage_locations (user_id, name, kind, sort_order) VALUES (?, ?, 'other', ?)");
  const locationIds = new Map();
  const locationId = (name) => {
    if (!name) return null;
    const key = name.toLowerCase();
    if (!locationIds.has(key)) {
      const found = findLocation.get(userId, name);
      locationIds.set(key, found ? found.id : Number(makeLocation.run(userId, name, nextOrder.get(userId).n).lastInsertRowid));
    }
    return locationIds.get(key);
  };
  const markOwned = db.prepare(
    `INSERT INTO owned_cards (user_id, card_id, quantity) VALUES (?, ?, 1)
     ON CONFLICT(user_id, card_id) DO UPDATE SET quantity = 1`
  );

  let result;
  try {
    result = db.transaction(() => {
      const before = currentCollectionSize(userId);
      if (mode === 'replace') {
        db.prepare('DELETE FROM owned_printings WHERE user_id = ?').run(userId);
        db.prepare('DELETE FROM owned_cards WHERE user_id = ?').run(userId);
      }
      const cards = new Set();
      let copies = 0;
      for (const g of groups) {
        addToStack(db, {
          userId, printingId: g.printingId, finish: g.finish, quantity: g.quantity,
          condition: g.condition, language: g.language, locationId: locationId(g.location), purchasePrice: g.purchasePrice,
          purchaseCurrency: g.purchaseCurrency || currentPriceSource().currency,
        });
        markOwned.run(userId, g.cardId);
        cards.add(g.cardId);
        copies += g.quantity;
      }
      const released = releaseExcess(db, userId);
      let filled = 0;
      if (options.fillDecks !== false) {
        for (const d of db.prepare('SELECT id FROM decks WHERE user_id = ? ORDER BY created_at, id').all(userId)) filled += fillDeck(db, userId, d.id);
      }
      return { mode, copies, cards: cards.size, rowsWritten: groups.length, released, filled, before, after: currentCollectionSize(userId),
        locationsUsed: locationIds.size };
    })();
  } catch (err) {
    job.status = 'ready';
    throw err;
  }

  const summary = summarize(job);
  job.status = 'done';
  job.result = { ...result, backupFile, skipped: summary.skipped, unmatched: summary.unmatched, excluded: exclude.size };
  emit(userId, 'inventory.added', {
    source: job.format?.id || 'csv',
    mode,
    copies: result.copies,
    cards: result.cards,
    unmatched: summary.unmatched,
  });
  return job.result;
}
