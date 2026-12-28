// Stands in for deck-sim in the runner's tests: same input and output, and each game does what
// the first card of its first deck says.
import fs from 'node:fs';

const job = JSON.parse(fs.readFileSync(0, 'utf8'));
const say = (e) => fs.writeSync(1, `${JSON.stringify(e)}\n`);
const plan = JSON.parse(job.decks[0].main[0].name);
if (plan.refuse) {
  say({ event: 'error', message: 'no such commander' });
  process.exit(2);
}
if (plan.illegal) process.kill(process.pid, 'SIGILL');
say({ event: 'ready', load_ms: 1, decks: job.decks.map(() => ({ unknown: [], partial: [] })) });
for (const g of job.games) {
  say({ event: 'start', game: g.game });
  if (plan.die === g.game) process.kill(process.pid, 'SIGKILL');
  if (plan.hang === g.game) {
    if (plan.beside) setTimeout(() => say({ event: 'start', game: plan.beside }), 700);
    await new Promise(() => setInterval(() => {}, 1000));
  }
  if (plan.slow) await new Promise((r) => setTimeout(r, plan.slow));
  say({ event: 'game', game: g.game, outcome: 'win', winner: g.table[0], first: 0, turns: 8, ms: 5 });
}
say({ event: 'done' });
