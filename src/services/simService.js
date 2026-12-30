/**
 * Deck simulations. A run is saved first, then sent to the runner (simRunner.js), and a loop
 * here copies its results back while it plays, so runs go on with the browser closed and survive
 * a restart on either side. What to play and what the results mean is in shared/simStats.js.
 */
import { randomInt } from 'node:crypto';
import db from '../db/connection.js';
import { phaseConfig } from '../utils/phaseConfig.js';
import { phaseCardName, toPhaseDeck } from '../../shared/phaseDeck.js';
import { formatLabel } from '../../shared/formats.js';
import { alignMain, byOpponent, compareArms, planGames, simFormat, simProblem, SIM_DIFFICULTIES, summarizeArm } from '../../shared/simStats.js';
import { deckSnapshot, getDeckVersions } from './deckService.js';
import { cancelJob, readJob, runnerFeeds, runnerInfo, submitJob } from './simRunner.js';

export const MAX_ACTIVE_PER_USER = 3;
const KEEP_PER_DECK = 50;
const MAX_OPPONENTS = 8;
const MIN_ROUNDS = 4;
const POLL_MS = 2000;
/** Times a run is sent again after the runner forgot it (it restarted). */
const MAX_SENDS = 4;
/** How long the runner may be unreachable before its runs are given up. */
const GIVE_UP_MS = 10 * 60_000;
/** Seconds a game takes on one core of a laptop, from a few games of each; used until there are real runs to go by. */
const GUESS_SECONDS = { pod: { Easy: 75, Medium: 330 }, commander: { Easy: 10, Medium: 26 }, constructed: { Easy: 3, Medium: 8 } };

const ACTIVE = `state IN ('queued', 'running')`;
const bad = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });
const parse = (raw, fallback) => {
  try {
    return JSON.parse(raw) ?? fallback;
  } catch {
    return fallback;
  }
};

function ownedDeck(deckId, userId) {
  const deck = db.get(`SELECT id, name, format FROM decks WHERE id = ? AND user_id = ?`, [deckId, userId]);
  if (!deck) throw bad('Deck not found', 404);
  return deck;
}

/** A saved list ({ cards, sideboard, commanders } by name) in Phase's shape. */
function phaseList(name, list, commanders = list.commanders) {
  const leads = new Set(commanders);
  return toPhaseDeck({
    name,
    cards: [
      ...list.cards.map(([card, quantity]) => ({ name: card, quantity, board_type: 'mainboard', is_commander: leads.has(card) })),
      ...list.sideboard.map(([card, quantity]) => ({ name: card, quantity, board_type: 'sideboard' })),
    ],
  });
}

/** The deck as it is now ('now'), or one of its saved versions, as { label, version_id, deck }. */
function deckArm(deck, userId, version) {
  const now = deckSnapshot(deck.id);
  if (version == null || version === 'now') return { label: 'Current list', version_id: null, deck: phaseList(deck.name, now) };
  const saved = getDeckVersions(deck.id, userId).find((v) => v.id === Number(version));
  if (!saved) throw bad('That saved version no longer exists', 404);
  // Early versions didn't record commanders: use today's, where the old list has them
  const names = new Set(saved.cards.map(([card]) => card));
  const commanders = saved.commanders.length ? saved.commanders : now.commanders.filter((c) => names.has(c));
  return { label: saved.name, version_id: saved.id, deck: phaseList(deck.name, saved, commanders) };
}

/** Feeds with decks for a format, each deck in Phase's shape with its commander apart. */
function feedsFor(feeds, formatId) {
  const how = simFormat(formatId);
  if (!how) return [];
  return feeds
    .filter((f) => f.format === (how.commander ? 'commander' : formatId))
    .map((f) => ({ ...f, decks: f.decks.map((d) => (how.commander ? feedCommanderDeck(d) : { ...d, commander: undefined })).filter((d) => !simProblem(d, formatId)) }))
    .filter((f) => f.decks.length);
}

/** Some feeds list the commander among the cards and only name the deck after it. */
function feedCommanderDeck(deck) {
  const commander = (deck.commander?.length ? deck.commander : [deck.name]).map(phaseCardName);
  const named = deck.commander?.length || deck.main.some((c) => phaseCardName(c.name) === commander[0]);
  return { ...deck, main: deck.main.filter((c) => !commander.includes(phaseCardName(c.name))), commander: named ? commander : [] };
}

