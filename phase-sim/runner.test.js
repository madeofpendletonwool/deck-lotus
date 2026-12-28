import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { parseJob } from './job.js';
import { SimQueue } from './queue.js';

const FAKE = fileURLToPath(new URL('./fakeSim.js', import.meta.url));
const newQueue = (options) => new SimQueue({ command: [process.execPath, FAKE], timeoutSecs: 1, graceMs: 200, ...options });
const job = (plan = {}, games = 4) => ({
  format: 'constructed',
  difficulty: 'Easy',
  decks: [{ main: [{ name: JSON.stringify(plan), count: 60 }], commander: [] }, { main: [{ name: 'Island', count: 60 }], commander: [] }],
  games: Array.from({ length: games }, (_, game) => ({ game, seed: game, seat: 0, table: [0, 1] })),
});
const over = async (queue, id, states = ['done', 'failed', 'cancelled']) => {
  for (let i = 0; i < 1000; i++) {
    const view = queue.view(id);
    if (states.includes(view.state)) return view;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error('took too long');
};
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test('jobs run one after another and keep only results', async () => {
  const queue = newQueue();
  const [a, b] = [queue.add(job()), queue.add(job({}, 2))];
  assert.equal(queue.view(b.id).position, 2);
  const first = await over(queue, a.id);
  assert.equal(first.state, 'done');
  assert.deepEqual(first.results.map((r) => r.game), [0, 1, 2, 3]);
  assert.equal(queue.view(a.id, 3).results.length, 1);
  assert.equal((await over(queue, b.id)).played, 2);
  assert.ok(queue.view(b.id).started_at >= first.finished_at);
  assert.equal(queue.current, null);
});

test('a process that dies loses its game, not the job', async () => {
  const queue = newQueue();
  const { state, results } = await over(queue, queue.add(job({ die: 1 })).id);
  assert.equal(state, 'done');
  assert.deepEqual(results.map((r) => [r.game, r.outcome]), [[0, 'win'], [1, 'crashed'], [2, 'win'], [3, 'win']]);
});

test('a hung game is cut off and the rest go on', async () => {
  const queue = newQueue();
  const { state, results } = await over(queue, queue.add(job({ hang: 2 })).id);
  assert.equal(state, 'done');
  assert.deepEqual(results.map((r) => r.outcome), ['win', 'win', 'unfinished', 'win']);
  assert.equal(results[2].reason, 'timeout');
});

test('a hung game does not take the game beside it along', async () => {
  const queue = newQueue();
  const { results } = await over(queue, queue.add(job({ hang: 2, beside: 3 })).id);
  assert.deepEqual(results.map((r) => [r.game, r.outcome]), [[0, 'win'], [1, 'win'], [2, 'unfinished'], [3, 'win']]);
});

test('cancelling kills the process and lets the next job start', async () => {
  const queue = newQueue({ timeoutSecs: 60 });
  const { id } = queue.add(job({ slow: 100 }, 100));
  const next = queue.add(job());
  await over(queue, id, ['running']);
  while (!queue.view(id).played) await new Promise((r) => setTimeout(r, 20));
  const { pid } = queue.jobs.get(id).child;
  assert.ok(alive(pid));
  assert.equal(queue.cancel(id), true);
  assert.equal(queue.view(id).state, 'cancelled');
  assert.equal((await over(queue, next.id)).state, 'done');
  assert.equal(alive(pid), false);
  assert.equal(queue.cancel('nope'), false);
});

test('a queued job can be cancelled before it starts, and closing stops everything', async () => {
  const queue = newQueue({ timeoutSecs: 60 });
  const running = queue.add(job({ slow: 50 }, 100));
  const waiting = queue.add(job());
  await over(queue, running.id, ['running']);
  queue.cancel(waiting.id);
  assert.equal(queue.view(waiting.id).played, 0);
  const { pid } = queue.jobs.get(running.id).child;
  queue.close();
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(alive(pid), false);
});

test('failures to start are explained', async () => {
  const queue = newQueue();
  assert.match((await over(queue, queue.add(job({ refuse: true })).id)).error, /no such commander/);
  assert.match((await over(queue, queue.add(job({ illegal: true })).id)).error, /CPU lacks an instruction/);
  const missing = newQueue({ command: ['/no/such/program'] });
  assert.match((await over(missing, missing.add(job()).id)).error, /didn't start/);
});

test('the queue has a limit', () => {
  const queue = newQueue({ maxQueue: 1 });
  queue.add(job());
  assert.throws(() => queue.add(job()), { statusCode: 429 });
  queue.close();
});

test('parseJob rebuilds jobs from known fields and refuses the rest', () => {
  const clean = parseJob({ ...job(), command: 'rm', threads: 99, decks: job().decks.map((d) => ({ ...d, path: '/etc' })) }, { maxGames: 10 });
  assert.deepEqual(Object.keys(clean), ['format', 'difficulty', 'decks', 'games']);
  assert.deepEqual(Object.keys(clean.decks[0]), ['main', 'commander']);
  const refused = (change) => assert.throws(() => parseJob({ ...job(), ...change }, { maxGames: 10 }), { statusCode: 400 }, JSON.stringify(change));
  refused({ format: 'cube' });
  refused({ format: 'constructor' });
  refused({ difficulty: 'Impossible' });
  refused({ decks: [] });
  refused({ decks: [{ main: [{ name: 'A\nB', count: 1 }] }, job().decks[1]] });
  refused({ decks: [{ main: [{ name: 'Forest', count: 1e9 }] }, job().decks[1]] });
  refused({ games: job({}, 11).games });
  refused({ games: [{ game: 0, seed: 1, seat: 0, table: [0, 7] }] });
  refused({ games: [{ game: 0, seed: 1, seat: 0, table: [0, 1, 1] }] });
  refused({ games: [job().games[0], job().games[0]] });
  assert.throws(() => parseJob(null, { maxGames: 10 }), { statusCode: 400 });
});
