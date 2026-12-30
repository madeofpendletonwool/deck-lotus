import db from '../db/connection.js';
import crypto from 'crypto';
import { validateDeck, FORMATS, isCubeFormat, DEFAULT_CUBE_SETTINGS, parsePointsList } from '../../shared/formats.js';
import { getSettings } from './settingsService.js';
import { PRINTING_PRICE_SQL, DECK_ROW_PRICE_SQL, CHEAPEST_PRINTING_SQL, DEFAULT_PRINTING_ORDER_SQL } from './pricingService.js';
import { claimFreeCopies, claimFreeCopiesForDeck, deckReadiness, isExactDeck, rematchDeck } from './ownershipService.js';
import { foilCopies } from '../../shared/finishes.js';
import { HOLDS_COPIES_SQL } from '../db/ownership.js';
import { annotateLoans } from './loanService.js';
import { MAX_DECKS, boardOf, cleanDeckSettings, copiesOf } from '../utils/limits.js';
import { groupDeckTokens } from '../utils/relatedCards.js';

const BOARD_TYPE_SQL = `COALESCE(board_type, CASE WHEN is_sideboard = 1 THEN 'sideboard' ELSE 'mainboard' END)`;
const RARITY_RANK_SQL = `CASE rarity WHEN 'common' THEN 0 WHEN 'uncommon' THEN 1 WHEN 'rare' THEN 2 WHEN 'mythic' THEN 3 ELSE 4 END`;

/** Deck settings are stored as JSON text; hand back an object either way. */
function parseSettings(raw) {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? cleanDeckSettings(parsed) : {};
  } catch {
    return {};
  }
}

/** Clean a settings object from a request: plain JSON values only, and a size cap. */
function serializeSettings(settings) {
  if (settings === undefined) return undefined;
  if (settings === null) return null;
  if (typeof settings !== 'object' || Array.isArray(settings)) throw Object.assign(new Error('settings must be an object'), { statusCode: 400 });
  const text = JSON.stringify(cleanDeckSettings(settings));
  if (text.length > 10000) throw Object.assign(new Error('settings are too large'), { statusCode: 400 });
  return text;
}

/** Tags arrive as an array of strings; store a de-duplicated, trimmed JSON array (or NULL). */
function serializeTags(tags) {
  if (tags === undefined) return undefined;
  if (tags === null) return null;
  if (!Array.isArray(tags)) throw Object.assign(new Error('tags must be an array'), { statusCode: 400 });
  const clean = [...new Set(tags.map((t) => String(t).trim().slice(0, 40)).filter(Boolean))].slice(0, 30);
  return clean.length ? JSON.stringify(clean) : null;
}

const COLOR_CATEGORY_IDS = new Set(['W', 'U', 'B', 'R', 'G', 'M', 'H', 'C', 'L']);

// ---- Deck history (every deck's adds and cuts) ----

function logChange(deckId, action, cardName, quantity, boardType = 'mainboard') {
  if (!cardName || !quantity) return;
  db.run(
    `INSERT INTO deck_changes (deck_id, action, card_name, quantity, board_type) VALUES (?, ?, ?, ?, ?)`,
    [deckId, action, cardName, quantity, boardType || 'mainboard']
  );
}

function deckCardInfo(deckId, deckCardId) {
  return db.get(
    `SELECT dc.id, dc.quantity, COALESCE(dc.board_type, CASE WHEN dc.is_sideboard = 1 THEN 'sideboard' ELSE 'mainboard' END) as board_type, c.name
     FROM deck_cards dc JOIN printings p ON dc.printing_id = p.id JOIN cards c ON p.card_id = c.id
     WHERE dc.id = ? AND dc.deck_id = ?`,
    [deckCardId, deckId]
  );
}

function ownedDeck(deckId, userId) {
  const deck = db.get(`SELECT id, format FROM decks WHERE id = ? AND user_id = ?`, [deckId, userId]);
  if (!deck) throw new Error('Deck not found or access denied');
  return deck;
}

/**
 * Get all decks for a user
 */
export function getUserDecks(userId) {
  const decks = db.all(
    `SELECT d.*,
      (SELECT COALESCE(SUM(quantity), 0) FROM deck_cards WHERE deck_id = d.id AND (board_type = 'mainboard' OR (board_type IS NULL AND is_sideboard = 0))) as mainboard_count,
      (SELECT COALESCE(SUM(quantity), 0) FROM deck_cards WHERE deck_id = d.id AND (board_type = 'sideboard' OR (board_type IS NULL AND is_sideboard = 1))) as sideboard_count,
      (SELECT COALESCE(SUM(quantity), 0) FROM deck_cards WHERE deck_id = d.id AND board_type = 'maybeboard') as maybeboard_count
     FROM decks d
     WHERE user_id = ?
     ORDER BY updated_at DESC`,
    [userId]
  );

  const totals = deckTotals(userId);
  const readiness = deckReadiness(userId);

  // Cover image: the commander if there is one, otherwise the highest mana value creature.
  // Stable on purpose, so a deck's tile doesn't change every time the page loads.
  return decks.map(deck => {
    const randomCard = db.get(
      `SELECT p.image_url, p.uuid
       FROM deck_cards dc
       JOIN printings p ON dc.printing_id = p.id
       JOIN cards c ON p.card_id = c.id
       WHERE dc.deck_id = ? AND (dc.board_type = 'mainboard' OR (dc.board_type IS NULL AND dc.is_sideboard = 0)) AND p.image_url IS NOT NULL
       ORDER BY
         dc.is_commander DESC,
         CASE WHEN c.type_line LIKE '%Creature%' THEN 0 ELSE 1 END,
         c.cmc DESC,
         c.name
       LIMIT 1`,
      [deck.id]
    );

    return {
      ...deck,
      total_price: totals.get(deck.id) ?? 0,
      ready: readiness.get(deck.id)?.ready ?? null,
      missing_count: readiness.get(deck.id)?.missing ?? null,
      preview_image: randomCard?.image_url || null
    };
  });
}

/**
 * Every deck's value in one query, priced the way the deck builder's total is (getDeckPrice):
 * each card's printing, or the card's cheapest paper price when the printing has none.
 */
function deckTotals(userId) {
  const rows = db.all(
    `SELECT dc.deck_id, dc.quantity,
      COALESCE(${DECK_ROW_PRICE_SQL}, ${CHEAPEST_PRINTING_SQL}) as price
     FROM deck_cards dc
     JOIN decks d ON d.id = dc.deck_id
     JOIN printings p ON dc.printing_id = p.id
     WHERE d.user_id = ? AND ${HOLDS_COPIES_SQL}`,
    [userId]
  );
  const totals = new Map();
  for (const row of rows) {
    if (row.price == null) continue;
    totals.set(row.deck_id, (totals.get(row.deck_id) || 0) + row.price * row.quantity);
  }
  return totals;
}

