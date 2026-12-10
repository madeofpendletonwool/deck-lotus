/**
 * Deck history as people think about it: edit sessions instead of single adds and cuts, and the
 * difference between two lists in terms of what it does to the deck (curve, colors, price,
 * mana base), not only which cards moved.
 *
 * Card rows are the usual shape: { name, quantity, board_type, is_commander, type_line, cmc,
 * mana_cost, colors, color_identity, oracle_text, price, image_url }.
 */
import { typeBucket, cmcBucket, isLand, colorsOf, CMC_BUCKETS, COLORS } from './cube.js';
import { analyzeManaBase } from './manaMath.js';
import { parseTime } from '../../../shared/playStats.js';

export const SESSION_GAP_MINUTES = 60;
export const TYPE_ORDER = ['Creature', 'Planeswalker', 'Battle', 'Instant', 'Sorcery', 'Artifact', 'Enchantment', 'Land', 'Other'];
const BOARDS = ['mainboard', 'sideboard', 'maybeboard'];

const qtyOf = (c) => Math.max(0, Number(c.quantity ?? 1) || 0);
const boardOf = (c) => c.board_type || 'mainboard';
const key = (name) => String(name || '').trim().toLowerCase();

/**
 * Change log rows (any order) grouped into edit sessions: changes no more than `gapMinutes`
 * apart belong together. Each session nets its changes per card and board, so adding a card and
 * cutting it again in one sitting shows as nothing. Sessions come back newest first.
 */
export function groupSessions(changes, { gapMinutes = SESSION_GAP_MINUTES } = {}) {
  const list = (changes || [])
    .map((c) => ({ ...c, when: parseTime(c.created_at) }))
    .filter((c) => c.when)
    .sort((a, b) => a.when - b.when || (a.id ?? 0) - (b.id ?? 0));
  const sessions = [];
  let current = null;
  for (const c of list) {
    if (!current || c.when - current.end > gapMinutes * 60000) {
      current = { start: c.when, end: c.when, changes: [], firstId: c.id ?? null, lastId: c.id ?? null };
      sessions.push(current);
    }
    current.end = c.when;
    current.lastId = c.id ?? current.lastId;
    current.changes.push(c);
  }
  return sessions.reverse().map((s) => {
    const net = new Map();
    for (const c of s.changes) {
      const k = `${boardOf(c)}|${key(c.card_name)}`;
      const row = net.get(k) || { name: c.card_name, board: boardOf(c), delta: 0, type_line: c.type_line, colors: c.colors, mana_cost: c.mana_cost };
      row.delta += (c.action === 'add' ? 1 : -1) * (Number(c.quantity) || 1);
      net.set(k, row);
    }
    const rows = [...net.values()].filter((r) => r.delta !== 0)
      .sort((a, b) => BOARDS.indexOf(a.board) - BOARDS.indexOf(b.board) || b.delta - a.delta || a.name.localeCompare(b.name));
    return {
      start: s.start,
      end: s.end,
      firstId: s.firstId,
      lastId: s.lastId,
      count: s.changes.length,
      net: rows,
      added: rows.filter((r) => r.delta > 0).reduce((t, r) => t + r.delta, 0),
      removed: rows.filter((r) => r.delta < 0).reduce((t, r) => t - r.delta, 0),
    };
  });
}

/** Per board, card name -> { card, quantity }. */
function boardMaps(cards) {
  const maps = Object.fromEntries(BOARDS.map((b) => [b, new Map()]));
  for (const c of cards || []) {
    const m = maps[boardOf(c)] || maps.mainboard;
    const prev = m.get(key(c.name));
    if (prev) prev.quantity += qtyOf(c);
    else m.set(key(c.name), { card: c, quantity: qtyOf(c) });
  }
  return maps;
}

