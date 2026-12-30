/**
 * What an operation (tournamentOps.js) did, in one line for the activity list: "Round 2, Ann against
 * Bob: 2-1 instead of 1-2". Who did it is stored beside it.
 */
import { inBracket, matchName, progress, scoreOf, untimedOf } from './tournament.js';

const list = (names) => (names.length > 4 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : names.join(', '));
const score = (s) => (s[0] === s[1] ? `draw ${s[0]}-${s[1]}` : `${s[0]}-${s[1]}`);
const text = (s) => JSON.stringify(s);

function resultText(before, after, m) {
  const name = (id) => after.players.find((p) => p.id === id)?.name ?? 'someone';
  const where = `${matchName(before, m.round)}, ${name(m.seat_a)} against ${name(m.seat_b)}`;
  const next = after.matches.find((x) => x.round === m.round && x.seat_a === m.seat_a && x.seat_b === m.seat_b);
  const [was, is] = [scoreOf(m), next && scoreOf(next)];
  if (!is) return `${where}: cleared the result ${was ? score(was) : ''}`.trim();
  if (next.other) {
    // A player's second opinion waits beside the score that stands; the organizer's takes its place
    const [mine, theirs] = text(is) === text(was) ? [next.other.score, is] : [is, next.other.score];
    return `${where}: ${score(mine)}, which doesn't match ${score(theirs)}`;
  }
  if (m.other) return `${where}: ${next.by === 'both' ? 'both agree on' : 'settled as'} ${score(is)}`;
  if (!was) return `${where}: ${score(is)}`;
  return text(is) === text(was) ? `${where}: confirmed ${score(is)}` : `${where}: ${score(is)} instead of ${score(was)}`;
}

/** The line for `op`, or null when it isn't worth one (the clock, moving seats about). */
export function describeChange(before, after, op, actor) {
  const player = (id) => [...after.players, ...before.players].find((p) => p.id === Number(id));
  switch (op.type) {
    case 'result': case 'report': {
      const [a, b] = op.type === 'report' ? [actor.player, op.opponent] : [op.a, op.b];
      const m = before.matches.find((x) => x.round === Number(op.round) && x.seat_b != null && [x.seat_a, x.seat_b].includes(Number(a)) && [x.seat_a, x.seat_b].includes(Number(b)));
      const lost = before.matches.some((x) => inBracket(before, x.round) && x.round > m.round && x.reported && x.seat_b != null
        && !after.matches.some((y) => y.round === x.round && y.reported && y.seat_a === x.seat_a && y.seat_b === x.seat_b));
      return `${resultText(before, after, m)}${lost ? '. That cleared a later result' : ''}`;
    }
    case 'add': {
      const added = after.players.filter((p) => !before.players.some((x) => x.id === p.id));
      const [first] = added;
      const names = list(added.map((p) => p.name));
      if (!first?.late) return `Added ${names}`;
      const m = after.matches.find((x) => x.round === first.late.from && [x.seat_a, x.seat_b].includes(first.id));
      const how = m ? `, playing ${player(m.seat_a === first.id ? m.seat_b : m.seat_a).name} in round ${m.round}` : `, from round ${first.late.from}`;
      return `Added ${names} late${how}${first.late.from > 1 ? `. Missed rounds ${first.late.losses ? 'count as losses' : "don't count as losses"}` : ''}`;
    }
    case 'remove': return `Removed ${player(op.player).name}`;
    case 'rename': return `Renamed ${before.players.find((p) => p.id === Number(op.player)).name} to ${player(op.player).name}`;
    case 'drop': return `${op.dropped ? 'Dropped' : 'Returned'} ${player(op.player).name}`;
    case 'round': return after.format === 'single' ? 'Started the bracket' : `Started round ${progress(after).current}${op.extra ? ', one more than planned' : ''}`;
    case 'playoff': return `Started the top ${after.playoff.seeds.length} playoff`;
    case 'undo': return before.playoff ? `Took back the ${before.format === 'single' ? 'bracket' : 'playoff'}` : `Took back round ${Number(op.round)}`;
    case 'finish': return 'Finished the tournament';
    case 'reopen': return 'Reopened the tournament';
    case 'settings': {
      const changed = Object.keys(after).filter((k) => text(after[k]) !== text(before[k]));
      const say = {
        name: () => `name ${after.name || 'removed'}`, format: () => (after.format === 'single' ? 'single elimination' : 'Swiss rounds'),
        timerMinutes: () => `${after.timerMinutes} minutes a round`, topCut: () => (after.topCut ? `top ${after.topCut} playoff` : 'no playoff'),
        rounds: () => (after.rounds ? `${after.rounds} rounds` : 'suggested number of rounds'), untimed: () => (untimedOf(after) ? 'no clock in the bracket' : 'clock in the bracket'),
        acrossTable: () => (after.acrossTable ? 'round 1 across the table' : 'round 1 at random'),
      };
      const parts = changed.filter((k) => say[k]).map((k) => say[k]());
      return parts.length ? `Changed the settings: ${parts.join(', ')}` : null;
    }
    default: return null;
  }
}