/**
 * Get deck by ID (only if owned by user)
 */
export function getDeckById(deckId, userId) {
  const deck = db.get(
    `SELECT * FROM decks WHERE id = ? AND user_id = ?`,
    [deckId, userId]
  );

  if (!deck) {
    return null;
  }

  // Get all cards in deck with full details
  const cards = db.all(
    `SELECT
      dc.id as deck_card_id,
      dc.quantity,
      dc.is_sideboard,
      COALESCE(dc.board_type, CASE WHEN dc.is_sideboard = 1 THEN 'sideboard' ELSE 'mainboard' END) as board_type,
      dc.is_commander,
      p.id as printing_id,
      p.card_id,
      p.set_code,
      p.collector_number,
      p.rarity,
      p.artist,
      p.image_url,
      p.uuid,
      s.name as set_name,
      c.name,
      c.mana_cost,
      c.cmc,
      c.colors,
      c.color_identity,
      c.type_line,
      c.oracle_text,
      c.power,
      c.toughness,
      c.loyalty,
      c.layout,
      c.edhrec_rank,
      c.leadership_skills,
      dc.tags,
      dc.color_category,
      dc.notes,
      dc.owned_quantity,
      dc.proxy_quantity,
      dc.foil_quantity,
      p.finishes,
      (SELECT COALESCE(SUM(op.quantity), 0) FROM owned_printings op JOIN printings op_p ON op.printing_id = op_p.id WHERE op.user_id = ? AND op_p.card_id = c.id) as collection_quantity,
      (SELECT COALESCE(SUM(dc2.owned_quantity), 0) FROM deck_cards dc2 JOIN decks d2 ON d2.id = dc2.deck_id JOIN printings p2 ON p2.id = dc2.printing_id WHERE d2.user_id = ? AND p2.card_id = c.id) as assigned_quantity
     FROM deck_cards dc
     JOIN printings p ON dc.printing_id = p.id
     JOIN cards c ON p.card_id = c.id
     LEFT JOIN sets s ON p.set_code = s.code
     WHERE dc.deck_id = ?
     ORDER BY
       CASE board_type
         WHEN 'mainboard' THEN 0
         WHEN 'sideboard' THEN 1
         WHEN 'maybeboard' THEN 2
         ELSE 3
       END,
       c.cmc, c.name`,
    [userId, userId, deckId]
  );

  return {
    ...deck,
    settings: parseSettings(deck.settings),
    // Copies out on loan aren't free, and a row they left short says who has them
    cards: annotateLoans(userId, deck.id, annotateVersions(userId, deck.id, cards)).map(withOwnership),
  };
}

/**
 * For each row: foil_quantity (its foil copies, given the finishes the printing comes in),
 * version_quantity (copies you own of that exact printing and finish) and, in a deck that matches
 * exact versions, exact: 1.
 */
function annotateVersions(userId, deckId, cards) {
  const version = (c) => `${c.card_id}|${c.set_code}|${c.collector_number ?? ''}`;
  const owned = new Map(db.all(
    `SELECT p.card_id, p.set_code, p.collector_number,
            SUM(CASE WHEN op.finish = 'nonfoil' THEN op.quantity ELSE 0 END) AS nonfoil,
            SUM(CASE WHEN op.finish = 'nonfoil' THEN 0 ELSE op.quantity END) AS foil
     FROM owned_printings op JOIN printings p ON p.id = op.printing_id
     WHERE op.user_id = ? AND p.card_id IN (SELECT p2.card_id FROM deck_cards dc JOIN printings p2 ON p2.id = dc.printing_id WHERE dc.deck_id = ?)
     GROUP BY p.card_id, p.set_code, p.collector_number`,
    [userId, deckId]
  ).map((r) => [version(r), r]));
  const exact = isExactDeck(deckId);
  return cards.map((c) => {
    const have = owned.get(version(c)) || { foil: 0, nonfoil: 0 };
    const foil = foilCopies(c);
    return {
      ...c,
      foil_quantity: foil,
      version_quantity: Math.min(foil, have.foil) + Math.min(c.quantity - foil, have.nonfoil),
      ...(exact ? { exact: 1 } : {}),
    };
  });
}

/**
 * A deck row's ownership, per deck: owned_quantity is the copies of it from your collection that
 * are in this deck, free_quantity the copies you own that no deck holds. A row is owned when all
 * its copies are in the deck. Maybeboard rows hold none, so they count as owned when free copies
 * would cover them.
 *
 * In a deck that matches exact versions, free_quantity only counts copies of the row's version.
 *
 * proxy_quantity is the copies that are proxies. A row is covered (is_covered) when real copies
 * and proxies between them fill it, so it isn't missing; is_proxied when some of those are proxies.
 */
function withOwnership(card) {
  const { assigned_quantity, ...rest } = card;
  let free = Math.max(0, (card.collection_quantity || 0) - (assigned_quantity || 0) - (card.lent_quantity || 0));
  if (card.exact) free = Math.min(free, Math.max(0, card.version_quantity - card.owned_quantity));
  const maybe = card.board_type === 'maybeboard';
  const covered = maybe ? free : card.owned_quantity;
  const proxies = maybe ? 0 : Math.max(0, Number(card.proxy_quantity) || 0);
  return {
    ...rest,
    proxy_quantity: proxies,
    free_quantity: free,
    is_owned: covered >= card.quantity ? 1 : 0,
    is_proxied: proxies > 0 ? 1 : 0,
    is_covered: covered + proxies >= card.quantity ? 1 : 0,
  };
}

/** Refuse another deck once a user has far more than anyone needs. */
export function assertDeckRoom(userId) {
  const { n } = db.get('SELECT COUNT(*) AS n FROM decks WHERE user_id = ?', [userId]);
  if (n >= MAX_DECKS) throw Object.assign(new Error(`You can have at most ${MAX_DECKS} decks`), { statusCode: 400 });
}

/**
 * Create a new deck
 */
