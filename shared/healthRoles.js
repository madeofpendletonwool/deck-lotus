/**
 * The jobs a card does for deck health checks. Mostly shared/cardRoles.js (removal, sweepers,
 * ramp, draw, tutors, counters, recursion, graveyard hate), plus the few the health checks need
 * that the cube tools don't: protection, win conditions, cantrips (for Karsten's land formula)
 * and lands that enter tapped.
 *
 * Read from rules text, so approximate: the checks list the cards they counted, so a miscount is
 * visible rather than hidden in a number. Pure, no DOM.
 */
import { detectRoles, rulesText, frontType, isLand } from './cardRoles.js';
import { parseManaCost, landFace } from './manaMath.js';

/** Roles the health checks count, in display order. */
export const HEALTH_ROLES = [
  { id: 'ramp', label: 'Ramp', note: 'Makes mana or puts extra lands onto the battlefield' },
  { id: 'draw', label: 'Card draw', note: 'Draws two or more, draws repeatedly, or impulse-draws' },
  { id: 'removal', label: 'Targeted removal', note: 'Destroys, exiles, bounces, fights or shrinks one permanent' },
  { id: 'sweeper', label: 'Board wipes', note: 'Hits every creature, or every permanent of a kind' },
  { id: 'tutor', label: 'Tutors', note: 'Searches the library for a nonland card' },
  { id: 'counter', label: 'Counterspells', note: 'Counters a spell or ability' },
  { id: 'protection', label: 'Protection', note: 'Gives your permanents hexproof, indestructible, shroud or protection, or phases them out' },
  { id: 'recursion', label: 'Recursion', note: 'Brings cards back from your graveyard, or casts them from it' },
  { id: 'graveyard-hate', label: 'Graveyard hate', note: 'Exiles an opponent\'s graveyard or cards in it' },
  { id: 'finisher', label: 'Win conditions', note: 'Wins outright, pumps the team, drains every opponent, or is a big evasive threat' },
  { id: 'discard', label: 'Discard', note: 'Takes cards from an opponent\'s hand' },
  { id: 'threat', label: 'Threats', note: 'Creatures, planeswalkers, vehicles and creature lands' },
];
export const HEALTH_ROLE_LABELS = Object.fromEntries(HEALTH_ROLES.map((r) => [r.id, r.label]));

const clauses = (text) => text.split(/\n|(?<=[.;])\s+|•/).map((s) => s.trim()).filter(Boolean);

/** Gives your own permanents hexproof, indestructible, shroud or protection, or phases them out. */
export function isProtection(card) {
  const text = rulesText(card);
  if (!text) return false;
  for (const c of clauses(text)) {
    const grants = /\b(?:gains?|gets?|have|has)\b[^.]*\b(?:hexproof|indestructible|shroud|protection from)\b/.test(c);
    if (grants && /\b(?:you control|equipped creature|enchanted creature|enchanted permanent|your commander|target creature you control|target permanent you control)\b/.test(c)) return true;
    if (/\byou gain protection from\b|\byou have hexproof\b/.test(c)) return true;
    if (/\bphases? out\b/.test(c) && /\byou control\b/.test(c)) return true;
    if (/\bcounter target spell that targets\b|\bcounter target [^.]*ability that targets\b/.test(c)) return true;
  }
  return false;
}

