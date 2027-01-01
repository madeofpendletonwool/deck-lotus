/** Restoring a version whose card has since moved to the maybeboard, which can't hold the same printing as the mainboard. */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'deck-lotus-restore-'));
process.env.DATABASE_PATH = join(dir, 'test.db');
process.env.DATA_PATH = dir;
process.env.JWT_SECRET = 'test-secret-test-secret-test-secret-1234';
const log = console.log;
console.log = () => {};
const { runMigrations, getDb, closeDb } = await import('../db/index.js');
await runMigrations();
console.log = log;
const { registerUser } = await import('./authService.js');
const decks = await import('./deckService.js');
const { restoreDeckVersion } = await import('./deckHistoryService.js');
after(() => { closeDb(); rmSync(dir, { recursive: true, force: true }); });

const insert = (text, ...args) => Number(getDb().prepare(text).run(...args).lastInsertRowid);
const { user } = await registerUser('annie', 'annie@example.com', 'password-one-1');

/** A card with this many printings; returns the printings' ids. */
const card = (name, printings) => {
  const id = insert(`INSERT INTO cards (name, type_line) VALUES (?, 'Artifact')`, name);
  return Array.from({ length: printings }, (_, i) => insert(`INSERT INTO printings (card_id, uuid, set_code, collector_number) VALUES (?, ?, ?, '1')`, id, `${name}-${i}`, `S${i}`));
};
const rowsOf = (deckId) => decks.getDeckById(deckId, user.id).cards
  .map((c) => ({ board: c.board_type, printing: c.printing_id, quantity: c.quantity, owned: c.owned_quantity }))
  .sort((a, b) => a.board.localeCompare(b.board));

/** A deck with one card, saved as a version, then moved to the maybeboard. */
const movedAway = (printing, quantity = 1) => {
  const deck = decks.createDeck(user.id, 'Deck', 'modern', '');
  decks.addCardToDeck(deck.id, user.id, printing, quantity);
  const version = decks.createDeckVersion(deck.id, user.id, 'Before');
  const [row] = decks.getDeckById(deck.id, user.id).cards;
  decks.updateDeckCard(deck.id, user.id, row.deck_card_id, { boardType: 'maybeboard' });
  return { deckId: deck.id, versionId: version.id };
};

test('the mainboard gets its printing back and the maybeboard keeps the card in another one', () => {
  const [first, second] = card('Two Printings', 2);
  const { deckId, versionId } = movedAway(first, 2);
  const result = restoreDeckVersion(deckId, user.id, versionId);
  assert.deepEqual(result.missing, []);
  assert.deepEqual(rowsOf(deckId), [
    { board: 'mainboard', printing: first, quantity: 2, owned: 0 },
    { board: 'maybeboard', printing: second, quantity: 2, owned: 0 },
  ]);
});

test('a card with one printing moves back up, and the history says so', () => {
  const [only] = card('One Printing', 1);
  const { deckId, versionId } = movedAway(only);
  const result = restoreDeckVersion(deckId, user.id, versionId);
  assert.deepEqual(result.missing, []);
  assert.deepEqual(rowsOf(deckId), [{ board: 'mainboard', printing: only, quantity: 1, owned: 0 }]);
  assert.ok(decks.getDeckHistory(deckId, user.id).some((h) => h.action === 'remove' && h.board_type === 'maybeboard' && h.card_name === 'One Printing'));
});

test('the mainboard needs every printing: the maybeboard row gives way each time', () => {
  const [a, b] = card('Both Needed', 2);
  const deck = decks.createDeck(user.id, 'Deck', 'modern', '');
  decks.addCardToDeck(deck.id, user.id, a, 1);
  decks.addCardToDeck(deck.id, user.id, b, 1);
  const version = decks.createDeckVersion(deck.id, user.id, 'Before');
  const rows = decks.getDeckById(deck.id, user.id).cards;
  decks.updateDeckCard(deck.id, user.id, rows.find((r) => r.printing_id === a).deck_card_id, { boardType: 'maybeboard' });
  decks.removeCardFromDeck(deck.id, user.id, rows.find((r) => r.printing_id === b).deck_card_id);
  restoreDeckVersion(deck.id, user.id, version.id);
  assert.deepEqual(rowsOf(deck.id).map((r) => [r.board, r.printing]).sort(), [['mainboard', a], ['mainboard', b]].sort());
});

test('owned copies go back to the mainboard', () => {
  const [first] = card('Owned Card', 2);
  insert(`INSERT INTO owned_printings (user_id, printing_id, quantity) VALUES (?, ?, 1)`, user.id, first);
  const { deckId, versionId } = movedAway(first);
  restoreDeckVersion(deckId, user.id, versionId);
  assert.equal(rowsOf(deckId).find((r) => r.board === 'mainboard').owned, 1);
  assert.equal(rowsOf(deckId).find((r) => r.board === 'maybeboard').owned, 0);
});