export function createDeck(userId, name, format, description, settings = undefined) {
  assertDeckRoom(userId);
  // A new cube starts with the default draft settings so its tools work straight away
  const initial = settings ?? (isCubeFormat(format) ? { ...DEFAULT_CUBE_SETTINGS } : undefined);
  const result = db.run(
    `INSERT INTO decks (user_id, name, format, description, settings) VALUES (?, ?, ?, ?, ?)`,
    [userId, name, format || null, description || null, serializeSettings(initial) ?? null]
  );

  return {
    id: result.lastInsertRowid,
    user_id: userId,
    name,
    format,
    description,
    settings: initial || {},
  };
}

/**
 * Update deck
 */
export function updateDeck(deckId, userId, updates) {
  const { name, format, description, settings } = updates;

  // Check if deck belongs to user
  const deck = db.get(
    `SELECT id FROM decks WHERE id = ? AND user_id = ?`,
    [deckId, userId]
  );

  if (!deck) {
    throw new Error('Deck not found or access denied');
  }

  const wasExact = isExactDeck(deckId);
  const fields = [];
  const params = [];

  if (name !== undefined) {
    fields.push('name = ?');
    params.push(name);
  }
  if (format !== undefined) {
    fields.push('format = ?');
    params.push(format);
  }
  if (description !== undefined) {
    fields.push('description = ?');
    params.push(description);
  }
  if (settings !== undefined) {
    fields.push('settings = ?');
    params.push(serializeSettings(settings));
  }

  fields.push('updated_at = CURRENT_TIMESTAMP');

  if (fields.length === 1) {
    // Only updated_at, no changes
    return getDeckById(deckId, userId);
  }

  params.push(deckId, userId);

  db.run(
    `UPDATE decks SET ${fields.join(', ')} WHERE id = ? AND user_id = ?`,
    params
  );
  // Copies that no longer count go back to the collection, and ones that now do come in
  if (settings !== undefined && isExactDeck(deckId) !== wasExact) db.transaction(() => rematchDeck(userId, deckId));

  return getDeckById(deckId, userId);
}

/**
 * Delete deck
 */
export function deleteDeck(deckId, userId) {
  const result = db.run(
    `DELETE FROM decks WHERE id = ? AND user_id = ?`,
    [deckId, userId]
  );

  return result.changes > 0;
}

/**
 * Add card to deck
 */
export function addCardToDeck(deckId, userId, printingId, quantity = 1, isSideboard = false, isCommander = false, boardType = null) {
  ownedDeck(deckId, userId);

  quantity = copiesOf(quantity);

  // Determine board type
  const finalBoardType = boardType ? boardOf(boardType) : (isSideboard ? 'sideboard' : 'mainboard');

  // The mainboard and maybeboard share is_sideboard = 0, so they can't hold the same printing.
  // Adding one the other board already has uses another printing of the card instead.
  const isSide = finalBoardType === 'sideboard' ? 1 : 0;
  const taken = db.get(
    `SELECT ${BOARD_TYPE_SQL} AS board_type FROM deck_cards WHERE deck_id = ? AND printing_id = ? AND is_sideboard = ?`,
    [deckId, printingId, isSide]
  );
  if (taken && taken.board_type !== finalBoardType) {
    const alt = db.get(
      `SELECT p.id FROM printings p
       WHERE p.card_id = (SELECT card_id FROM printings WHERE id = ?)
         AND p.id NOT IN (SELECT printing_id FROM deck_cards WHERE deck_id = ? AND is_sideboard = ?)
       ORDER BY ${DEFAULT_PRINTING_ORDER_SQL}
       LIMIT 1`,
      [printingId, deckId, isSide]
    );
    if (!alt) throw Object.assign(new Error(`That card is already in your ${taken.board_type}`), { statusCode: 409 });
    printingId = alt.id;
  }

  // Check if card already exists in deck
  const existing = db.get(
    `SELECT id, quantity FROM deck_cards
     WHERE deck_id = ? AND printing_id = ? AND board_type = ?`,
    [deckId, printingId, finalBoardType]
  );

  let rowId;
  if (existing) {
    // Update quantity
    db.run(
      `UPDATE deck_cards SET quantity = quantity + ?, is_commander = MAX(is_commander, ?)
       WHERE id = ?`,
      [quantity, isCommander ? 1 : 0, existing.id]
    );
    rowId = existing.id;
  } else {
    // Insert new
    rowId = db.run(
      `INSERT INTO deck_cards (deck_id, printing_id, quantity, is_sideboard, is_commander, board_type)
       VALUES (?, ?, ?, ?, ?, ?)`,
      // is_sideboard follows the board, whichever of the two the caller sent
      [deckId, printingId, quantity, isSide, isCommander ? 1 : 0, finalBoardType]
    ).lastInsertRowid;
  }
  // New copies take any you own that no deck is using
  claimFreeCopies(userId, rowId, quantity);

  const card = db.get(`SELECT c.name FROM printings p JOIN cards c ON p.card_id = c.id WHERE p.id = ?`, [printingId]);
  logChange(deckId, 'add', card?.name, quantity, finalBoardType);

  // Update deck timestamp
  db.run(`UPDATE decks SET updated_at = CURRENT_TIMESTAMP WHERE id = ?`, [deckId]);

  return getDeckById(deckId, userId);
}

export const DECK_BOARDS = ['mainboard', 'sideboard', 'maybeboard'];

/**
 * Add scanned copies of a printing to a deck, inside the caller's transaction. `deck` is
 * { id, format } and already checked to be the user's.
 *
 * A deck holds a printing once per is_sideboard value, and the mainboard and maybeboard share
 * is_sideboard = 0. So when the printing is already on the other one of those two boards, the
 * copies join that row. A card scanned into the mainboard that was sitting in the maybeboard
 * moves up to the mainboard, which is what putting a physical card in a deck means.
 * Returns the board the copies ended up on.
 */
