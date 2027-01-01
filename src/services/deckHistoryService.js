/**
 * Deck history beyond the change log: comparing two saved versions (or a version and the deck
 * now) with card data and current prices, and restoring a version.
 *
 * Versions hold card names, not printings, so both sides of a comparison are looked up by name
 * and priced at each card's cheapest current printing. That keeps the comparison about the list,
 * not about which printings happen to be in the deck.
 */
import db from '../db/connection.js';
import { resolveCardNames } from './cardService.js';
import { CHEAPEST_PRINTING_SQL, DEFAULT_PRINTING_ORDER_SQL } from './pricingService.js';
import { claimFreeCopies } from './ownershipService.js';
import { createDeckVersion, deckSnapshot, getDeckVersions } from './deckService.js';

const bad = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });

function ownedDeck(deckId, userId) {
  const deck = db.get(`SELECT id, name, format FROM decks WHERE id = ? AND user_id = ?`, [deckId, userId]);
  if (!deck) throw bad('Deck not found or access denied', 404);
  return deck;
}

function versionOf(deckId, userId, versionId) {
  const version = getDeckVersions(deckId, userId).find((v) => v.id === Number(versionId));
  if (!version) throw bad('Version not found', 404);
  return version;
}

/** Do a saved version and a snapshot hold the same list? A version saved before sideboards were kept only compares its mainboard. */
export function sameList(version, snap) {
  const key = (list) => JSON.stringify([...(list || [])].map((e) => (Array.isArray(e) ? [String(e[0]), Number(e[1])] : String(e))).sort((a, b) => String(a).localeCompare(String(b))));
  if (key(version.cards) !== key(snap.cards)) return false;
  if (version.sideboard_known === false) return true;
  return key(version.sideboard) === key(snap.sideboard) && key(version.commanders) === key(snap.commanders);
}

const cheapest = () => db.prepare(`SELECT ${CHEAPEST_PRINTING_SQL} AS price FROM printings p WHERE p.card_id = ? LIMIT 1`);

/** [[name, quantity]] for a board as card rows with card data, an image and a current price. */
function listRows(entries, board, commanders, lookup) {
  const rows = [];
  const missing = [];
  const commanderSet = new Set((commanders || []).map((n) => String(n).toLowerCase()));
  for (const [name, quantity] of entries || []) {
    const card = lookup.get(String(name).toLowerCase());
    if (!card) {
      missing.push(name);
      continue;
    }
    rows.push({ ...card, quantity: Number(quantity) || 1, board_type: board, is_commander: board === 'mainboard' && commanderSet.has(String(name).toLowerCase()) ? 1 : 0 });
  }
  return { rows, missing };
}

function side(source, label, lookup) {
  const main = listRows(source.cards, 'mainboard', source.commanders, lookup);
  const sb = listRows(source.sideboard, 'sideboard', [], lookup);
  return { ...label, cards: [...main.rows, ...sb.rows], missing: [...main.missing, ...sb.missing] };
}

/**
 * Two lists to diff: `from` and `to` are version ids or 'now'.
 * Returns { from, to }, each { id, name, created_at, kind, cards: [card rows], missing: [names] }.
 */
export function compareDeckLists(deckId, userId, from, to) {
  ownedDeck(deckId, userId);
  const resolve = (ref) => {
    if (ref === 'now' || ref == null || ref === '') {
      const snap = deckSnapshot(deckId);
      return { source: snap, label: { id: 'now', name: 'Now', created_at: null, kind: 'now' } };
    }
    const v = versionOf(deckId, userId, ref);
    return { source: v, label: { id: v.id, name: v.name, created_at: v.created_at, kind: v.kind } };
  };
  const a = resolve(from);
  const b = resolve(to);

  // Look every name up once, with its cheapest current price
  const names = new Set();
  for (const s of [a.source, b.source]) for (const [name] of [...(s.cards || []), ...(s.sideboard || [])]) names.add(String(name));
  const { cards } = resolveCardNames([...names].map((name) => ({ name, quantity: 1 })));
  const priceOf = cheapest();
  const byName = new Map();
  for (const card of cards) {
    const { quantity: _q, board_type: _b, ...rest } = card;
    const row = { ...rest, price: priceOf.get(card.id)?.price ?? null };
    byName.set(card.name.toLowerCase(), row);
    // A version may hold a double-faced card under its front-face name
    if (card.name.includes(' // ')) byName.set(card.name.split(' // ')[0].toLowerCase(), row);
  }
  return { from: side(a.source, a.label, byName), to: side(b.source, b.label, byName) };
}