/** What the Simulate form offers for a deck. Works with the runner down, saying so. */
export async function simOptions(deckId, userId) {
  const deck = ownedDeck(deckId, userId);
  const how = simFormat(deck.format);
  const versions = getDeckVersions(deck.id, userId).map((v) => ({ id: v.id, name: v.name, kind: v.kind, created_at: v.created_at }));
  const out = {
    problem: simProblem(deckArm(deck, userId, 'now').deck, deck.format),
    pods: !!how?.pods,
    difficulties: SIM_DIFFICULTIES,
    min_rounds: MIN_ROUNDS,
    max_opponents: MAX_OPPONENTS,
    max_active: MAX_ACTIVE_PER_USER,
    versions,
    decks: [],
    feeds: [],
    runner: { ok: true },
  };
  if (!how) return out;
  out.decks = db.all(`SELECT id, name, format FROM decks WHERE user_id = ? AND id != ? ORDER BY name COLLATE NOCASE`, [userId, deck.id])
    .filter((d) => simFormat(d.format)?.format === how.format)
    .map((d) => ({ id: d.id, name: d.name, problem: simProblem(phaseList(d.name, deckSnapshot(d.id)), d.format) }));
  try {
    const [info, feeds] = await Promise.all([runnerInfo(), runnerFeeds()]);
    out.runner = { ok: true, max_games: info.limits.max_games, waiting: info.waiting + info.running, phase: info.phase?.ref || null };
    out.feeds = feedsFor(feeds, deck.format).map((f) => ({ id: f.id, name: f.name, updated: f.updated, decks: f.decks.map((d) => ({ name: d.name })) }));
    out.seconds_per_game = secondsPerGame(how, info.limits.threads);
  } catch (e) {
    out.runner = { ok: false, message: e.message };
  }
  return out;
}

/**
 * How long a game should take by table and difficulty, for an estimate: from recent runs on this
 * server where there are any, else a guess. Divided by the games the runner plays at once.
 */
function secondsPerGame(how, threads) {
  const out = {};
  for (const table of how.pods ? ['pod', 'duel'] : ['duel']) {
    out[table] = {};
    for (const { id } of SIM_DIFFICULTIES) {
      const times = db.all(
        `SELECT results FROM deck_sims WHERE state = 'done' AND pod = ? AND difficulty = ? AND format ${how.commander ? '!=' : '='} 'constructed' ORDER BY id DESC LIMIT 5`,
        [table === 'pod' ? 1 : 0, id]
      ).flatMap((r) => parse(r.results, [])).map((r) => r.ms / 1000).filter((s) => s > 0);
      const guess = GUESS_SECONDS[table === 'pod' ? 'pod' : how.commander ? 'commander' : 'constructed'][id];
      out[table][id] = (times.length ? times.reduce((a, b) => a + b, 0) / times.length : guess) / Math.max(1, threads || 1);
    }
  }
  return out;
}

async function opponentDecks(wanted, deck, userId) {
  const feeds = wanted.some((o) => o?.type === 'feed') ? feedsFor(await runnerFeeds(), deck.format) : [];
  const how = simFormat(deck.format);
  return wanted.map((o) => {
    if (o?.type === 'deck') {
      const other = ownedDeck(Number(o.id), userId);
      const list = phaseList(other.name, deckSnapshot(other.id));
      const problem = simFormat(other.format)?.format !== how.format ? `It isn't a ${formatLabel(deck.format)} deck` : simProblem(list, other.format);
      if (problem) throw bad(`${other.name}: ${problem}`);
      return { label: other.name, source: 'Your deck', deck: list };
    }
    const feed = feeds.find((f) => f.id === o?.feed);
    const found = feed?.decks.find((d) => d.name === o.name);
    if (!found) throw bad('Pick opponents from the list');
    return { label: found.name, source: feed.name, deck: found };
  });
}

/**
 * Start a run.
 * body: { deckId, versions?: ['now' | id] (one, or two to compare), opponents: [{ type: 'deck', id }
 *         | { type: 'feed', feed, name }], pod?, rounds, difficulty }
 */