export function addScannedPrintingToDeck(deck, printingId, quantity, board = 'mainboard') {
  const isSideboard = board === 'sideboard' ? 1 : 0;
  const row = db.get(
    `SELECT id, COALESCE(board_type, CASE WHEN is_sideboard = 1 THEN 'sideboard' ELSE 'mainboard' END) AS board_type
     FROM deck_cards WHERE deck_id = ? AND printing_id = ? AND is_sideboard = ?`,
    [deck.id, printingId, isSideboard]
  );
  let landed = board;
  let rowId = row?.id;
  if (!row) {
    rowId = db.run(
      `INSERT INTO deck_cards (deck_id, printing_id, quantity, is_sideboard, board_type) VALUES (?, ?, ?, ?, ?)`,
      [deck.id, printingId, quantity, isSideboard, board]
    ).lastInsertRowid;
  } else if (row.board_type === board || (row.board_type === 'maybeboard' && board === 'mainboard')) {
    db.run(`UPDATE deck_cards SET quantity = quantity + ?, board_type = ? WHERE id = ?`, [quantity, board, row.id]);
  } else {
    // Asked for the maybeboard, but the printing is already in the mainboard: add it there
    db.run(`UPDATE deck_cards SET quantity = quantity + ? WHERE id = ?`, [quantity, row.id]);
    landed = row.board_type;
  }
  // A scanned card is a physical copy: put free copies (including any this scan just added) in the deck
  const owner = db.get(`SELECT user_id FROM decks WHERE id = ?`, [deck.id]);
  if (owner) claimFreeCopies(owner.user_id, rowId, quantity);
  const card = db.get(`SELECT c.name FROM printings p JOIN cards c ON p.card_id = c.id WHERE p.id = ?`, [printingId]);
  logChange(deck.id, 'add', card?.name, quantity, landed);
  return landed;
}

/**
 * A deck can only hold a printing once per is_sideboard value. When a row is switched to a printing
 * another row already uses, combine the two so the copies aren't lost.
 * Returns true if the rows were merged, false if the row can simply take the new printing.
 */
function mergeIntoExistingPrinting(deckId, deckCardId, printingId) {
  const row = db.get(
    `SELECT id, quantity, owned_quantity, proxy_quantity, foil_quantity, is_sideboard, is_commander, board_type FROM deck_cards WHERE id = ? AND deck_id = ?`,
    [deckCardId, deckId]
  );
  if (!row) return false;

  const other = db.get(
    `SELECT id, board_type FROM deck_cards
     WHERE deck_id = ? AND printing_id = ? AND is_sideboard = ? AND id != ?`,
    [deckId, printingId, row.is_sideboard, row.id]
  );
  if (!other) return false;

  // The mainboard and maybeboard share is_sideboard = 0, so the constraint stops them holding the
  // same printing. Merging would silently move copies between boards, so refuse instead.
  if (other.board_type !== row.board_type) {
    const error = new Error(`That printing is already in your ${other.board_type}`);
    error.statusCode = 409;
    throw error;
  }

  db.transaction(() => {
    db.run(
      `UPDATE deck_cards SET quantity = quantity + ?, owned_quantity = owned_quantity + ?, proxy_quantity = proxy_quantity + ?, foil_quantity = foil_quantity + ?, is_commander = MAX(is_commander, ?) WHERE id = ?`,
      [row.quantity, row.owned_quantity, row.proxy_quantity, row.foil_quantity, row.is_commander, other.id]
    );
    db.run(`DELETE FROM deck_cards WHERE id = ?`, [row.id]);
  });
  return true;
}

/**
 * Moving a row to another board where the deck already has its printing would break the
 * one-printing-per-is_sideboard rule. When that row is on the board asked for, the copies join it.
 * When it's on the other board sharing is_sideboard (mainboard and maybeboard), refuse.
 * Returns true if the rows were merged.
 */
function mergeIntoBoard(deckId, deckCardId, boardType) {
  const row = db.get(
    `SELECT id, printing_id, quantity, owned_quantity, proxy_quantity, foil_quantity, is_commander, ${BOARD_TYPE_SQL} AS board_type
     FROM deck_cards WHERE id = ? AND deck_id = ?`,
    [deckCardId, deckId]
  );
  if (!row || row.board_type === boardType) return false;
  const other = db.get(
    `SELECT id, ${BOARD_TYPE_SQL} AS board_type FROM deck_cards
     WHERE deck_id = ? AND printing_id = ? AND is_sideboard = ? AND id != ?`,
    [deckId, row.printing_id, boardType === 'sideboard' ? 1 : 0, row.id]
  );
  if (!other) return false;
  if (other.board_type !== boardType) {
    throw Object.assign(new Error(`That printing is already in your ${other.board_type}`), { statusCode: 409 });
  }
  const before = deckCardInfo(deckId, row.id);
  db.transaction(() => {
    db.run(
      `UPDATE deck_cards SET quantity = quantity + ?, owned_quantity = owned_quantity + ?, proxy_quantity = proxy_quantity + ?, foil_quantity = foil_quantity + ?, is_commander = MAX(is_commander, ?) WHERE id = ?`,
      [row.quantity, row.owned_quantity, row.proxy_quantity, row.foil_quantity, row.is_commander, other.id]
    );
    db.run(`DELETE FROM deck_cards WHERE id = ?`, [row.id]);
    if (before) {
      logChange(deckId, 'remove', before.name, before.quantity, before.board_type);
      logChange(deckId, 'add', before.name, before.quantity, boardType);
    }
  });
  return true;
}

/**
 * Update card quantity in deck
 */
