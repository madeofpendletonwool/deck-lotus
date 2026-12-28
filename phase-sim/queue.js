/**
 * The job queue: one job at a time, each played by a deck-sim process that exists only while
 * the job runs. Nothing is written to disk, so a restart forgets every job; Deck Lotus notices
 * and sends the unplayed games again.
 */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import readline from 'node:readline';

/** Finished jobs kept for their caller to collect. */
const KEEP_FINISHED = 30;
const KEEP_MS = 60 * 60_000;
/** A single AI decision can't be interrupted from inside, so past this the process is killed. */
const GRACE_MS = 20_000;
/** Loading card data takes seconds; this is for a machine that is swapping badly. */
const LOAD_MS = 180_000;

const OVER = new Set(['done', 'failed', 'cancelled']);

export class SimQueue {
  /** @param options { command: [program, ...args], threads, timeoutSecs, maxQueue, log } */
  constructor({ command, threads = 1, timeoutSecs = 120, maxQueue = 20, graceMs = GRACE_MS, log = () => {} }) {
    Object.assign(this, { command, threads, timeoutSecs, maxQueue, graceMs, log });
    this.jobs = new Map();
    this.current = null;
    this.closed = false;
  }

  waiting() {
    return [...this.jobs.values()].filter((j) => j.state === 'queued');
  }

  add(job) {
    this.prune();
    if (this.waiting().length >= this.maxQueue) {
      throw Object.assign(new Error('The simulation queue is full. Try again later.'), { statusCode: 429 });
    }
    const entry = { id: randomUUID(), job, state: 'queued', results: [], coverage: null, error: null, loadMs: null, createdAt: Date.now(), startedAt: null, finishedAt: null };
    this.jobs.set(entry.id, entry);
    setImmediate(() => this.next());
    return entry;
  }

  /** What callers see. `since` skips results they already have. */
  view(id, since = 0) {
    const j = this.jobs.get(id);
    if (!j) return null;
    return {
      id: j.id,
      state: j.state,
      position: j.state === 'queued' ? this.waiting().indexOf(j) + 1 : 0,
      total: j.job.games.length,
      played: j.results.length,
      results: j.results.slice(since),
      coverage: j.coverage,
      error: j.error,
      load_ms: j.loadMs,
      started_at: j.startedAt,
      finished_at: j.finishedAt,
    };
  }

  cancel(id) {
    const j = this.jobs.get(id);
    if (!j) return false;
    if (!OVER.has(j.state)) this.finish(j, 'cancelled');
    return true;
  }

  finish(j, state, error = null) {
    j.state = state;
    j.error = error;
    j.finishedAt = Date.now();
    j.job = { ...j.job, decks: [] }; // Only the games are still needed, for the count
    j.child?.kill('SIGKILL');
    this.log(`job ${j.id} ${state}: ${j.results.length}/${j.job.games.length} games${error ? ` (${error})` : ''}`);
    if (this.current === j && !j.child) this.release(j);
  }

  release(j) {
    if (this.current === j) this.current = null;
    setImmediate(() => this.next());
  }

  prune() {
    const over = [...this.jobs.values()].filter((j) => OVER.has(j.state));
    over.forEach((j, i) => {
      if (i < over.length - KEEP_FINISHED || Date.now() - j.finishedAt > KEEP_MS) this.jobs.delete(j.id);
    });
  }

  next() {
    if (this.current || this.closed) return;
    const j = this.waiting()[0];
    if (!j) return;
    this.current = j;
    j.state = 'running';
    j.startedAt = Date.now();
    this.launch(j, j.job.games);
  }

  /**
   * Play `games` in a fresh process. A panic inside a game is caught by deck-sim, which carries
   * on; when the process itself dies (out of memory, stack overflow), the games it was playing are
   * recorded as lost and a new process plays the rest. When it hangs, only the hung game is.
   */
  launch(j, games) {
    const [program, ...args] = this.command;
    const playing = new Map(); // game → when it began
    let ready = false;
    let hung = false;
    let errors = '';
    let refused = null;
    const child = spawn(program, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    j.child = child;
    try {
      if (child.pid) os.setPriority(child.pid, 19); // Threads started later inherit it
    } catch { /* not allowed here, or already gone */ }
    child.stdin.on('error', () => {}); // The exit handler says what went wrong
    child.stdin.end(JSON.stringify({ ...j.job, games, threads: Math.min(this.threads, games.length), timeout_secs: this.timeoutSecs }));
    child.stderr.on('data', (d) => { errors = (errors + d).slice(-2000); });

    const began = Date.now();
    const watchdog = setInterval(() => {
      const late = [...playing].filter(([, at]) => Date.now() - at > this.timeoutSecs * 1000 + this.graceMs);
      if (late.length || (!ready && Date.now() - began > LOAD_MS)) {
        // The other games did nothing wrong: they are left out of the results, so they get replayed
        if (late.length) for (const game of [...playing.keys()]) if (!late.some(([g]) => g === game)) playing.delete(game);
        hung = true;
        child.kill('SIGKILL');
      }
    }, Math.min(1000, this.graceMs));

    readline.createInterface({ input: child.stdout }).on('line', (line) => {
      if (OVER.has(j.state)) return;
      let e;
      try {
        e = JSON.parse(line);
      } catch {
        return;
      }
      if (e.event === 'ready') {
        ready = true;
        j.coverage ??= e.decks;
        j.loadMs ??= e.load_ms;
      } else if (e.event === 'start') {
        if (!hung) playing.set(e.game, Date.now());
      } else if (e.event === 'game') {
        playing.delete(e.game);
        const { event, ...result } = e;
        j.results.push(result);
      } else if (e.event === 'error') {
        refused = e.message; // It explains itself, unlike a crash
      }
    });

    let settled = false;
    const over = (why) => {
      if (settled) return;
      settled = true;
      clearInterval(watchdog);
      j.child = null;
      if (OVER.has(j.state)) return this.release(j);
      if (/^(SIGILL|exit code 132)$/.test(why)) return this.finish(j, 'failed', 'This CPU lacks an instruction the build needs. Rebuild the runner for this machine.');
      if (refused) return this.finish(j, 'failed', refused);
      if (!ready) return this.finish(j, 'failed', `The simulator didn't start: ${errors.trim() || why}`);
      for (const [game, at] of playing) {
        j.results.push({ game, outcome: hung ? 'unfinished' : 'crashed', reason: hung ? 'timeout' : 'died', winner: null, first: null, turns: null, ms: Date.now() - at });
      }
      const played = new Set(j.results.map((r) => r.game));
      const left = games.filter((g) => !played.has(g.game));
      if (!left.length) return this.finish(j, 'done');
      // Every restart must get somewhere, or a broken simulator would loop forever
      if (!playing.size) return this.finish(j, 'failed', `The simulator stopped: ${errors.trim() || why}`);
      this.log(`job ${j.id}: simulator ${hung ? 'hung' : `died (${why})`}, ${left.length} games left`);
      this.launch(j, left);
    };
    child.on('error', (e) => over(e.message));
    // 'close' comes after the last output line has been read
    child.on('close', (code, signal) => setImmediate(over, signal || `exit code ${code}`));
  }

  /** Stop everything, for shutdown. */
  close() {
    this.closed = true;
    for (const j of this.jobs.values()) if (!OVER.has(j.state)) this.finish(j, 'cancelled');
  }
}