export async function createSim(userId, body) {
  const deck = ownedDeck(Number(body.deckId), userId);
  const how = simFormat(deck.format);
  const versions = Array.isArray(body.versions) && body.versions.length ? body.versions.slice(0, 2) : ['now'];
  const arms = versions.map((v) => deckArm(deck, userId, v));
  for (const arm of arms) {
    const problem = simProblem(arm.deck, deck.format);
    if (problem) throw bad(arms.length > 1 ? `${arm.label}: ${problem}` : problem);
  }
  const pod = !!body.pod && how.pods;
  const wanted = Array.isArray(body.opponents) ? body.opponents : [];
  if (!wanted.length) throw bad('Pick at least one opponent');
  if (pod && wanted.length > 3) throw bad('A pod seats three opponents');
  if (pod && wanted.length < 2) throw bad('A pod needs at least two opponents');
  if (wanted.length > MAX_OPPONENTS) throw bad(`Pick at most ${MAX_OPPONENTS} opponents`);
  if (!SIM_DIFFICULTIES.some((d) => d.id === body.difficulty)) throw bad('Pick a difficulty');

  const { limits, phase } = await runnerInfo();
  const maxRounds = Math.floor(limits.max_games / arms.length);
  const rounds = Number(body.rounds);
  if (!Number.isInteger(rounds) || rounds < Math.min(MIN_ROUNDS, maxRounds) || rounds > maxRounds) {
    throw bad(`Games must be a number from ${Math.min(MIN_ROUNDS, maxRounds)} to ${maxRounds}`);
  }
  const opponents = await opponentDecks(wanted, deck, userId);

  // Line version B's cards up with version A's, so both draw alike from one seed
  if (arms.length === 2) arms[1].deck.main = alignMain(arms[0].deck.main, arms[1].deck.main);
  const decks = [...arms, ...opponents].map(({ deck: d }) => ({ main: d.main.map(({ name, count }) => ({ name, count })), commander: d.commander || [] }));
  if (arms.length === 2 && JSON.stringify(decks[0]) === JSON.stringify(decks[1])) throw bad('Those two versions are the same list');

  // Nothing awaits between counting and inserting, so two requests can't both take the last place
  const { n } = db.get(`SELECT COUNT(*) AS n FROM deck_sims WHERE user_id = ? AND ${ACTIVE}`, [userId]);
  if (n >= MAX_ACTIVE_PER_USER) throw bad(`You can have ${MAX_ACTIVE_PER_USER} simulations going at once. Wait for one to finish, or stop it.`, 429);
  const info = db.run(
    `INSERT INTO deck_sims (user_id, deck_id, format, difficulty, pod, rounds, seed, arms, opponents, decks, phase_version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [userId, deck.id, how.format, body.difficulty, pod ? 1 : 0, rounds, randomInt(1, 2 ** 40),
      JSON.stringify(arms.map(({ label, version_id }) => ({ label, version_id }))),
      JSON.stringify(opponents.map(({ label, source }) => ({ label, source }))), JSON.stringify(decks), phase?.ref || null]
  );
  const id = Number(info.lastInsertRowid);
  try {
    await send(db.get(`SELECT * FROM deck_sims WHERE id = ?`, [id]));
  } catch (e) {
    db.run(`DELETE FROM deck_sims WHERE id = ?`, [id]);
    throw e;
  }
  db.run(
    `DELETE FROM deck_sims WHERE deck_id = ? AND NOT (${ACTIVE}) AND id NOT IN (SELECT id FROM deck_sims WHERE deck_id = ? ORDER BY id DESC LIMIT ?)`,
    [deck.id, deck.id, KEEP_PER_DECK]
  );
  wake();
  return getSim(id, userId);
}

const planOf = (row) => planGames({ arms: parse(row.arms, []).length, opponents: parse(row.opponents, []).length, rounds: row.rounds, pod: !!row.pod, seed: row.seed });

/** Runs being sent right now, so the polling loop doesn't send a new one a second time. */
const sending = new Set();

/** Give the runner the games a run still has to play. */
async function send(row) {
  if (sending.has(row.id)) return;
  sending.add(row.id);
  try {
    await submit(row);
  } finally {
    sending.delete(row.id);
  }
}

async function submit(row) {
  const played = new Set(parse(row.results, []).map((r) => r.game));
  const job = await submitJob({ format: row.format, difficulty: row.difficulty, decks: parse(row.decks, []), games: planOf(row).filter((g) => !played.has(g.game)) });
  const saved = db.run(`UPDATE deck_sims SET job_id = ?, synced = 0, sends = sends + 1 WHERE id = ? AND ${ACTIVE}`, [job.id, row.id]);
  if (!saved.changes) await cancelJob(job.id).catch(() => {}); // Stopped or deleted meanwhile
}

function present(row) {
  const arms = parse(row.arms, []);
  const opponents = parse(row.opponents, []);
  const results = parse(row.results, []);
  const shape = { arms: arms.length, opponents: opponents.length, pod: !!row.pod };
  const players = row.pod ? opponents.length + 1 : 2;
  const coverage = parse(row.coverage, null);
  const cards = (i) => (coverage?.[i] ? { unknown: coverage[i].unknown || [], partial: coverage[i].partial || [] } : null);
  return {
    id: row.id,
    deck_id: row.deck_id,
    state: row.state,
    error: row.error,
    difficulty: row.difficulty,
    pod: !!row.pod,
    players,
    rounds: row.rounds,
    played: results.length,
    total: row.rounds * arms.length,
    phase_version: row.phase_version,
    created_at: row.created_at,
    started_at: row.started_at,
    finished_at: row.finished_at,
    arms: arms.map((a, arm) => ({ ...a, cards: cards(arm), ...summarizeArm(results, { arms: arms.length, arm, players }), against: byOpponent(results, { ...shape, arm }) })),
    opponents: opponents.map((o, i) => ({ ...o, cards: cards(arms.length + i) })),
    compare: arms.length === 2 ? compareArms(results) : null,
  };
}

function ownedSim(id, userId) {
  const row = db.get(`SELECT * FROM deck_sims WHERE id = ? AND user_id = ?`, [id, userId]);
  if (!row) throw bad('Simulation not found', 404);
  return row;
}

export const getSim = (id, userId) => present(ownedSim(id, userId));

export function listSims(deckId, userId) {
  ownedDeck(deckId, userId);
  return db.all(`SELECT * FROM deck_sims WHERE deck_id = ? AND user_id = ? ORDER BY id DESC`, [deckId, userId]).map(present);
}

/** Stop a run, keeping the games it finished. */
export function cancelSim(id, userId) {
  const row = ownedSim(id, userId);
  finish(row.id, 'cancelled');
  if (row.job_id) cancelJob(row.job_id).catch(() => {});
  return getSim(id, userId);
}

export function deleteSim(id, userId) {
  const row = ownedSim(id, userId);
  if (row.job_id) cancelJob(row.job_id).catch(() => {});
  db.run(`DELETE FROM deck_sims WHERE id = ?`, [row.id]);
}

function finish(id, state, error = null) {
  db.run(`UPDATE deck_sims SET state = ?, error = ?, decks = NULL, job_id = NULL, finished_at = CURRENT_TIMESTAMP WHERE id = ? AND ${ACTIVE}`, [state, error, id]);
}

/** Copy one run's news from the runner. */
async function sync(row) {
  if (!row.job_id) return send(row);
  let job;
  try {
    job = await readJob(row.job_id, row.synced);
  } catch (e) {
    if (e.statusCode !== 404) throw e;
    // The runner restarted and forgot it: send what's left
    if (row.sends >= MAX_SENDS) return finish(row.id, 'failed', 'The simulation runner kept restarting');
    return send(row);
  }
  const saved = db.get(`SELECT results, coverage FROM deck_sims WHERE id = ? AND job_id = ? AND ${ACTIVE}`, [row.id, row.job_id]);
  if (!saved) return undefined; // Stopped meanwhile
  const results = [...parse(saved.results, []), ...job.results];
  const over = ['done', 'failed', 'cancelled'].includes(job.state);
  db.run(
    `UPDATE deck_sims SET results = ?, synced = synced + ?, coverage = COALESCE(coverage, ?), state = ?, error = NULL,
            started_at = CASE WHEN ? THEN COALESCE(started_at, CURRENT_TIMESTAMP) ELSE started_at END WHERE id = ?`,
    [JSON.stringify(results), job.results.length, job.coverage ? JSON.stringify(job.coverage) : null, job.state === 'queued' ? 'queued' : 'running', job.state === 'queued' ? 0 : 1, row.id]
  );
  if (over) finish(row.id, job.state === 'cancelled' ? 'cancelled' : job.state, job.error);
  return undefined;
}

let timer = null;
let downSince = null;

async function tick() {
  const rows = db.all(`SELECT * FROM deck_sims WHERE ${ACTIVE} ORDER BY id`);
  for (const row of rows) {
    try {
      await sync(row);
      downSince = null;
    } catch (e) {
      if (e.statusCode === 503) {
        downSince ??= Date.now();
        const gone = Date.now() - downSince > GIVE_UP_MS;
        if (gone) finish(row.id, 'failed', e.message);
        else db.run(`UPDATE deck_sims SET error = ? WHERE id = ? AND ${ACTIVE}`, [`${e.message} Trying again.`, row.id]);
      } else if (e.statusCode !== 429) {
        finish(row.id, 'failed', e.message);
      }
    }
  }
}

/** Keep polling until no run is active. */
function wake() {
  if (timer) return;
  const loop = async () => {
    try {
      await tick();
    } catch (e) {
      console.error('Simulations:', e.message);
    }
    // Looked up after the tick: a run may have been added while it waited on the runner
    const more = db.get(`SELECT 1 FROM deck_sims WHERE ${ACTIVE} LIMIT 1`);
    timer = more ? setTimeout(loop, POLL_MS) : null;
    timer?.unref();
  };
  timer = setTimeout(loop, POLL_MS);
  timer.unref();
}

/** Pick up the runs that were going when the server stopped. */
export function setupSimulations() {
  if (phaseConfig().simUrl) wake();
}

export function simsForBackup(deckIds) {
  if (!deckIds.length) return { deck_sims: [] };
  return {
    deck_sims: db.all(
      `SELECT deck_id, state, format, difficulty, pod, rounds, seed, arms, opponents, results, coverage, error, phase_version, created_at, started_at, finished_at
       FROM deck_sims WHERE NOT (${ACTIVE}) AND deck_id IN (SELECT value FROM json_each(?)) ORDER BY id`,
      [JSON.stringify(deckIds)]
    ),
  };
}

/** Bring back finished runs for restored decks. Decks that have runs of their own keep those. */
export function restoreSims(data, deckIdMap, versionIdMap = new Map(), errors = []) {
  const has = db.prepare('SELECT 1 FROM deck_sims WHERE deck_id = ? LIMIT 1');
  const skip = new Set([...deckIdMap.keys()].filter((id) => has.get(deckIdMap.get(id))));
  const owner = db.prepare('SELECT user_id FROM decks WHERE id = ?');
  const insert = db.prepare(
    `INSERT INTO deck_sims (user_id, deck_id, state, format, difficulty, pod, rounds, seed, arms, opponents, results, coverage, error, phase_version, created_at, started_at, finished_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, CURRENT_TIMESTAMP), ?, ?)`
  );
  const listOf = (raw, min, max) => {
    const v = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!Array.isArray(v) || v.length < min || v.length > max || v.some((x) => !x || typeof x !== 'object')) throw new Error('not a list');
    return v;
  };
  const text = (v, max) => (v == null ? null : String(v).slice(0, max));
  let restored = 0;
  for (const s of Array.isArray(data?.deck_sims) ? data.deck_sims : []) {
    const deckId = deckIdMap.get(s.deck_id);
    if (deckId == null || skip.has(s.deck_id)) continue;
    try {
      if (!['done', 'failed', 'cancelled'].includes(s.state)) throw new Error(`bad state ${s.state}`);
      const arms = listOf(s.arms, 1, 2).map((a) => ({ label: text(a.label, 80) || 'List', version_id: versionIdMap.get(a.version_id) ?? null }));
      const opponents = listOf(s.opponents, 1, MAX_OPPONENTS).map((o) => ({ label: text(o.label, 200) || 'Opponent', source: text(o.source, 80) || '' }));
      insert.run(owner.get(deckId).user_id, deckId, s.state, text(s.format, 40), text(s.difficulty, 20), s.pod ? 1 : 0, Number(s.rounds) || 0, Number(s.seed) || 0,
        JSON.stringify(arms), JSON.stringify(opponents), JSON.stringify(listOf(s.results, 0, 10000)), s.coverage ? JSON.stringify(listOf(s.coverage, 0, 12)) : null,
        text(s.error, 500), text(s.phase_version, 40), s.created_at ?? null, s.started_at ?? null, s.finished_at ?? null);
      restored++;
    } catch (e) {
      errors.push(`Simulation: ${e.message}`);
    }
  }
  return restored;
}