export function updateDeckCard(deckId, userId, deckCardId, updates) {
  ownedDeck(deckId, userId);
  const { isSideboard, isCommander, printingId, boardType, tags, colorCategory, notes, foilQuantity } = updates;
  // 0 or less takes the card out
  const quantity = updates.quantity === undefined ? undefined : Number(updates.quantity) <= 0 ? 0 : copiesOf(updates.quantity);
  if (boardType !== undefined) boardOf(boardType);
  const before = deckCardInfo(deckId, deckCardId);

  const fields = [];
  const params = [];

  if (quantity !== undefined) {
    if (quantity <= 0) {
      // Remove card if quantity is 0 or less
      return removeCardFromDeck(deckId, userId, deckCardId);
    }
    fields.push('quantity = ?');
    params.push(quantity);
  }
  // More copies of an all-foil row are foil too
  const row = db.get(`SELECT quantity, foil_quantity FROM deck_cards WHERE id = ? AND deck_id = ?`, [deckCardId, deckId]);
  if (foilQuantity !== undefined) {
    const foil = Number(foilQuantity);
    if (!Number.isInteger(foil) || foil < 0) throw Object.assign(new Error('foilQuantity must be a whole number of copies'), { statusCode: 400 });
    fields.push('foil_quantity = ?');
    params.push(foil);
  } else if (quantity > row?.quantity && row.foil_quantity === row.quantity) {
    fields.push('foil_quantity = ?');
    params.push(quantity);
  }
  if (boardType !== undefined && mergeIntoBoard(deckId, deckCardId, boardType)) {
    db.run(`UPDATE decks SET updated_at = CURRENT_TIMESTAMP WHERE id = ?`, [deckId]);
    return getDeckById(deckId, userId);
  }
  if (boardType !== undefined) {
    fields.push('board_type = ?');
    params.push(boardType);
    // Update is_sideboard for backward compatibility
    fields.push('is_sideboard = ?');
    params.push(boardType === 'sideboard' ? 1 : 0);
  } else if (isSideboard !== undefined) {
    // Backward compatibility
    fields.push('is_sideboard = ?');
    params.push(isSideboard ? 1 : 0);
    fields.push('board_type = ?');
    params.push(isSideboard ? 'sideboard' : 'mainboard');
  }
  if (isCommander !== undefined) {
    fields.push('is_commander = ?');
    params.push(isCommander ? 1 : 0);
  }
  if (tags !== undefined) {
    fields.push('tags = ?');
    params.push(serializeTags(tags));
  }
  if (colorCategory !== undefined) {
    fields.push('color_category = ?');
    params.push(COLOR_CATEGORY_IDS.has(colorCategory) ? colorCategory : null);
  }
  if (notes !== undefined) {
    fields.push('notes = ?');
    params.push(notes ? String(notes).slice(0, 1000) : null);
  }
  if (printingId !== undefined) {
    if (mergeIntoExistingPrinting(deckId, deckCardId, printingId)) {
      if (isExactDeck(deckId)) rematchDeck(userId, deckId);
      db.run(`UPDATE decks SET updated_at = CURRENT_TIMESTAMP WHERE id = ?`, [deckId]);
      return getDeckById(deckId, userId);
    }
    fields.push('printing_id = ?');
    params.push(printingId);
  }

  if (fields.length === 0) {
    return getDeckById(deckId, userId);
  }

  params.push(deckCardId, deckId);

  db.run(
    `UPDATE deck_cards SET ${fields.join(', ')}
     WHERE id = ? AND deck_id = ?`,
    params
  );

  const after = deckCardInfo(deckId, deckCardId);
  if (before) logRowChange(deckId, before, after);
  if ((printingId !== undefined || foilQuantity !== undefined) && isExactDeck(deckId)) rematchDeck(userId, deckId);
  else claimForGrowth(userId, before, after);

  // Update deck timestamp
  db.run(`UPDATE decks SET updated_at = CURRENT_TIMESTAMP WHERE id = ?`, [deckId]);

  return getDeckById(deckId, userId);
}

/**
 * A row that now asks for more copies (more of them, or out of the maybeboard) takes free copies
 * for the difference. Copies it already had stay; one you took out of the deck isn't put back.
 */
function claimForGrowth(userId, before, after) {
  if (!before || !after || after.board_type === 'maybeboard') return;
  const grew = before.board_type === 'maybeboard' ? after.quantity : after.quantity - before.quantity;
  if (grew > 0) claimFreeCopies(userId, after.id, grew);
}

/** Record what a row edit changed: copies added or removed, or a move between boards. */
function logRowChange(deckId, before, after) {
  if (!after) {
    logChange(deckId, 'remove', before.name, before.quantity, before.board_type);
    return;
  }
  if (before.board_type !== after.board_type) {
    logChange(deckId, 'remove', before.name, before.quantity, before.board_type);
    logChange(deckId, 'add', after.name, after.quantity, after.board_type);
  } else if (after.quantity !== before.quantity) {
    const diff = after.quantity - before.quantity;
    logChange(deckId, diff > 0 ? 'add' : 'remove', after.name, Math.abs(diff), after.board_type);
  }
}

/**
 * Change many cards at once: add or remove tags, set a color category, move boards, make them
 * foil (or not), or remove them.
 * Used by the cube editor's multi-select.
 */
export function bulkUpdateDeckCards(deckId, userId, deckCardIds, changes = {}) {
  ownedDeck(deckId, userId);
  if (!Array.isArray(deckCardIds) || deckCardIds.length === 0) return getDeckById(deckId, userId);
  if (deckCardIds.length > 2000) throw Object.assign(new Error('Too many cards at once'), { statusCode: 400 });
  const { addTags = [], removeTags = [], colorCategory, boardType, foil, remove } = changes;

  db.transaction(() => {
    for (const id of deckCardIds) {
      const row = db.get(`SELECT id, tags FROM deck_cards WHERE id = ? AND deck_id = ?`, [id, deckId]);
      if (!row) continue;
      const before = deckCardInfo(deckId, id);

      if (remove) {
        if (before) logChange(deckId, 'remove', before.name, before.quantity, before.board_type);
        db.run(`DELETE FROM deck_cards WHERE id = ?`, [id]);
        continue;
      }

      if (addTags.length || removeTags.length) {
        let tags = [];
        try { tags = JSON.parse(row.tags || '[]'); } catch { tags = []; }
        const drop = new Set(removeTags.map((t) => String(t).toLowerCase()));
        tags = tags.filter((t) => !drop.has(String(t).toLowerCase()));
        for (const t of addTags) if (!tags.some((x) => x.toLowerCase() === String(t).toLowerCase())) tags.push(t);
        db.run(`UPDATE deck_cards SET tags = ? WHERE id = ?`, [serializeTags(tags), id]);
      }
      if (colorCategory !== undefined) {
        db.run(`UPDATE deck_cards SET color_category = ? WHERE id = ?`, [COLOR_CATEGORY_IDS.has(colorCategory) ? colorCategory : null, id]);
      }
      if (typeof foil === 'boolean') db.run(`UPDATE deck_cards SET foil_quantity = ${foil ? 'quantity' : '0'} WHERE id = ?`, [id]);
      if (boardType && ['mainboard', 'sideboard', 'maybeboard'].includes(boardType)) {
        try {
          db.run(`UPDATE deck_cards SET board_type = ?, is_sideboard = ? WHERE id = ?`, [boardType, boardType === 'sideboard' ? 1 : 0, id]);
        } catch (error) {
          // The same printing is already on the other board (see mergeIntoExistingPrinting); leave this one
          if (!/UNIQUE/.test(error.message)) throw error;
        }
        const after = deckCardInfo(deckId, id);
        if (before) logRowChange(deckId, before, after);
        claimForGrowth(userId, before, after);
      }
    }
    if (typeof foil === 'boolean' && isExactDeck(deckId)) rematchDeck(userId, deckId);
    db.run(`UPDATE decks SET updated_at = CURRENT_TIMESTAMP WHERE id = ?`, [deckId]);
  });

  return getDeckById(deckId, userId);
}

/**
 * A deck's change history, newest first, grouped into days for display.
 */
