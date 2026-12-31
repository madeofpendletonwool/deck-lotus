/**
 * One player's side of a tournament, for the match history of the account linked to them:
 *
 * { name, event: the event it was part of | null, date, player: their name, players: how many, format, phase, place: { from, to } | null,
 *   team: { name, against, score: [their match wins, the others'], result: 'win' | 'loss' | 'draw' | null
 *           while it's open } | null,         in a team draft, instead of a place
 *   matches: [{ round, stage: 'Round 2' | 'Semifinal', opponent: name | null, score: [mine, theirs,
 *               draws] | null, result }] }
 *
 * `result`: 'win' | 'loss' | 'draw', which make up the record; 'bye', 'walkover' (the opponent had
 * dropped out) and 'left' (this player had), which nobody played, so they don't; 'disputed' while two
 * scores disagree; and null for a match without a result.
 */
import { bracketOf } from './bracket.js';
import { isTeam, podScore, seatOf, teamName, walkover } from './teams.js';
import { inBracket, matchName, placesOf, scoreOf } from './tournament.js';

export const PLAYED = ['win', 'loss', 'draw'];
const RESULTS = [...PLAYED, 'bye', 'walkover', 'left', 'disputed'];

export function historyOf(t, playerId, date = null) {
  const me = t.players.find((p) => p.id === playerId);
  if (!me) return null;
  const names = new Map(t.players.map((p) => [p.id, p.name]));
  const slots = t.playoff ? bracketOf(t).flat() : [];
  const matches = t.matches.filter((m) => [m.seat_a, m.seat_b].includes(playerId)).map((m) => {
    const mine = m.seat_a === playerId;
    const slot = inBracket(t, m.round) && slots.find((s) => s.round === m.round && s.match && s.a === m.seat_a);
    const s = m.other || m.seat_b == null ? null : scoreOf(m);
    const score = s && !mine ? [s[1], s[0], s[2]] : s;
    let result = null;
    if (m.seat_b == null) result = 'bye';
    else if (m.other) result = 'disputed';
    else if (score) result = score[0] > score[1] ? 'win' : score[0] < score[1] ? 'loss' : 'draw';
    else if (slot?.walkover || (isTeam(t) && walkover(t, m))) result = me.dropped ? 'left' : 'walkover';
    return { round: m.round, stage: matchName(t, m.round), opponent: names.get(mine ? m.seat_b : m.seat_a) ?? null, score, result };
  });
  const place = t.phase === 'done' && !isTeam(t) ? placesOf(t).find((p) => p.id === playerId) : null;
  return {
    name: t.name, event: null, date, player: me.name, players: t.players.length, format: t.format, phase: t.phase,
    place: place?.from ? { from: place.from, to: place.to } : null, team: isTeam(t) ? teamPart(t, playerId) : null, matches,
  };
}

function teamPart(t, playerId) {
  const at = seatOf(t, playerId);
  if (!at || t.phase === 'setup') return null;
  const { wins, winner, drawn } = podScore(t, at.team >> 1);
  const side = at.team % 2;
  return {
    name: teamName(t, at.team), against: teamName(t, at.team + (side ? -1 : 1)), score: [wins[side], wins[1 - side]],
    result: drawn ? 'draw' : winner == null ? null : winner === at.team ? 'win' : 'loss',
  };
}

/** { win, loss, draw, bye, walkover, left } over any number of matches. */
export function recordOf(matches) {
  const count = Object.fromEntries(RESULTS.map((r) => [r, 0]));
  for (const m of matches) if (m.result) count[m.result]++;
  return count;
}

const line = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const int = (v, max) => (Number.isInteger(v) && v >= 0 && v <= max ? v : 0);

/** The same out of a file: what doesn't fit is left out. Null when nothing is left. */
export function cleanHistory(src) {
  if (!src || typeof src !== 'object' || !line(src.player, 40)) return null;
  const matches = (Array.isArray(src.matches) ? src.matches : []).slice(0, 60).filter((m) => m && typeof m === 'object').map((m) => ({
    round: int(m.round, 100), stage: line(m.stage, 30), opponent: line(m.opponent, 40) || null,
    score: Array.isArray(m.score) && m.score.length === 3 ? m.score.map((n) => int(n, 9)) : null,
    result: RESULTS.includes(m.result) ? m.result : null,
  }));
  const team = src.team && typeof src.team === 'object' && line(src.team.name, 30) ? {
    name: line(src.team.name, 30), against: line(src.team.against, 30) || null,
    score: Array.isArray(src.team.score) && src.team.score.length === 2 ? src.team.score.map((n) => int(n, 9)) : null,
    result: PLAYED.includes(src.team.result) ? src.team.result : null,
  } : null;
  const [from, to] = [int(src.place?.from, 256), int(src.place?.to, 256)];
  return matches.length ? {
    name: line(src.name, 80), event: line(src.event, 80) || null, date: line(src.date, 30) || null, player: line(src.player, 40), players: int(src.players, 256),
    format: ['single', 'team'].includes(src.format) ? src.format : 'swiss', phase: src.phase === 'done' ? 'done' : 'playing', place: from && to ? { from, to } : null, team, matches,
  } : null;
}
