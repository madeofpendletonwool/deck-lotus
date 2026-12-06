/**
 * Reading what a card does from its rules text: the roles it can play (removal, ramp, card
 * advantage...) and what it answers. Approximate on purpose: a starting point that cube owners
 * correct with tags, not a rules engine.
 *
 * Shared by the client (cube insights, deck tokens, mana math) and the server (the new-card
 * watch scores new cards against your decks). Pure, no DOM.
 */

export function frontType(card) {
  return (card.type_line || '').split(' // ')[0];
}

export function isLand(card) {
  return /\bLand\b/.test(frontType(card));
}

/** Front and back of a card. Multi-face text is stored as "front\n\n// Back Name\nback". */
export function cardFaces(card) {
  // Read for every card each time a deck is scored, and decks are scored many times when land
  // packages are compared: remember the split per card object (frozen, so nobody edits the copy)
  const hit = card && typeof card === 'object' ? FACE_MEMO.get(card) : null;
  if (hit && hit.oracle === card.oracle_text && hit.type === card.type_line) return hit.faces;
  const faces = splitFaces(card);
  if (card && typeof card === 'object') FACE_MEMO.set(card, { oracle: card.oracle_text, type: card.type_line, faces });
  return faces;
}

const FACE_MEMO = new WeakMap();

function splitFaces(card) {
  const types = String(card.type_line || '').split(' // ');
  const [frontText, ...rest] = String(card.oracle_text || '').split(/\n+\/\/ /);
  const backText = rest.length ? rest.join('\n').split('\n').slice(1).join('\n') : '';
  return Object.freeze({
    front: Object.freeze({ type: types[0] || '', text: frontText || '' }),
    back: rest.length || types.length > 1 ? Object.freeze({ type: types[1] || '', text: backText }) : null,
  });
}

/** "create a 1/1 white Spirit creature token with flying" → "1/1 white Spirit creature with flying" */
export function tokensMade(card) {
  const text = (card.oracle_text || '').replace(/\([^)]*\)/g, '');
  const found = new Set();
  const add = (desc) => {
    const clean = desc.replace(/\s+/g, ' ').trim();
    // "create one or more tokens" talks about tokens in general, not a kind to bring
    if (!clean || /^(or more|or|and|of|tokens?)\b/i.test(clean)) return;
    found.add(clean.charAt(0).toUpperCase() + clean.slice(1));
  };
  // Longer counts first, so "a number of" isn't read as "a" + "number of"
  const count = '(?:a number of|that many|twice that many|one or more|that number of|x|an?|one|two|three|four|five|six|seven|eight|nine|ten|\\d+)';
  const re = new RegExp(`create[sd]?\\s+${count}\\s+(?:tapped\\s+)?(?:and attacking\\s+)?(.+?)\\s+tokens?\\b(?:\\s+(with [^.,;]+?|named [^.,;]+?))?(?=[.,;]|\\s+(?:and|or|that|for|at|in|where|under|equal|attached|instead|until)\\b|$)`, 'gi');
  for (const m of text.matchAll(re)) {
    let desc = m[1];
    if (/^(copy|copies)\b|^(that|those|the|it)\b/i.test(desc) || desc.length > 70) desc = 'Copy of a permanent';
    add(m[2] ? `${desc} ${m[2]}` : desc);
  }
  // "create a Food token or a Treasure token": pick up the second kind too
  for (const m of text.matchAll(/tokens?\s+or\s+an?\s+([A-Z][\w-]*(?: [A-Z][\w-]*)?)\s+tokens?/g)) add(m[1]);
  if (/you get an emblem/i.test(text)) add(`Emblem (${card.name})`);
  return [...found];
}

// ---- Reading rules text ----------------------------------------------------------------------

/** Rules text in lower case, both faces, reminder text gone and the card's own name as "~". */
export function rulesText(card) {
  let text = String(card.oracle_text || '').replace(/\([^)]*\)/g, '');
  const names = String(card.name || '').split(' // ').filter(Boolean);
  for (const name of names) {
    text = text.split(name).join('~');
    // "Tarmogoyf" and legendary short names ("Jace" for "Jace, the Mind Sculptor")
    const short = name.split(',')[0];
    if (short.length > 3 && short !== name) text = text.split(short).join('~');
  }
  return text.toLowerCase();
}

/** Sentences and ability lines, so one clause isn't read as part of another. */
function clauses(text) {
  return text.split(/\n|(?<=[.;])\s+|•/).map((s) => s.trim()).filter(Boolean);
}

