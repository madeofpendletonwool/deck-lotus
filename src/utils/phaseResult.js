/**
 * A game result as the patched Phase client posts it (phase-web/patches, "GameResult"), turned into
 * the body the play log takes. The sender is anyone holding a results address, so nothing here is
 * taken on trust: unknown fields are dropped and every known one is checked or bounded.
 */
const MAX_PLAYERS = 10;
const MAX_GAME_SECONDS = 6 * 3600; // longer means the tab was left open, not a long game
const HOUR = 3600 * 1000;

/** Why the losing side lost, as the play log's tags. Life total needs no tag. */
const REASON_TAGS = {
  Poison: 'poison',
  CommanderDamage: 'commander-damage',
  DrewFromEmptyLibrary: 'mill',
  Conceded: 'concede',
  EffectStatedLoss: 'alt-win',
  OpponentWon: 'alt-win',
};

const bad = (message) => Object.assign(new Error(message), { statusCode: 422 });
const text = (value, max) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const whole = (value, min, max) => (Number.isInteger(value) && value >= min && value <= max ? value : null);
const time = (value) => {
  const ms = typeof value === 'string' && value.length <= 40 ? Date.parse(value) : NaN;
  return Number.isNaN(ms) ? null : ms;
};

/** An opponent's deck: their commanders when there were any, else the deck's name. */
function opponentDeck(o) {
  const commanders = Array.isArray(o.commanders) ? o.commanders.slice(0, 2).map((c) => text(c, 70)).filter(Boolean) : [];
  return { deck: commanders.join(' / ') || text(o.deck, 141), commanders };
}

/**
 * { client_ref, result, players, ... } for playLogService.createGame, with its `digital` option, and
 * `commanders`, one list per opponent, for looking up colors. `format` is Phase's name for it. Throws a 422 when it isn't a usable result.
 */
export function phaseResultToGame(body, now = Date.now()) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw bad('Expected a game result');
  if (body.type !== 'game.finished' || body.version !== 1) throw bad('Unknown result type or version');
  if (typeof body.id !== 'string' || !/^[A-Za-z0-9_-]{8,56}$/.test(body.id)) throw bad('id must be 8 to 56 letters, digits, - or _');
  if (!['win', 'loss', 'draw'].includes(body.result)) throw bad('result must be win, loss or draw');
  const players = whole(body.players, 2, MAX_PLAYERS);
  if (!players) throw bad(`players must be 2 to ${MAX_PLAYERS}`);

  const table = Array.isArray(body.opponents)
    ? body.opponents.filter((o) => o && typeof o === 'object').slice(0, players - 1) : [];
  // A teammate isn't somebody you played against
  const opponents = table.filter((o) => o.teammate !== true);
  const ai = opponents.filter((o) => o.is_ai === true);
  const decks = opponents.map(opponentDeck);
  const difficulties = [...new Set(ai.map((o) => text(o.ai_difficulty, 20)).filter(Boolean))].sort();

  const started = time(body.started_at);
  const sentEnd = time(body.ended_at);
  // A clock that is ahead, or years behind, says nothing: the game is logged as played now
  const ended = sentEnd && sentEnd <= now + HOUR && sentEnd > now - 366 * 24 * HOUR ? Math.min(sentEnd, now) : now;
  const seconds = started && sentEnd ? Math.round((sentEnd - started) / 1000) : 0;

  const reasons = Array.isArray(body.reasons) ? body.reasons.slice(0, 10) : [];
  const tags = [...new Set(reasons.map((r) => (Object.hasOwn(REASON_TAGS, r) ? REASON_TAGS[r] : null)).filter(Boolean))];
  const matchId = body.match && typeof body.match.id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(body.match.id) ? body.match.id : null;

  return {
    client_ref: `phase_${body.id}`,
    result: body.result,
    players,
    seat: whole(body.seat, 1, players),
    turns: whole(body.turns, 1, 99),
    mulligans: whole(body.mulligans, 0, 7),
    format: text(body.format, 40),
    played_at: new Date(ended).toISOString(),
    duration_seconds: seconds > 0 && seconds <= MAX_GAME_SECONDS ? seconds : null,
    match_id: matchId,
    game_number: matchId ? whole(body.match.game_number, 1, 99) : null,
    tags,
    digital: {
      source: 'phase',
      // Not known when nobody's kind is, as for a guest in somebody else's room
      vs_ai: !opponents.length || opponents.every((o) => typeof o.is_ai !== 'boolean') ? null : ai.length === opponents.length,
      ai_difficulty: difficulties.join(', ') || null,
    },
    opponents: opponents.map((o, i) => ({ name: o.is_ai === true ? '' : text(o.name, 60), deck: decks[i].deck, colors: '' })),
    commanders: decks.map((d) => d.commanders),
  };
}
