/**
 * What an operation (tournamentOps.js) did, in one line for the activity list: "Round 2, Ann against
 * Bob: 2-1 instead of 1-2". Who did it is stored beside it.
 */
import { holderOf, isTeam, podScores, seatOf, teamName } from './teams.js';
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

/** What a change did to who has a pod: ". Team A takes the pod, 5-2". */
function podText(before, after) {
  if (!isTeam(after)) return '';
  const [was, is] = [podScores(before), podScores(after)];
  const pod = is.find((s, i) => s.winner !== was[i].winner || s.drawn !== was[i].drawn);
  if (!pod) return '';
  const [name, score] = [is.length > 1 ? `pod ${pod.pod + 1}` : 'the pod', [Math.max(...pod.wins), Math.min(...pod.wins)].join('-')];
  if (pod.winner != null) return `. ${teamName(after, pod.winner)} takes ${name}, ${score}`;
  return pod.drawn ? `. ${name[0].toUpperCase()}${name.slice(1)} is a draw, ${score}` : `. ${name[0].toUpperCase()}${name.slice(1)} is open again`;
}

/** The line for `op`, or null when it isn't worth one (the clock, moving seats about). */
export function describeChange(before, after, op, actor) {
  const player = (id) => [...after.players, ...before.players].find((p) => p.id === Number(id));
  switch (op.type) {
    case 'result': case 'report': {
      const [a, b] = op.type === 'report' ? [actor.player, op.opponent] : [op.a, op.b];
      const find = (t) => t.matches.find((x) => x.round === Number(op.round) && x.seat_b != null && [x.seat_a, x.seat_b].includes(Number(a)) && [x.seat_a, x.seat_b].includes(Number(b)));
      // Played before a substitution that was entered first: until now the match was the substitute's
      const m = find(before) ?? { ...find(after), reported: false, other: null };
      const lost = before.matches.some((x) => inBracket(before, x.round) && x.round > m.round && x.reported && x.seat_b != null
        && !after.matches.some((y) => y.round === x.round && y.reported && y.seat_a === x.seat_a && y.seat_b === x.seat_b));
      return `${resultText(before, after, m)}${lost ? '. That cleared a later result' : ''}${podText(before, after)}`;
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
    case 'sub': {
      const { team, seat } = seatOf(before, Number(op.player));
      const into = player(holderOf(after.teams[team].seats[seat]));
      const back = before.teams[team].seats[seat].includes(into.id);
      return back ? `${into.name} is back in ${teamName(after, team)}, in place of ${player(op.player).name}` : `${into.name} took ${player(op.player).name}'s place in ${teamName(after, team)}`;
    }
    case 'team': {
      const i = after.teams.findIndex((x) => x.id === Number(op.team));
      return `Renamed ${teamName(before, i)} to ${teamName(after, i)}`;
    }
    case 'drop': if (isTeam(after)) return `${player(op.player).name} ${op.dropped ? 'left without a substitute' : 'is back'}${podText(before, after)}`;
      return `${op.dropped ? 'Dropped' : 'Returned'} ${player(op.player).name}`;
    case 'round': return isTeam(after) ? `Started the team draft: ${after.teams.length / 2 === 1 ? '1 pod' : `${after.teams.length / 2} pods`}` : after.format === 'single' ? 'Started the bracket' : `Started round ${progress(after).current}${op.extra ? ', one more than planned' : ''}`;
    case 'playoff': return `Started the top ${after.playoff.seeds.length} playoff`;
    case 'undo': return isTeam(before) ? 'Went back to setup' : before.playoff ? `Took back the ${before.format === 'single' ? 'bracket' : 'playoff'}` : `Took back round ${Number(op.round)}`;
    case 'finish': return 'Finished the tournament';
    case 'reopen': return 'Reopened the tournament';
    case 'settings': {
      const changed = Object.keys(after).filter((k) => text(after[k]) !== text(before[k]));
      const say = {
        name: () => `name ${after.name || 'removed'}`, format: () => ({ single: 'single elimination', team: 'team draft' }[after.format] ?? 'Swiss rounds'),
        timerMinutes: () => `${after.timerMinutes} minutes a round`, topCut: () => (after.topCut ? `top ${after.topCut} playoff` : 'no playoff'),
        rounds: () => (after.rounds ? `${after.rounds} rounds` : 'suggested number of rounds'), untimed: () => `${untimedOf(after) ? 'no clock' : 'clock'} in the ${isTeam(after) ? 'team draft' : 'bracket'}`,
        acrossTable: () => (after.acrossTable ? 'round 1 across the table' : 'round 1 at random'),
        round1Bye: () => (after.round1Bye === 'random' ? 'random round 1 bye' : 'last seat round 1 bye'),
        maxPodSize: () => (after.maxPodSize ? `max ${after.maxPodSize} per pod` : 'automatic pod size'),
        inPod: () => (after.inPod ? 'in-pod pairings only' : 'cross-pod pairings'),
      };
      const parts = changed.filter((k) => say[k]).map((k) => say[k]());
      return parts.length ? `Changed the settings: ${parts.join(', ')}` : null;
    }
    default: return null;
  }
}
