/**
 * What a simulation job may contain. Everything is rebuilt field by field from what's allowed
 * here, so nothing else in a request reaches the simulator, and no value is ever used as a path,
 * an argument or a command (the job goes to the simulator as JSON on its stdin).
 */

/** Deck formats the simulator can set up, and how many players they seat. Must match deck_sim.rs. */
export const FORMATS = {
  commander: [2, 4],
  paupercommander: [2, 4],
  duel: [2, 2],
  brawl: [2, 2],
  standardbrawl: [2, 2],
  constructed: [2, 2],
};
export const DIFFICULTIES = ['VeryEasy', 'Easy', 'Medium', 'Hard'];

const MAX_DECKS = 12;
const MAX_CARDS = 300;

class BadJob extends Error {
  constructor(message) {
    super(message);
    this.statusCode = 400;
  }
}

const int = (value, min, max, what) => {
  if (!Number.isInteger(value) || value < min || value > max) throw new BadJob(`${what} must be a whole number from ${min} to ${max}`);
  return value;
};
const list = (value, min, max, what) => {
  if (!Array.isArray(value) || value.length < min || value.length > max) throw new BadJob(`${what} must be a list of ${min} to ${max}`);
  return value;
};
const cardName = (value) => {
  // eslint-disable-next-line no-control-regex
  if (typeof value !== 'string' || !value.trim() || value.length > 200 || /[\u0000-\u001f]/.test(value)) throw new BadJob('Card names must be plain text');
  return value;
};

/** A clean job from a request body. Throws an Error with statusCode 400 on anything unexpected. */
export function parseJob(body, { maxGames }) {
  if (!body || typeof body !== 'object') throw new BadJob('Send a job as JSON');
  if (!Object.hasOwn(FORMATS, body.format)) throw new BadJob('Unknown format');
  if (!DIFFICULTIES.includes(body.difficulty)) throw new BadJob('Unknown difficulty');
  const [minSeats, maxSeats] = FORMATS[body.format];
  const decks = list(body.decks, 2, MAX_DECKS, 'decks').map((deck) => {
    const main = list(deck?.main, 1, MAX_CARDS, 'a deck\'s main').map((entry) => ({
      name: cardName(entry?.name),
      count: int(entry?.count, 1, MAX_CARDS, 'a card count'),
    }));
    if (main.reduce((sum, e) => sum + e.count, 0) > MAX_CARDS) throw new BadJob(`Decks can have at most ${MAX_CARDS} cards`);
    return { main, commander: list(deck.commander ?? [], 0, 2, 'commander').map(cardName) };
  });
  const seen = new Set();
  const games = list(body.games, 1, maxGames, 'games').map((g) => {
    const table = list(g?.table, minSeats, maxSeats, 'a game\'s table').map((d) => int(d, 0, decks.length - 1, 'a deck index'));
    const game = int(g.game, 0, 1_000_000, 'a game number');
    if (seen.has(game)) throw new BadJob('Game numbers must differ');
    seen.add(game);
    return { game, seed: int(g.seed, 0, Number.MAX_SAFE_INTEGER, 'a seed'), seat: int(g.seat, 0, table.length - 1, 'a seat'), table };
  });
  return { format: body.format, difficulty: body.difficulty, decks, games };
}