/** A printing of the card for a new row: the default one this deck doesn't already use on that side. */
function pickPrinting(deckId, cardId, isSideboard) {
  return db.get(
    `SELECT p.id FROM printings p
     WHERE p.card_id = ? AND p.id NOT IN (SELECT printing_id FROM deck_cards WHERE deck_id = ? AND is_sideboard = ?)
     ORDER BY ${DEFAULT_PRINTING_ORDER_SQL} LIMIT 1`,
    [cardId, deckId, isSideboard]
  )?.id;
}

/**
 * Free a printing the maybeboard holds, so the mainboard can have it back: the two boards can't hold
 * the same one. The maybeboard keeps its card in another printing, or gives it up when there is none.
 */
function freeFromMaybeboard(deckId, printingId) {
  const row = db.get(
    `SELECT dc.id, dc.quantity, p.card_id, c.name FROM deck_cards dc JOIN printings p ON dc.printing_id = p.id JOIN cards c ON p.card_id = c.id
     WHERE dc.deck_id = ? AND dc.printing_id = ? AND dc.board_type = 'maybeboard'`,
    [deckId, printingId]
  );
  if (!row) return;
  const other = pickPrinting(deckId, row.card_id, 0);
  if (other) {
    db.run(`UPDATE deck_cards SET printing_id = ? WHERE id = ?`, [other, row.id]);
    return;
  }
  db.run(`DELETE FROM deck_cards WHERE id = ?`, [row.id]);
  db.run(`INSERT INTO deck_changes (deck_id, action, card_name, quantity, board_type) VALUES (?, 'remove', ?, ?, 'maybeboard')`, [deckId, row.name, row.quantity]);
}

/**
 * A version's rows by printing, for the cards whose every copy can be put back exactly:
 * Map board → Map card name → [{ printingId, quantity, owned, proxy, foil, tags, color_category, notes }].
 * Versions saved before migration 040 have none. A card is left out when any of its printings
 * no longer resolves (then it restores by name).
 */
function savedPrintings(versionId, targets) {
  const raw = db.get(`SELECT printings FROM deck_versions WHERE id = ?`, [versionId])?.printings;
  let rows;
  try {
    rows = JSON.parse(raw || 'null');
  } catch {
    rows = null;
  }
  const out = new Map();
  if (!Array.isArray(rows) || !rows.length) return out;
  const uuids = [...new Set(rows.map((r) => r && r.uuid).filter(Boolean))];
  const found = new Map();
  for (let i = 0; i < uuids.length; i += 500) {
    const part = uuids.slice(i, i + 500);
    for (const p of db.all(`SELECT p.id, p.uuid, c.name FROM printings p JOIN cards c ON c.id = p.card_id WHERE p.uuid IN (${part.map(() => '?').join(',')})`, part)) {
      found.set(p.uuid, p);
    }
  }
  const broken = new Set();
  for (const r of rows) {
    if (!r || !['mainboard', 'sideboard'].includes(r.board)) continue;
    const p = found.get(r.uuid);
    // The card's name as the target list knows it (a version may hold a front-face name)
    const name = p?.name;
    if (!p || !targets.get(r.board)?.has(name)) {
      broken.add(`${r.board}|${r.name}`);
      continue;
    }
    if (!out.has(r.board)) out.set(r.board, new Map());
    const byName = out.get(r.board);
    if (!byName.has(name)) byName.set(name, []);
    byName.get(name).push({
      printingId: p.id,
      quantity: Math.max(1, Number(r.quantity) || 1),
      owned: Math.max(0, Number(r.owned) || 0),
      proxy: Math.max(0, Number(r.proxy) || 0),
      foil: Math.max(0, Number(r.foil) || 0),
      tags: r.tags ?? null,
      color_category: r.color_category ?? null,
      notes: r.notes ?? null,
    });
  }
  for (const [board, byName] of out) {
    for (const [name, list] of byName) {
      const want = targets.get(board).get(name)?.qty || 0;
      const sum = list.reduce((s, x) => s + x.quantity, 0);
      if (broken.has(`${board}|${name}`) || sum !== want || new Set(list.map((x) => x.printingId)).size !== list.length) byName.delete(name);
    }
  }
  return out;
}

