/** Limits shared by everything that takes cards from a request, a file or a backup. */
export const MAX_COPIES = 9999; // of one printing in one place; migration 050 enforces it in the database
export const MAX_LIST_LINES = 10_000;
export const MAX_LINE_LENGTH = 300; // the longest real card name is 141 characters
export const MAX_DECKS = 5000; // per user
export const MAX_WANTS = 5000; // per user

const bad = (message) => Object.assign(new Error(message), { statusCode: 400 });

/** A whole number of copies from a request ("2" is fine), or a 400. */
export function copiesOf(value, { min = 1, name = 'quantity' } = {}) {
  const n = typeof value === 'string' && value.trim() ? Number(value) : value;
  if (!Number.isInteger(n) || n < min || n > MAX_COPIES) throw bad(`${name} must be a whole number from ${min} to ${MAX_COPIES}`);
  return n;
}

export const BOARDS = ['mainboard', 'sideboard', 'maybeboard'];
export function boardOf(value) {
  if (!BOARDS.includes(value)) throw bad(`boardType must be one of ${BOARDS.join(', ')}`);
  return value;
}

const NUMBERS = new Set(['targetSize', 'packSize', 'packsPerPlayer', 'seats', 'teammateDeckId']);
const FLAGS = new Set(['singleton', 'exactPrintings']);
const TEXTS = new Set(['cardPool', 'baseFormat']);

/** A deck's settings with the known ones in the type the app expects; one that isn't is dropped. */
export function cleanDeckSettings(settings) {
  const out = {};
  for (const [key, value] of Object.entries(settings)) {
    if (NUMBERS.has(key)) {
      const n = value === null || value === '' ? null : Number(value);
      if (n === null || Number.isFinite(n)) out[key] = n;
    } else if (FLAGS.has(key)) out[key] = value === true || value === 1 || value === 'true';
    else if (TEXTS.has(key)) out[key] = String(value ?? '').slice(0, 100);
    else out[key] = value;
  }
  return out;
}
