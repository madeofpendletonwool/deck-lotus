/**
 * How well Phase's rules engine handles the cards of a deck, from its published coverage report
 * (coverage-data.json, one entry per card face):
 *
 *   { "card_name": "Jötun Grunt", "supported": false, "gap_details": [
 *       { "handler": "Keyword:CumulativeUpkeep", "source_text": "No engine handler for Keyword:CumulativeUpkeep" } ] }
 *
 * Usually `source_text` quotes the rules text that isn't handled; sometimes it's a message for
 * Phase's developers. `handler` starts with what went wrong.
 */

const MAX_GAPS = 5;
const MAX_TEXT = 300;

/** What a gap means for a player, by the first part of its handler. Anything else is 'missing'. */
const KIND_BY_HANDLER = {
  Misparse: 'wrong',
  ParseWarning: 'wrong',
  Swallow: 'part',
  SilentDrop: 'part',
  ParserMisfire: 'part',
};

export const GAP_LABELS = {
  missing: 'Not supported',
  wrong: 'May play wrong',
  part: 'Partly ignored',
};

export const faceKey = (name) => String(name ?? '').trim().toLowerCase();

const words = (id) => id.replace(/UnsupportedCost$/, '').replace(/([a-z])([A-Z])/g, '$1 $2');

/** The rules text of a gap, or '' when the report only has a developer message. */
function gapText({ source_text: raw }, cardName) {
  const text = String(raw ?? '').trim();
  const handler = /^No engine handler for (\w+):(.+)$/.exec(text);
  if (handler) return handler[1] === 'Keyword' ? words(handler[2]) : `${words(handler[2])} (${words(handler[1]).toLowerCase()})`;
  if (/^(\[warning|Not handled by the engine)/.test(text) || !/\w/.test(text)) return '';
  const named = text.replaceAll('~', cardName);
  return named.length > MAX_TEXT ? `${named.slice(0, MAX_TEXT - 1).trimEnd()}…` : named;
}

/** One report entry's problems as [kind, text] pairs, or null for a card that works. */
export function compactGaps(card) {
  if (card.supported) return null;
  const seen = new Map();
  for (const gap of card.gap_details || []) {
    const kind = KIND_BY_HANDLER[String(gap.handler ?? '').split(':')[0]] || 'missing';
    const text = gapText(gap, card.card_name);
    if (!seen.has(text)) seen.set(text, [kind, text]);
  }
  // A quote says more than an unexplained gap
  if (seen.size > 1) seen.delete('');
  return seen.size ? [...seen.values()].slice(0, MAX_GAPS) : [['missing', '']];
}

/**
 * Check a deck's cards. `lookup(key)` gives a face's gaps: null when it works, a list when it
 * doesn't, undefined when Phase doesn't have the face. The maybeboard doesn't count.
 *
 * Returns { total, supported, cards }, counting different cards. `cards` lists the ones with
 * problems: { name, unknown, gaps: [{ kind, text, face }] }, where `face` is set on cards with
 * more than one.
 */
export function checkDeck(deckCards, lookup) {
  const names = new Set(deckCards.filter((c) => (c.board_type || '') !== 'maybeboard').map((c) => c.name));
  const cards = [];
  for (const name of names) {
    const faces = String(name).split(' // ');
    const found = faces.map((face) => [face, lookup(faceKey(face))]);
    if (found[0][1] === undefined) {
      cards.push({ name, unknown: true, gaps: [] });
      continue;
    }
    const gaps = found.flatMap(([face, list]) => (list || []).map(([kind, text]) => ({
      kind, text, ...(faces.length > 1 ? { face } : {}),
    })));
    if (gaps.length) cards.push({ name, unknown: false, gaps });
  }
  cards.sort((a, b) => Number(b.unknown) - Number(a.unknown) || a.name.localeCompare(b.name));
  return { total: names.size, supported: names.size - cards.length, cards };
}