/** Curve, colors, count and price of a list's mainboard. */
export function listShape(cards) {
  const main = (cards || []).filter((c) => boardOf(c) === 'mainboard' && qtyOf(c) > 0);
  const curve = Object.fromEntries(CMC_BUCKETS.map((b) => [b, 0]));
  const colors = Object.fromEntries([...COLORS, 'C'].map((c) => [c, 0]));
  let count = 0;
  let lands = 0;
  let mvTotal = 0;
  let spells = 0;
  let price = 0;
  let unpriced = 0;
  for (const c of main) {
    const q = qtyOf(c);
    count += q;
    if (c.price != null) price += Number(c.price) * q;
    else unpriced += q;
    if (isLand(c)) {
      lands += q;
      continue;
    }
    curve[cmcBucket(c)] += q;
    mvTotal += Math.floor(Number(c.cmc) || 0) * q;
    spells += q;
    const cs = colorsOf(c);
    if (!cs.length) colors.C += q;
    for (const col of cs) colors[col] += q;
  }
  return { count, lands, spells, curve, colors, avgMv: spells ? mvTotal / spells : 0, price, unpriced };
}

/**
 * What changed from one list to another. adds/cuts per board, the mainboard's grouped by card
 * type; the change in curve, colors, count and price; and the mana base (lands and sources per
 * color against what the spells need) before and after.
 */
export function diffLists(fromCards, toCards, { manaBase = true } = {}) {
  const a = boardMaps(fromCards);
  const b = boardMaps(toCards);
  const adds = [];
  const cuts = [];
  for (const board of BOARDS) {
    for (const [k, y] of b[board]) {
      const d = y.quantity - (a[board].get(k)?.quantity || 0);
      if (d > 0) adds.push({ card: y.card, name: y.card.name, board, quantity: d });
    }
    for (const [k, x] of a[board]) {
      const d = x.quantity - (b[board].get(k)?.quantity || 0);
      if (d > 0) cuts.push({ card: x.card, name: x.card.name, board, quantity: d });
    }
  }
  const byType = TYPE_ORDER.map((type) => ({
    type,
    adds: adds.filter((r) => r.board === 'mainboard' && typeBucket(r.card) === type),
    cuts: cuts.filter((r) => r.board === 'mainboard' && typeBucket(r.card) === type),
  })).filter((g) => g.adds.length || g.cuts.length);

  const from = listShape(fromCards);
  const to = listShape(toCards);
  const commanderNames = (cards) => (cards || []).filter((c) => boardOf(c) === 'mainboard' && c.is_commander).map((c) => c.name).sort();
  const sum = (rows) => rows.reduce((s, r) => s + r.quantity, 0);
  const priceOf = (rows) => rows.reduce((s, r) => s + (r.card.price != null ? Number(r.card.price) * r.quantity : 0), 0);

  let mana = null;
  if (manaBase) {
    const ma = analyzeManaBase(fromCards || []);
    const mb = analyzeManaBase(toCards || []);
    const colorIds = [...new Set([...ma.colors, ...mb.colors].map((c) => c.color))];
    const pick = (m, id) => m.colors.find((c) => c.color === id) || { sources: 0, recommended: null, pips: 0 };
    mana = {
      lands: { from: ma.lands, to: mb.lands },
      colors: colorIds.map((id) => {
        const x = pick(ma, id);
        const y = pick(mb, id);
        return { color: id, from: x.sources, to: y.sources, needFrom: x.recommended, needTo: y.recommended, pipsFrom: x.pips, pipsTo: y.pips };
      }),
      shortFrom: ma.requirements.filter((r) => !r.ok).length,
      shortTo: mb.requirements.filter((r) => !r.ok).length,
      canCompute: ma.canCompute && mb.canCompute,
    };
  }

  return {
    adds,
    cuts,
    byType,
    sideboard: { adds: adds.filter((r) => r.board === 'sideboard'), cuts: cuts.filter((r) => r.board === 'sideboard') },
    added: sum(adds.filter((r) => r.board === 'mainboard')),
    cut: sum(cuts.filter((r) => r.board === 'mainboard')),
    from,
    to,
    priceAdded: priceOf(adds.filter((r) => r.board !== 'maybeboard')),
    priceCut: priceOf(cuts.filter((r) => r.board !== 'maybeboard')),
    commanders: { from: commanderNames(fromCards), to: commanderNames(toCards) },
    mana,
    same: adds.length === 0 && cuts.length === 0,
  };
}