export function getDeckHistory(deckId, userId, limit = 500) {
  ownedDeck(deckId, userId);
  // Card data comes along so a cut card's color is known after it has left the cube
  return db.all(
    `SELECT dc.id, dc.action, dc.card_name, dc.quantity, dc.board_type, dc.created_at,
            c.colors, c.mana_cost, c.type_line
     FROM deck_changes dc LEFT JOIN cards c ON c.name = dc.card_name
     WHERE dc.deck_id = ? ORDER BY dc.created_at DESC, dc.id DESC LIMIT ?`,
    [deckId, Math.min(Number(limit) || 500, 20000)]
  );
}

// ---- Saved versions ----

const MAX_VERSIONS = 100; // saved by hand; automatic ones only appear when the list changed

const parseList = (raw) => {
  try {
    const parsed = JSON.parse(raw || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

function versionRow(v) {
  // Versions saved before full lists were kept (cube versions) only know the mainboard
  return { ...v, cards: parseList(v.cards), sideboard: parseList(v.sideboard), commanders: parseList(v.commanders), sideboard_known: v.sideboard != null, kind: v.kind || 'manual' };
}

export function getDeckVersions(deckId, userId) {
  ownedDeck(deckId, userId);
  return db.all(
    `SELECT id, name, cards, sideboard, commanders, kind, card_count, last_change_id, created_at FROM deck_versions WHERE deck_id = ? ORDER BY created_at DESC, id DESC`,
    [deckId]
  ).map(versionRow);
}

/**
 * The deck's list as it is now, by card name: mainboard and sideboard as [[name, quantity]]
 * sorted by name, and the commanders' names. The maybeboard isn't part of the list played.
 */
export function deckSnapshot(deckId) {
  const rows = db.all(
    `SELECT c.name, COALESCE(dc.board_type, CASE WHEN dc.is_sideboard = 1 THEN 'sideboard' ELSE 'mainboard' END) as board,
            SUM(dc.quantity) as quantity, MAX(dc.is_commander) as is_commander
     FROM deck_cards dc JOIN printings p ON dc.printing_id = p.id JOIN cards c ON p.card_id = c.id
     WHERE dc.deck_id = ? GROUP BY c.name, board ORDER BY c.name`,
    [deckId]
  );
  const main = rows.filter((r) => r.board === 'mainboard');
  return {
    cards: main.map((r) => [r.name, r.quantity]),
    sideboard: rows.filter((r) => r.board === 'sideboard').map((r) => [r.name, r.quantity]),
    commanders: main.filter((r) => r.is_commander).map((r) => r.name),
    count: main.reduce((s, r) => s + r.quantity, 0),
  };
}

/**
 * The deck's mainboard and sideboard rows by printing, for a version to restore exactly:
 * [{ board, uuid, name, quantity, owned, proxy, foil, tags, color_category, notes }]
 */
export function deckPrintings(deckId) {
  return db.all(
    `SELECT COALESCE(dc.board_type, CASE WHEN dc.is_sideboard = 1 THEN 'sideboard' ELSE 'mainboard' END) as board,
            p.uuid, c.name, dc.quantity, dc.owned_quantity as owned, dc.proxy_quantity as proxy, dc.foil_quantity as foil, dc.tags, dc.color_category, dc.notes
     FROM deck_cards dc JOIN printings p ON dc.printing_id = p.id JOIN cards c ON p.card_id = c.id
     WHERE dc.deck_id = ? ORDER BY dc.id`,
    [deckId]
  ).filter((r) => r.board === 'mainboard' || r.board === 'sideboard');
}

/** Save the deck as it is now under a name. kind: 'manual' | 'auto' | 'restore' | 'package' (before a mana base package) */
export function createDeckVersion(deckId, userId, name, kind = 'manual') {
  ownedDeck(deckId, userId);
  const label = String(name || '').trim().slice(0, 80);
  if (!label) throw Object.assign(new Error('A version needs a name'), { statusCode: 400 });
  const versionKind = ['manual', 'auto', 'restore', 'package'].includes(kind) ? kind : 'manual';
  if (versionKind === 'manual') {
    const { n } = db.get(`SELECT COUNT(*) as n FROM deck_versions WHERE deck_id = ? AND COALESCE(kind, 'manual') = 'manual'`, [deckId]);
    if (n >= MAX_VERSIONS) throw Object.assign(new Error(`A deck keeps at most ${MAX_VERSIONS} saved versions. Delete an old one first.`), { statusCode: 400 });
  }
  const snap = deckSnapshot(deckId);
  const { last } = db.get(`SELECT MAX(id) as last FROM deck_changes WHERE deck_id = ?`, [deckId]);
  const info = db.run(
    `INSERT INTO deck_versions (deck_id, name, cards, sideboard, commanders, kind, card_count, last_change_id, printings) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [deckId, label, JSON.stringify(snap.cards), JSON.stringify(snap.sideboard), JSON.stringify(snap.commanders), versionKind, snap.count, last ?? 0, JSON.stringify(deckPrintings(deckId))]
  );
  return getDeckVersions(deckId, userId).find((v) => v.id === Number(info.lastInsertRowid));
}

export function renameDeckVersion(deckId, userId, versionId, name) {
  ownedDeck(deckId, userId);
  const label = String(name || '').trim().slice(0, 80);
  if (!label) throw Object.assign(new Error('A version needs a name'), { statusCode: 400 });
  // A version you name is one you mean to keep
  const info = db.run(`UPDATE deck_versions SET name = ?, kind = 'manual' WHERE id = ? AND deck_id = ?`, [label, versionId, deckId]);
  if (!info.changes) throw Object.assign(new Error('Version not found'), { statusCode: 404 });
  return getDeckVersions(deckId, userId).find((v) => v.id === Number(versionId));
}

export function deleteDeckVersion(deckId, userId, versionId) {
  ownedDeck(deckId, userId);
  const info = db.run(`DELETE FROM deck_versions WHERE id = ? AND deck_id = ?`, [versionId, deckId]);
  if (!info.changes) throw Object.assign(new Error('Version not found'), { statusCode: 404 });
}

/**
 * Remove card from deck
 */
export function removeCardFromDeck(deckId, userId, deckCardId) {
  ownedDeck(deckId, userId);
  const before = deckCardInfo(deckId, deckCardId);
  if (before) logChange(deckId, 'remove', before.name, before.quantity, before.board_type);

  db.run(
    `DELETE FROM deck_cards WHERE id = ? AND deck_id = ?`,
    [deckCardId, deckId]
  );

  // Update deck timestamp
  db.run(`UPDATE decks SET updated_at = CURRENT_TIMESTAMP WHERE id = ?`, [deckId]);

  return getDeckById(deckId, userId);
}

/**
 * Get deck statistics
 */
export function getDeckStats(deckId, userId) {
  const deck = getDeckById(deckId, userId);

  if (!deck) {
    return null;
  }

  // Calculate mana curve
  const manaCurve = db.all(
    `SELECT
      CAST(c.cmc AS INTEGER) as cmc,
      COUNT(*) as count,
      SUM(dc.quantity) as total_cards
     FROM deck_cards dc
     JOIN printings p ON dc.printing_id = p.id
     JOIN cards c ON p.card_id = c.id
     WHERE dc.deck_id = ? AND (dc.board_type = 'mainboard' OR (dc.board_type IS NULL AND dc.is_sideboard = 0))
     GROUP BY CAST(c.cmc AS INTEGER)
     ORDER BY cmc`,
    [deckId]
  );

  // Calculate color distribution
  const colorDistribution = db.all(
    `SELECT
      c.colors,
      COUNT(*) as count,
      SUM(dc.quantity) as total_cards
     FROM deck_cards dc
     JOIN printings p ON dc.printing_id = p.id
     JOIN cards c ON p.card_id = c.id
     WHERE dc.deck_id = ? AND (dc.board_type = 'mainboard' OR (dc.board_type IS NULL AND dc.is_sideboard = 0))
     GROUP BY c.colors`,
    [deckId]
  );

  // Calculate type distribution
  const typeDistribution = db.all(
    `SELECT
      CASE
        WHEN c.type_line LIKE '%Creature%' THEN 'Creature'
        WHEN c.type_line LIKE '%Instant%' THEN 'Instant'
        WHEN c.type_line LIKE '%Sorcery%' THEN 'Sorcery'
        WHEN c.type_line LIKE '%Enchantment%' THEN 'Enchantment'
        WHEN c.type_line LIKE '%Artifact%' THEN 'Artifact'
        WHEN c.type_line LIKE '%Planeswalker%' THEN 'Planeswalker'
        WHEN c.type_line LIKE '%Land%' THEN 'Land'
        ELSE 'Other'
      END as type,
      COUNT(*) as count,
      SUM(dc.quantity) as total_cards
     FROM deck_cards dc
     JOIN printings p ON dc.printing_id = p.id
     JOIN cards c ON p.card_id = c.id
     WHERE dc.deck_id = ? AND (dc.board_type = 'mainboard' OR (dc.board_type IS NULL AND dc.is_sideboard = 0))
     GROUP BY type`,
    [deckId]
  );

  return {
    deck: {
      id: deck.id,
      name: deck.name,
      format: deck.format,
    },
    manaCurve,
    colorDistribution,
    typeDistribution,
  };
}

/**
 * Create a share link for a deck
 */
export function createDeckShare(deckId, userId) {
  // Verify deck ownership
  const deck = db.get(
    `SELECT id FROM decks WHERE id = ? AND user_id = ?`,
    [deckId, userId]
  );

  if (!deck) {
    throw new Error('Deck not found or access denied');
  }

  // Check if share already exists
  const existingShare = db.get(
    `SELECT share_token FROM deck_shares WHERE deck_id = ? AND user_id = ? AND is_active = 1`,
    [deckId, userId]
  );

  if (existingShare) {
    return existingShare.share_token;
  }

  // Generate unique share token
  const shareToken = crypto.randomBytes(16).toString('hex');

  db.run(
    `INSERT INTO deck_shares (deck_id, user_id, share_token)
     VALUES (?, ?, ?)`,
    [deckId, userId, shareToken]
  );

  return shareToken;
}

/**
 * Get deck by share token (public access, no authentication required)
 */
export function getDeckByShareToken(shareToken) {
  // Get share info
  const share = db.get(
    `SELECT ds.deck_id, ds.is_active, ds.expires_at, d.user_id
     FROM deck_shares ds
     JOIN decks d ON ds.deck_id = d.id
     WHERE ds.share_token = ?`,
    [shareToken]
  );

  if (!share) {
    return null;
  }

  // Check if share is active
  if (!share.is_active) {
    return null;
  }

  // Check if share is expired
  if (share.expires_at && new Date(share.expires_at) < new Date()) {
    return null;
  }

  // Get deck with cards (similar to getDeckById but without user ownership check)
  const deck = db.get(
    `SELECT id, name, format, description, settings, created_at, updated_at FROM decks WHERE id = ?`,
    [share.deck_id]
  );

  if (!deck) {
    return null;
  }

  // Get all cards in deck with full details
  const cards = db.all(
    `SELECT
      dc.id as deck_card_id,
      dc.quantity,
      dc.is_sideboard,
      COALESCE(dc.board_type, CASE WHEN dc.is_sideboard = 1 THEN 'sideboard' ELSE 'mainboard' END) as board_type,
      dc.is_commander,
      p.id as printing_id,
      p.card_id,
      p.set_code,
      p.collector_number,
      p.rarity,
      p.artist,
      p.image_url,
      p.uuid,
      s.name as set_name,
      c.name,
      c.mana_cost,
      c.cmc,
      c.colors,
      c.color_identity,
      c.type_line,
      c.oracle_text,
      c.power,
      c.toughness,
      c.loyalty,
      c.layout,
      c.edhrec_rank,
      dc.tags,
      dc.color_category,
      dc.foil_quantity,
      p.finishes,
      -- So the export's price filters work for anyone proxying a shared deck
      COALESCE(${DECK_ROW_PRICE_SQL}, ${CHEAPEST_PRINTING_SQL}) as price
     FROM deck_cards dc
     JOIN printings p ON dc.printing_id = p.id
     JOIN cards c ON p.card_id = c.id
     LEFT JOIN sets s ON p.set_code = s.code
     WHERE dc.deck_id = ?
       AND COALESCE(dc.board_type, CASE WHEN dc.is_sideboard = 1 THEN 'sideboard' ELSE 'mainboard' END) != 'maybeboard'
     ORDER BY dc.is_sideboard, c.cmc, c.name`,
    [share.deck_id]
  );

  return {
    ...deck,
    settings: parseSettings(deck.settings),
    cards: cards.map((c) => ({ ...c, foil_quantity: foilCopies(c) })),
    is_shared: true,
  };
}

/**
 * Render a shared deck as "quantity name" lines, commander first. Multi-face names follow what
 * MPC Autofill can find: names printed on one side are joined, so "Fire // Ice" becomes
 * "Fire Ice", and anything else uses its front name. Mirrors mpcName in the client's deckExport.js.
 */
export function formatSharedDeckAsText(deck) {
  const oneSidedLayouts = new Set(['split', 'aftermath', 'flip']);
  const totals = new Map();

  const ordered = [...deck.cards].sort((a, b) => (b.is_commander || 0) - (a.is_commander || 0));
  for (const card of ordered) {
    const name = oneSidedLayouts.has(card.layout) ? card.name.replaceAll(' // ', ' ') : card.name.split(' // ')[0];
    totals.set(name, (totals.get(name) || 0) + card.quantity);
  }

  return [...totals].map(([name, quantity]) => `${quantity} ${name}`).join('\n');
}

/**
 * Delete/deactivate a deck share
 */
export function deleteDeckShare(deckId, userId) {
  const result = db.run(
    `UPDATE deck_shares SET is_active = 0
     WHERE deck_id = ? AND user_id = ?`,
    [deckId, userId]
  );

  return result.changes > 0;
}

/**
 * Import a shared deck to user's collection
 */
export function importSharedDeck(shareToken, userId) {
  // Get the shared deck
  const sharedDeck = getDeckByShareToken(shareToken);

  if (!sharedDeck) {
    throw new Error('Shared deck not found or no longer available');
  }

  // Create new deck for the user
  // A teammate deck belongs to the original owner, so it doesn't carry over
  // (nor does matching exact versions, which is about the owner's collection)
  const { teammateDeckId, exactPrintings, ...settings } = sharedDeck.settings || {};
  const newDeck = createDeck(
    userId,
    `${sharedDeck.name} (imported)`,
    sharedDeck.format,
    sharedDeck.description,
    Object.keys(settings).length ? settings : undefined
  );

  // Copy all cards to the new deck
  for (const card of sharedDeck.cards) {
    db.run(
      `INSERT INTO deck_cards (deck_id, printing_id, quantity, is_sideboard, is_commander, board_type, tags, color_category, foil_quantity)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [newDeck.id, card.printing_id, card.quantity, card.is_sideboard, card.is_commander, card.board_type, card.tags, card.color_category, card.foil_quantity]
    );
  }
  claimFreeCopiesForDeck(userId, newDeck.id);

  return getDeckById(newDeck.id, userId);
}

/**
 * Cards with what the format rules need: legalities, leadership skills and the lowest rarity the
 * card was ever printed at (for pauper-style cube pools).
 */
function cardsForValidation(deckId) {
  return db.all(
    `SELECT
      dc.quantity,
      dc.is_commander,
      COALESCE(dc.board_type, CASE WHEN dc.is_sideboard = 1 THEN 'sideboard' ELSE 'mainboard' END) as board_type,
      c.id as card_id,
      c.name,
      c.type_line,
      c.oracle_text,
      c.color_identity,
      c.legalities,
      c.leadership_skills,
      p.rarity,
      p.image_url,
      (SELECT CASE MIN(${RARITY_RANK_SQL}) WHEN 0 THEN 'common' WHEN 1 THEN 'uncommon' WHEN 2 THEN 'rare' WHEN 3 THEN 'mythic' ELSE NULL END
         FROM printings lp WHERE lp.card_id = c.id) as lowest_rarity
     FROM deck_cards dc
     JOIN printings p ON dc.printing_id = p.id
     JOIN cards c ON p.card_id = c.id
     WHERE dc.deck_id = ?`,
    [deckId]
  );
}

/** The admin-maintained Canadian Highlander points list. */
export function getPointsList() {
  return parsePointsList(getSettings().canlanderPoints || '');
}

function validationOptions(deck, userId, formatId) {
  const settings = parseSettings(deck.settings);
  const options = { ...settings, pointsList: getPointsList() };
  if (formatId === 'twoheadedgiant' && settings.teammateDeckId && Number(settings.teammateDeckId) !== Number(deck.id)) {
    const teammate = db.get(`SELECT id FROM decks WHERE id = ? AND user_id = ?`, [settings.teammateDeckId, userId]);
    if (teammate) options.teammateCards = cardsForValidation(teammate.id);
  }
  return options;
}

/**
 * Check a deck against a format: card legality, deck size, copy limits, commanders, color
 * identity, points and so on (see shared/formats.js). The format defaults to the deck's own.
 */
export function checkDeckLegality(deckId, userId, format) {
  const deck = db.get(`SELECT id, format, settings FROM decks WHERE id = ? AND user_id = ?`, [deckId, userId]);
  if (!deck) {
    throw new Error('Deck not found or access denied');
  }
  const formatId = format || deck.format;
  // Only the deck's own format uses its saved options (2HG card pool, cube settings)
  const options = formatId === deck.format ? validationOptions(deck, userId, formatId) : { pointsList: getPointsList() };
  return validateDeck(cardsForValidation(deckId), formatId, options);
}

/**
 * Which formats is this deck legal in? Checks every constructed, commander and highlander format.
 */
export function checkAllFormats(deckId, userId) {
  const deck = db.get(`SELECT id, format, settings FROM decks WHERE id = ? AND user_id = ?`, [deckId, userId]);
  if (!deck) {
    throw new Error('Deck not found or access denied');
  }
  const cards = cardsForValidation(deckId);
  const pointsList = getPointsList();
  return FORMATS
    .filter((f) => !f.isCube && f.id !== 'limited' && !f.baseFormat)
    .map((f) => {
      const result = validateDeck(cards, f.id, { pointsList });
      return {
        format: f.id,
        label: f.label,
        group: f.group,
        isLegal: result.isLegal,
        errors: result.issues.filter((i) => i.severity === 'error').map((i) => i.message),
      };
    });
}

/**
 * The tokens a deck's cards make (MTGJSON related cards), maybeboard left out:
 * [{ name, makers: [card names] }]. Null when the deck isn't this user's.
 */
export function getDeckTokens(deckId, userId) {
  if (!db.get(`SELECT 1 FROM decks WHERE id = ? AND user_id = ?`, [deckId, userId])) return null;
  const rows = db.all(
    `SELECT DISTINCT rc.related_name AS token, c.name AS maker
     FROM deck_cards dc
     JOIN printings p ON p.id = dc.printing_id
     JOIN cards c ON c.id = p.card_id
     JOIN related_cards rc ON rc.card_name = c.name AND rc.relation_type = 'tokens'
     WHERE dc.deck_id = ?
       AND COALESCE(dc.board_type, CASE WHEN dc.is_sideboard = 1 THEN 'sideboard' ELSE 'mainboard' END) != 'maybeboard'`,
    [deckId]
  );
  return groupDeckTokens(rows);
}