/**
 * Make the deck's mainboard and sideboard (and commanders) match a saved version. The current
 * list is saved first as a 'restore' version, and every add and cut goes in the change log, so
 * a restore can itself be undone. Versions that remember printings (migration 040) get their
 * rows back as they were: same printings, proxies, tags and notes, with owned copies taken back
 * from the collection where they're free. Older versions keep the deck's printings where a card
 * stays and give new cards the default printing. The maybeboard keeps its cards,
 * except one whose only printing the mainboard needs back.
 */
export function restoreDeckVersion(deckId, userId, versionId) {
  ownedDeck(deckId, userId);
  const version = versionOf(deckId, userId, versionId);
  // Cube versions from before full-list versions only know the mainboard
  const boardsKnown = version.sideboard_known;
  if (sameList(version, deckSnapshot(deckId))) return { changed: 0, saved: null, missing: [] };

  const saved = createDeckVersion(deckId, userId, `Before restoring “${version.name}”`.slice(0, 80), 'restore');

  const lookup = new Map();
  const want = [['mainboard', version.cards]];
  if (boardsKnown) want.push(['sideboard', version.sideboard]);
  const allNames = want.flatMap(([, list]) => list.map(([name]) => String(name)));
  for (const card of resolveCardNames(allNames.map((name) => ({ name, quantity: 1 }))).cards) {
    lookup.set(card.name.toLowerCase(), card);
    if (card.name.includes(' // ')) lookup.set(card.name.split(' // ')[0].toLowerCase(), card);
  }

  const log = db.prepare(`INSERT INTO deck_changes (deck_id, action, card_name, quantity, board_type) VALUES (?, ?, ?, ?, ?)`);
  const missing = [];
  let changed = 0;

  // Each board's target counts by card name
  const targets = new Map();
  for (const [board, list] of want) {
    const target = new Map();
    for (const [name, qty] of list) {
      const card = lookup.get(String(name).toLowerCase());
      if (!card) {
        missing.push(name);
        continue;
      }
      const t = target.get(card.name) || { card, qty: 0 };
      t.qty += Number(qty) || 1;
      target.set(card.name, t);
    }
    targets.set(board, target);
  }
  const exact = savedPrintings(version.id, targets);

  db.transaction(() => {
    for (const [board] of want) {
      const isSideboard = board === 'sideboard' ? 1 : 0;
      const target = targets.get(board);
      const exactRows = exact.get(board) || new Map();
      const rows = db.all(
        `SELECT dc.id, dc.quantity, dc.printing_id, c.name, c.id as card_id
         FROM deck_cards dc JOIN printings p ON dc.printing_id = p.id JOIN cards c ON p.card_id = c.id
         WHERE dc.deck_id = ? AND COALESCE(dc.board_type, CASE WHEN dc.is_sideboard = 1 THEN 'sideboard' ELSE 'mainboard' END) = ?
         ORDER BY dc.id`,
        [deckId, board]
      );
      const have = new Map();
      for (const r of rows) {
        if (!have.has(r.name)) have.set(r.name, []);
        have.get(r.name).push(r);
      }
      // Cards saved with their printings: rows back as they were. Cuts first, so owned copies
      // let go here can be taken back by the rows that come back
      const grow = [];
      const settle = []; // rows whose owned copies and proxies go back to the saved counts
      for (const [name, saved] of exactRows) {
        const current = have.get(name) || [];
        const before = current.reduce((s, r) => s + r.quantity, 0);
        const wantBy = new Map(saved.map((x) => [x.printingId, x]));
        for (const r of current) {
          const w = wantBy.get(r.printing_id);
          if (!w) {
            db.run(`DELETE FROM deck_cards WHERE id = ?`, [r.id]);
            continue;
          }
          if (w.quantity < r.quantity) db.run(`UPDATE deck_cards SET quantity = ? WHERE id = ?`, [w.quantity, r.id]);
          else if (w.quantity > r.quantity) grow.push({ rowId: r.id, n: w.quantity - r.quantity, w });
          // Owned copies over the saved count go back to the collection now, before others are claimed
          db.run(`UPDATE deck_cards SET owned_quantity = MIN(owned_quantity, ?), foil_quantity = ? WHERE id = ?`, [w.owned, w.foil, r.id]);
          settle.push({ id: r.id, w });
          wantBy.delete(r.printing_id);
        }
        for (const w of wantBy.values()) grow.push({ rowId: null, n: w.quantity, w });
        const after = target.get(name).qty;
        if (after !== before) {
          log.run(deckId, after > before ? 'add' : 'remove', name, Math.abs(after - before), board);
          changed += Math.abs(after - before);
        }
        // Done here: the name-level cuts and adds below skip it
        have.delete(name);
        target.delete(name);
      }
      for (const { rowId, n, w } of grow) {
        let id = rowId;
        if (id) {
          db.run(`UPDATE deck_cards SET quantity = quantity + ? WHERE id = ?`, [n, id]);
        } else {
          if (board === 'mainboard') freeFromMaybeboard(deckId, w.printingId);
          id = Number(db.run(
            `INSERT INTO deck_cards (deck_id, printing_id, quantity, is_sideboard, is_commander, board_type, tags, color_category, notes) VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?)`,
            [deckId, w.printingId, w.quantity, isSideboard, board, w.tags, w.color_category, w.notes]
          ).lastInsertRowid);
          settle.push({ id, w });
        }
      }
      // Owned copies back up to the saved count where the collection has them free; proxies as saved
      for (const { id, w } of settle) {
        db.run(`UPDATE deck_cards SET foil_quantity = ? WHERE id = ?`, [w.foil, id]);
        const { owned_quantity: owned } = db.get(`SELECT owned_quantity FROM deck_cards WHERE id = ?`, [id]);
        if (w.owned > owned) claimFreeCopies(userId, id, w.owned - owned);
        db.run(`UPDATE deck_cards SET proxy_quantity = ? WHERE id = ?`, [w.proxy, id]);
      }

      // Cuts: copies over the version's count, newest rows first
      for (const [name, list2] of have) {
        let extra = list2.reduce((s, r) => s + r.quantity, 0) - (target.get(name)?.qty || 0);
        if (extra <= 0) continue;
        log.run(deckId, 'remove', name, extra, board);
        changed += extra;
        for (const r of [...list2].reverse()) {
          if (extra <= 0) break;
          const take = Math.min(extra, r.quantity);
          if (take === r.quantity) db.run(`DELETE FROM deck_cards WHERE id = ?`, [r.id]);
          else db.run(`UPDATE deck_cards SET quantity = quantity - ? WHERE id = ?`, [take, r.id]);
          extra -= take;
        }
      }
      // Adds: copies the version has that the deck doesn't
      for (const [name, { card, qty }] of target) {
        const current = (have.get(name) || []).reduce((s, r) => s + r.quantity, 0);
        const short = qty - current;
        if (short <= 0) continue;
        let rowId = have.get(name)?.[0]?.id;
        if (rowId) {
          db.run(`UPDATE deck_cards SET quantity = quantity + ? WHERE id = ?`, [short, rowId]);
        } else {
          const printingId = pickPrinting(deckId, card.id, isSideboard);
          if (!printingId) {
            missing.push(name);
            continue;
          }
          rowId = Number(db.run(
            `INSERT INTO deck_cards (deck_id, printing_id, quantity, is_sideboard, is_commander, board_type) VALUES (?, ?, ?, ?, 0, ?)`,
            [deckId, printingId, short, isSideboard, board]
          ).lastInsertRowid);
        }
        claimFreeCopies(userId, rowId, short);
        log.run(deckId, 'add', name, short, board);
        changed += short;
      }
    }
    if (boardsKnown) {
      const commanders = new Set((version.commanders || []).map((n) => String(lookup.get(String(n).toLowerCase())?.name || n)));
      const mainRows = db.all(
        `SELECT dc.id, c.name, dc.is_commander FROM deck_cards dc JOIN printings p ON dc.printing_id = p.id JOIN cards c ON p.card_id = c.id
         WHERE dc.deck_id = ? AND COALESCE(dc.board_type, CASE WHEN dc.is_sideboard = 1 THEN 'sideboard' ELSE 'mainboard' END) = 'mainboard'`,
        [deckId]
      );
      for (const r of mainRows) {
        const should = commanders.has(r.name) ? 1 : 0;
        if (r.is_commander !== should) db.run(`UPDATE deck_cards SET is_commander = ? WHERE id = ?`, [should, r.id]);
      }
    }
    db.run(`UPDATE decks SET updated_at = CURRENT_TIMESTAMP WHERE id = ?`, [deckId]);
  });

  return { changed, saved, missing: [...new Set(missing)] };
}