/** Wins the game, pumps the whole team, takes extra combats, drains every opponent, or is a big evasive threat. */
export function isFinisher(card) {
  const text = rulesText(card);
  const type = frontType(card);
  if (/\byou win the game\b|\b(?:each opponent|target player|that player) loses the game\b/.test(text)) return true;
  if (/\bcreatures you control get \+(?:x|[2-9]\d*)\/\+/.test(text) || /\bcreatures you control gain double strike\b/.test(text)) return true;
  if (/\badditional combat phase\b|\bextra combat\b/.test(text)) return true;
  if (/\beach opponent loses (?:x|\d+|half their) life\b/.test(text) && /\bwhenever\b|\bat the beginning\b/.test(text)) return true;
  if (/\bdeals? (?:x|damage equal to [^.]*) damage to each opponent\b/.test(text)) return true;
  if (/\bCreature\b/.test(type)) {
    const power = Number.parseInt(card.power, 10);
    const keywords = String(card.keywords || '').toLowerCase() + ' ' + text;
    if (power >= 7) return true;
    if (power >= 5 && /\b(?:flying|trample|double strike|infect|can't be blocked|shadow|annihilator)\b/.test(keywords)) return true;
  }
  return false;
}

/** A cheap spell that draws a card: Karsten counts these with cheap ramp in his land formula. */
export function isCantrip(card) {
  if (isLand(card)) return false;
  return parseManaCost(card.mana_cost).mv <= 2 && /\bdraws? (?:a|an additional|one) card\b/.test(rulesText(card));
}

/**
 * A land that always enters tapped. Lands that only sometimes do (shocks, checklands, fast lands,
 * "unless you control...") don't count.
 */
export function entersTapped(card) {
  const face = landFace(card);
  if (!face) return false;
  const text = rulesText({ ...card, oracle_text: face.text });
  // Only the sentence that says so can make it conditional: "This land enters tapped. When it
  // enters, sacrifice it unless you pay {1}" always enters tapped
  const sentences = text.split(/\n|(?<=\.)\s+/).filter((c) => /\benters(?: the battlefield)? tapped\b/.test(c));
  if (!sentences.length) return false;
  return sentences.every((c) => !/\bunless\b|\bif you don't\b|\byou may pay\b|\bif you control\b|\bif it's not\b|\bmay reveal\b|\bif you cast it\b|\bif an opponent\b|\bif you have\b/.test(c));
}

/**
 * Health roles for one card: a Set of HEALTH_ROLES ids. Lands are left out of every role but
 * 'finisher'/'threat' for creature lands; their mana is the mana base's business.
 */
export function healthRoles(card) {
  // The same card objects are scored many times when land packages are compared; remember them
  // (keyed on the object, checked against its text so an edited object is read again)
  const hit = card && typeof card === 'object' ? ROLE_MEMO.get(card) : null;
  if (hit && hit.text === card.oracle_text && hit.type === card.type_line && hit.name === card.name && hit.power === card.power && hit.keywords === card.keywords) return new Set(hit.roles);
  const roles = readHealthRoles(card);
  if (card && typeof card === 'object') ROLE_MEMO.set(card, { text: card.oracle_text, type: card.type_line, name: card.name, power: card.power, keywords: card.keywords, roles });
  return new Set(roles);
}

const ROLE_MEMO = new WeakMap();

function readHealthRoles(card) {
  const out = new Set();
  const base = detectRoles(card);
  const land = isLand(card);
  for (const r of ['ramp', 'draw', 'removal', 'sweeper', 'tutor', 'counter', 'recursion', 'graveyard-hate', 'discard', 'threat']) {
    if (base.has(r) && !(land && r !== 'threat')) out.add(r);
  }
  if (!land && isProtection(card)) out.add('protection');
  if (!land && isFinisher(card)) out.add('finisher');
  if (!land && !out.has('draw') && isCardAdvantage(card)) out.add('draw');
  return out;
}

/**
 * Card advantage the cube detector leaves out but deck templates count: "draw a card for each",
 * a draw on a repeating trigger written as its own sentence or mode (Black Market Connections),
 * and permanents that draw when they enter (a two-for-one). Looting and symmetrical draw don't count.
 */
export function isCardAdvantage(card) {
  const text = rulesText(card);
  if (!text) return false;
  if (/\bdraws? (?:a|one) card for each\b|\bdraws? cards equal to\b/.test(text)) return true;
  const own = (c) => /\bdraws? (?:a|an additional|one|two|three) cards?\b/.test(c)
    && !/\b(?:each player|each opponent|target opponent|target player|that player|its controller|any number of target opponents)\b[^.]*\bdraws?\b/.test(c)
    && !/\bthen discard\b/.test(c);
  const lines = text.split('\n');
  if (/\b(?:whenever|at the beginning of your)\b/.test(text) && lines.some((l) => !/^cycling\b|\bcycling \{/.test(l) && own(l))) {
    // The trigger and the draw belong together when they're on one line, or the card is modal
    if (lines.some((l) => /\b(?:whenever|at the beginning of your)\b/.test(l) && own(l)) || /•/.test(text)) return true;
  }
  const permanent = !/\b(?:Instant|Sorcery)\b/.test(frontType(card));
  return permanent && /\bwhen [^.]*\benters\b[^.]*\bdraws? (?:a|one|two|three) cards?\b/.test(text) && !/\bthen discard\b/.test(text)
    && !/\b(?:each player|each opponent|target opponent)\b[^.]*\bdraws?\b/.test(text);
}

/** Cards in a list by role: Map role → [{ card, quantity }], and role → copies. */
export function countRoles(cards) {
  const byRole = new Map(HEALTH_ROLES.map((r) => [r.id, []]));
  const counts = Object.fromEntries(HEALTH_ROLES.map((r) => [r.id, 0]));
  const rolesOf = new Map();
  for (const card of cards) {
    const qty = Math.max(0, Number(card.quantity ?? 1) || 0);
    if (!qty) continue;
    const roles = healthRoles(card);
    rolesOf.set(card, roles);
    for (const r of roles) {
      byRole.get(r).push(card);
      counts[r] += qty;
    }
  }
  return { byRole, counts, rolesOf };
}
