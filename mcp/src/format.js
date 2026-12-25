/**
 * Shaping tool results: keep them small enough for an assistant's context, and say so when
 * something was cut.
 */

export const MAX_CHARS = Number(process.env.MCP_MAX_RESPONSE_CHARS) || 60_000;

/** A text result. Long text is cut with a note on how to get the rest. */
export function text(value, { maxChars = MAX_CHARS } = {}) {
  let out = typeof value === 'string' ? value : JSON.stringify(value, null, 1);
  if (out.length > maxChars) {
    out = `${out.slice(0, maxChars)}\n…[cut at ${maxChars} characters of ${out.length}. Ask for fewer results (limit/offset, page) or a narrower filter.]`;
  }
  return { content: [{ type: 'text', text: out }] };
}

/** An error result the assistant can read and act on. */
export function failure(error) {
  const message = error?.message || String(error);
  return { content: [{ type: 'text', text: `Error: ${message}` }], isError: true };
}

/** One page of an array, with what's needed to ask for the next. */
export function page(items, { offset = 0, limit = 50, max = 200 } = {}) {
  const list = Array.isArray(items) ? items : [];
  const size = Math.min(Math.max(Number(limit) || 50, 1), max);
  const start = Math.max(Number(offset) || 0, 0);
  const slice = list.slice(start, start + size);
  const next = start + size < list.length ? start + size : null;
  return { total: list.length, offset: start, limit: size, next_offset: next, items: slice };
}

/** Copy only the named keys that are set. */
export function pick(obj, keys) {
  const out = {};
  for (const k of keys) {
    if (obj?.[k] !== undefined && obj[k] !== null && obj[k] !== '') out[k] = obj[k];
  }
  return out;
}

/** "Lightning Bolt (2ED 162)" */
export function printingLabel(row) {
  const set = row?.set_code ? ` (${String(row.set_code).toUpperCase()}${row.collector_number ? ` ${row.collector_number}` : ''})` : '';
  return `${row?.name || row?.card_name || '?'}${set}`;
}

/** A deck as plain text, grouped by board, with each row's id for edit_deck. */
export function deckText(deck) {
  const boards = new Map();
  for (const c of deck.cards || []) {
    const board = c.is_commander ? 'commander' : (c.board_type || 'mainboard');
    if (!boards.has(board)) boards.set(board, []);
    boards.get(board).push(c);
  }
  const order = ['commander', 'mainboard', 'sideboard', 'maybeboard'];
  const rank = (b) => (order.includes(b) ? order.indexOf(b) : order.length);
  const names = [...boards.keys()].sort((a, b) => rank(a) - rank(b));
  const lines = [];
  for (const board of names) {
    const rows = boards.get(board);
    const count = rows.reduce((n, r) => n + (Number(r.quantity) || 0), 0);
    lines.push(`## ${board} (${count})`);
    for (const r of rows) {
      const owned = r.owned_quantity != null ? ` owned ${r.owned_quantity}/${r.quantity}` : '';
      lines.push(`${r.quantity} ${printingLabel(r)} [row ${r.deck_card_id}, card ${r.card_id}]${owned}`);
    }
    lines.push('');
  }
  return lines.join('\n').trim();
}