/** What the card answers. */
export const ANSWER_TARGETS = [
  { id: 'creature', label: 'Creatures' },
  { id: 'artifact', label: 'Artifacts' },
  { id: 'enchantment', label: 'Enchantments' },
  { id: 'planeswalker', label: 'Planeswalkers' },
  { id: 'land', label: 'Lands' },
  { id: 'stack', label: 'Spells' },
  { id: 'hand', label: 'Hand' },
  { id: 'graveyard', label: 'Graveyards' },
];

const PERMANENT_KINDS = ['creature', 'artifact', 'enchantment', 'planeswalker', 'land'];

/**
 * The permanents an object phrase like "target artifact or enchantment" or "each nonland
 * permanent you don't control" covers. Null when it's about your own things or about cards.
 */
function classifyObject(phrase) {
  const p = ` ${phrase} `;
  if (/\byou control\b/.test(p) && !/\byou don't control\b|\bopponents? controls?\b/.test(p)) return null;
  if (/\bcards?\b/.test(p)) return null;
  const found = new Set();
  if (/\bnonland permanents?\b/.test(p)) ['creature', 'artifact', 'enchantment', 'planeswalker'].forEach((k) => found.add(k));
  else if (/\bpermanents?\b/.test(p)) PERMANENT_KINDS.forEach((k) => found.add(k));
  for (const kind of PERMANENT_KINDS) {
    if (new RegExp(`(?<!non)\\b${kind}s?\\b`).test(p)) found.add(kind);
  }
  if (/\btokens?\b/.test(p) && !found.size) found.add('creature');
  // "noncreature permanent", "nonartifact creature"
  for (const kind of PERMANENT_KINDS) {
    if (new RegExp(`\\bnon-?${kind}\\b`).test(p) && /\bpermanents?\b/.test(p)) found.delete(kind);
  }
  return found.size ? [...found] : null;
}

const COUNT = '(?:an?|one|two|three|four|five|x|any number of|up to (?:one|two|three|four|x)|another|\\d+)';

/**
 * Everything the card can answer: [{ target, kind, sweep, instant }].
 * kind is destroy, exile, damage, shrink, edict, bounce, tuck, fight, counter, discard or graveyard.
 */
export function answersOf(card) {
  const text = rulesText(card);
  if (!text) return [];
  const type = String(card.type_line || '');
  const instantCard = /\bInstant\b/.test(type) || /(^|\n)flash\b/.test(text);
  const out = [];
  const seen = new Set();
  const add = (targets, kind, sweep, line) => {
    const activated = /^[^"]*?:/.test(line) && /\{|sacrifice|discard|pay|exile|tap/.test(line.split(':')[0]) && !/activate only as a sorcery/.test(line);
    const instant = instantCard || activated;
    for (const target of targets) {
      const key = `${target}|${kind}|${sweep}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ target, kind, sweep, instant });
    }
  };

  for (const line of text.split('\n')) {
    for (const clause of clauses(line)) {
      let m;
      // Graveyard hate first, since "exile target card from a graveyard" is about cards
      if (/\bexile\b/.test(clause) && /(from (?:a|an opponent's|target player's|that player's|each opponent's|all|their) graveyards?|(?:target player's|each opponent's|an opponent's|all) graveyards?)/.test(clause)
        && !/from your graveyard/.test(clause)) {
        add(['graveyard'], 'graveyard', /\ball\b|\beach\b/.test(clause), line);
        continue;
      }
      // Destroy / exile
      if ((m = clause.match(new RegExp(`\\b(destroy|exile)s?\\s+(${COUNT}\\s+target|target|each|all)\\s+([^.;:]*?)(?=[.;:]|,? (?:and|then|unless|if|it|its|that|their|with|where|until)\\b|$)`)))) {
        const targets = classifyObject(m[3]);
        if (targets) add(targets, m[1], /each|all/.test(m[2]), line);
      }
      // Damage to creatures, planeswalkers or any target
      if ((m = clause.match(/deals? (?:\d+|x|that much|damage equal to [^.]*?|twice [^.]*?)\s*(?:damage )?(?:divided as you choose among [^.]*?|to)\s*(any target|any number of targets|one, two, or three targets|each creature[^.]*|each other creature[^.]*|each (?:non\w+ )?creature[^.]*|target (?:attacking |blocking |tapped |flying )*(?:creature or planeswalker|creature or player|creature|planeswalker)|up to (?:one|two|three) target[^.]*|another target creature)/))) {
        const what = m[1];
        const targets = /any target|targets/.test(what) ? ['creature', 'planeswalker'] : what.includes('planeswalker') && what.includes('creature') ? ['creature', 'planeswalker'] : what.includes('planeswalker') ? ['planeswalker'] : ['creature'];
        add(targets, 'damage', /\beach\b/.test(what), line);
      }
      // -X/-X
      if ((m = clause.match(/(target|each|all|up to one target)\s+([^.]*?)\s+gets?\s+-(?:\d+|x)\/-(?:\d+|x)/))) {
        if (/creature/.test(m[2]) && !/you control/.test(m[2]) || /each opponent|you don't control/.test(m[2])) add(['creature'], 'shrink', /each|all/.test(m[1]), line);
      }
      // Edicts
      if ((m = clause.match(/(?:target (?:player|opponent)|each (?:player|opponent)|each other player|that player|defending player)\s+sacrifices?\s+(?:an?|one|two|that many|x)?\s*([^.;]*?)(?=[.;]|\s+of their choice|,|$)/))) {
        const targets = classifyObject(m[1]);
        if (targets) add(targets, 'edict', /each/.test(clause.slice(0, m.index + 12)), line);
      }
      // Bounce and tuck
      if ((m = clause.match(new RegExp(`return\\s+(${COUNT}\\s+target|target|each|all)\\s+([^.;]*?)\\s+to\\s+(?:its|their)\\s+owners?'?\\s*(?:'s\\s+)?hands?`)))) {
        const targets = classifyObject(m[2]);
        if (targets) add(targets, 'bounce', /each|all/.test(m[1]), line);
      }
      if ((m = clause.match(/put\s+(target|each|all)\s+([^.;]*?)\s+on (?:the )?(?:top or )?(?:bottom|top) of (?:its|their) owners?'?\s*(?:'s\s+)?librar/))) {
        const targets = classifyObject(m[2]);
        if (targets) add(targets, 'tuck', /each|all/.test(m[1]), line);
      }
      if ((m = clause.match(/shuffles? (?:it|target [^.]*?) into (?:its|their) owners?'?\s*(?:'s\s+)?library/)) && /target/.test(clause)) {
        const obj = clause.match(/target ([^.,;]*?)(?=[.,;]|$)/);
        const targets = obj && classifyObject(obj[1]);
        if (targets) add(targets, 'tuck', false, line);
      }
      // Fight and "deals damage equal to its power to target creature" (bite)
      if (/\bfights?\s+(?:another |up to one )?target\b[^.]*creature|\bfights?\s+target\b/.test(clause) || /deals damage equal to its power to (?:target|another target|up to one target)[^.]*creature/.test(clause)) {
        add(['creature'], 'fight', false, line);
      }
      // Counterspells
      if (/\bcounter (?:target|up to one target|that|it|all)\b[^.]*?\b(spell|ability)\b/.test(clause) && !/counter on|counters on/.test(clause.match(/counter (?:target|up to one target|that|it|all)[^.]*/)[0])) {
        add(['stack'], 'counter', false, line);
      }
      // Discard and hand attack
      if (/\b(?:target (?:player|opponent)|each opponent|each player|that player)\s+(?:reveals[^.]*?hand[^.]*?|)discards?\b/.test(clause)
        || /look at target (?:player|opponent)'s hand[^.]*?(?:discard|exile)/.test(clause)
        || /target (?:player|opponent) reveals (?:their|his or her) hand\. you choose/.test(text)) {
        add(['hand'], 'discard', /each/.test(clause), line);
      }
    }
  }
  return out;
}

/** Roles a card can play. Detected from rules text, then corrected by tags. */
export const ROLES = [
  { id: 'removal', label: 'Removal', note: 'Kills, exiles, bounces or shrinks a permanent' },
  { id: 'sweeper', label: 'Sweeper', note: 'Hits every creature or permanent of a kind' },
  { id: 'counter', label: 'Counterspell', note: 'Counters a spell or ability' },
  { id: 'discard', label: 'Discard', note: 'Takes cards from an opponent\'s hand' },
  { id: 'graveyard-hate', label: 'Graveyard hate', note: 'Exiles an opponent\'s graveyard' },
  { id: 'draw', label: 'Card advantage', note: 'Draws two or more, draws repeatedly, or impulse-draws' },
  { id: 'ramp', label: 'Ramp', note: 'Makes mana or puts extra lands onto the battlefield (lands themselves left out)' },
  { id: 'tutor', label: 'Tutor', note: 'Searches the library for a nonland card' },
  { id: 'tokens', label: 'Token maker', note: 'Creates tokens' },
  { id: 'recursion', label: 'Recursion', note: 'Brings other cards back from the graveyard, or lets you cast them from it' },
  { id: 'sac-outlet', label: 'Sacrifice outlet', note: 'Lets you sacrifice permanents as a cost' },
  { id: 'reach', label: 'Reach', note: 'Damages a player directly' },
  { id: 'threat', label: 'Threat', note: 'Creatures, planeswalkers, vehicles, creature lands and win-the-game cards' },
];
const ROLE_BY_KEY = new Map(ROLES.flatMap((r) => [[r.id, r.id], [r.label.toLowerCase(), r.id]]));

/** The role id a tag names ("removal", "Card advantage"), or null. */
export function roleForTag(tag) {
  return ROLE_BY_KEY.get(String(tag).trim().toLowerCase()) || null;
}

export function detectRoles(card) {
  const roles = new Set();
  const text = rulesText(card);
  const type = frontType(card);
  const land = isLand(card);
  const answers = answersOf(card);

  for (const a of answers) {
    if (PERMANENT_KINDS.includes(a.target)) roles.add(a.sweep ? 'sweeper' : 'removal');
    if (a.target === 'stack') roles.add('counter');
    if (a.target === 'hand') roles.add('discard');
    if (a.target === 'graveyard') roles.add('graveyard-hate');
  }

  // Drawing again and again, not a one-shot like a land that sacrifices itself to draw
  const repeatable = (clause) => /whenever|at the beginning of (?:your|each)/.test(clause) || (/^[^:]*:/.test(clause) && !/sacrifice (?:~|this)/.test(clause.split(':')[0]));
  // Mana from a land face (the back of Shatterskull Smashing) isn't ramp
  const { front, back } = cardFaces(card);
  // A modal double-faced card's back type isn't always stored; a mana ability gives the land away
  const isLandFace = (f) => /\bLand\b/.test(f.type) || (f === back && !f.type && /\{t\}[^.]*: add |this land/i.test(f.text));
  const spellText = [front, back].filter((f) => f && !isLandFace(f)).map((f) => rulesText({ ...card, oracle_text: f.text })).join('\n');
  for (const clause of clauses(spellText)) {
    if (/\badd (?:\{|one mana|two mana|three mana|x mana|mana|an amount)/.test(clause) || /put (?:a|up to \w+) land cards? [^.]*onto the battlefield/.test(clause) || /play (?:an|two) additional lands?/.test(clause)
      || (/search your library for [^.]*\b(?:land|forest|plains|island|swamp|mountain)\b[^.]*cards?/.test(clause) && /onto the battlefield/.test(clause))) roles.add('ramp');
  }
  for (const clause of clauses(text)) {
    if (/\b(?:its controller|that player|each opponent|target opponent|target player|each player) (?:may )?draws?\b/.test(clause)) continue;
    if (/draws? (?:two|three|four|five|seven|x|that many|\d+) cards/.test(clause) || (/draws? (?:a|an additional) card/.test(clause) && repeatable(clause) && !/each player/.test(clause))) roles.add('draw');
    if (/exile the top (?:\w+ )?cards? of your library[^.]*\.?\s*(?:until|you may (?:play|cast))/.test(clause) || /exile the top [^.]*cards? of your library\. (?:until|you may play|you may cast)/.test(text)) roles.add('draw');
    if (/search your library for (?:an?|up to \w+|any number of) ([^.]*?)cards?/.test(clause)) {
      const what = clause.match(/search your library for (?:an?|up to \w+|any number of) ([^.]*?)cards?/)[1];
      if (!/\bland\b|\bforest\b|\bplains\b|\bisland\b|\bswamp\b|\bmountain\b/.test(what)) roles.add('tutor');
    }
    if ((/return [^.]*?cards? [^.]*?from (?:your|a|any|target player's) graveyards? (?:to|onto) (?:your hand|the battlefield|its owner's hand)/.test(clause) && !/return (?:this card|~) from/.test(clause))
      || /(?:cast|play) [^.]*from your graveyard/.test(clause)) roles.add('recursion');
    if (/(?:^|,\s*)sacrifice (?:an?(?:nother)?|one|two|x|any number of) (?:[^:.]*?)(?:creature|artifact|permanent|land|enchantment|token|food|clue|treasure)s?[^:.]*?:/.test(clause)) roles.add('sac-outlet');
    if (/deals? [^.]*?damage to (?:any target|each opponent|target player|target opponent|each player|that player|any number of targets|target player or planeswalker|defending player)/.test(clause) || /each opponent loses (?:\d+|x|that much) life/.test(clause)) roles.add('reach');
    if (/you win the game|loses the game/.test(clause)) roles.add('threat');
  }
  if (tokensMade(card).length) roles.add('tokens');
  if (/\b(Creature|Planeswalker|Battle)\b/.test(type) || /\bVehicle\b/.test(type) || (land && /becomes? an? [^.]*creature/.test(text))) roles.add('threat');
  return roles;
}

