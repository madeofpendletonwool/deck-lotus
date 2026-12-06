import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyLand, isFixingText, allocateBasics, tierLimits, prepareLandPool, splitDeckLands, buildManaPackages, deckColors, PACKAGE_TIERS,
} from './manaPackages.js';

const L = (name, text, type = 'Land', extra = {}) => ({ name, type_line: type, oracle_text: text, mana_cost: '', cmc: 0, layout: 'normal', color_identity: '', quantity: 1, board_type: 'mainboard', ...extra });

const LANDS = {
  underground: L('Underground Sea', '({T}: Add {U} or {B}.)', 'Land — Island Swamp', { color_identity: 'B, U' }),
  watery: L('Watery Grave', '({T}: Add {U} or {B}.)\nAs Watery Grave enters, you may pay 2 life. If you don\'t, it enters tapped.', 'Land — Island Swamp', { color_identity: 'B, U' }),
  delta: L('Polluted Delta', '{T}, Pay 1 life, Sacrifice Polluted Delta: Search your library for an Island or Swamp card, put it onto the battlefield, then shuffle.'),
  catacomb: L('Drowned Catacomb', 'Drowned Catacomb enters tapped unless you control an Island or a Swamp.\n{T}: Add {U} or {B}.', 'Land', { color_identity: 'B, U' }),
  darkslick: L('Darkslick Shores', 'Darkslick Shores enters tapped unless you control two or fewer other lands.\n{T}: Add {U} or {B}.', 'Land', { color_identity: 'B, U' }),
  marsh: L('Shipwreck Marsh', 'Shipwreck Marsh enters tapped unless you control two or more other lands.\n{T}: Add {U} or {B}.', 'Land', { color_identity: 'B, U' }),
  river: L('Underground River', '{T}: Add {C}.\n{T}: Add {U} or {B}. Underground River deals 1 damage to you.', 'Land', { color_identity: 'B, U' }),
  clearing: L('Darkwater Catacombs', '{T}, Pay 1 life: Add {U} or {B}.\n{1}, {T}, Sacrifice Darkwater Catacombs: Draw a card.', 'Land', { color_identity: 'B, U' }),
  hollow: L('Sunken Hollow', '({T}: Add {U} or {B}.)\nSunken Hollow enters tapped unless you control two or more basic lands.', 'Land — Island Swamp', { color_identity: 'B, U' }),
  sewers: L('Undercity Sewers', '({T}: Add {U} or {B}.)\nUndercity Sewers enters tapped.\nWhen Undercity Sewers enters, surveil 1.', 'Land — Island Swamp', { color_identity: 'B, U' }),
  triome: L('Xander\'s Lounge', '({T}: Add {U}, {B}, or {R}.)\nXander\'s Lounge enters tapped.\nCycling {3}', 'Land — Island Swamp Mountain', { color_identity: 'B, R, U' }),
  filter: L('Sunken Ruins', '{T}: Add {C}.\n{U/B}, {T}: Add {U}{U}, {U}{B}, or {B}{B}.', 'Land', { color_identity: 'B, U' }),
  bounce: L('Dimir Aqueduct', 'Dimir Aqueduct enters tapped.\nWhen Dimir Aqueduct enters, return a land you control to its owner\'s hand.\n{T}: Add {U}{B}.', 'Land', { color_identity: 'B, U' }),
  gate: L('Dimir Guildgate', 'Dimir Guildgate enters tapped.\n{T}: Add {U} or {B}.', 'Land — Gate', { color_identity: 'B, U' }),
  gain: L('Jwar Isle Refuge', 'Jwar Isle Refuge enters tapped.\nWhen Jwar Isle Refuge enters, you gain 1 life.\n{T}: Add {U} or {B}.', 'Land', { color_identity: 'B, U' }),
  snarl: L('Choked Estuary', 'As Choked Estuary enters, you may reveal an Island or Swamp card from your hand. If you don\'t, Choked Estuary enters tapped.\n{T}: Add {U} or {B}.', 'Land', { color_identity: 'B, U' }),
  pathway: L('Clearwater Pathway // Murkwater Pathway', '{T}: Add {U}.\n\n// Murkwater Pathway\n{T}: Add {B}.', 'Land // Land', { layout: 'modal_dfc', color_identity: 'B, U' }),
  tower: L('Command Tower', '{T}: Add one mana of any color in your commander\'s color identity.'),
  tarpit: L('Creeping Tar Pit', 'Creeping Tar Pit enters tapped.\n{T}: Add {U} or {B}.\n{1}{U}{B}: Creeping Tar Pit becomes a 3/2 blue and black Elemental creature with "This creature can\'t be blocked" until end of turn. It\'s still a land.', 'Land', { color_identity: 'B, U' }),
  cavern: L('Cavern of Souls', 'As Cavern of Souls enters, choose a creature type.\n{T}: Add {C}.\n{T}: Add one mana of any color. Spend this mana only to cast a creature spell of the chosen type, and that spell can\'t be countered.'),
  bog: L('Bojuka Bog', 'Bojuka Bog enters tapped.\nWhen Bojuka Bog enters, exile target player\'s graveyard.\n{T}: Add {B}.', 'Land', { color_identity: 'B' }),
  wilds: L('Evolving Wilds', '{T}, Sacrifice Evolving Wilds: Search your library for a basic land card, put it onto the battlefield tapped, then shuffle.'),
  gemstone: L('Gemstone Mine', 'Gemstone Mine enters with three mining counters on it.\n{T}, Remove a mining counter from Gemstone Mine: Add one mana of any color. If there are no mining counters on Gemstone Mine, sacrifice it.'),
  island: L('Island', '({T}: Add {U}.)', 'Basic Land — Island', { color_identity: 'U' }),
  swamp: L('Swamp', '({T}: Add {B}.)', 'Basic Land — Swamp', { color_identity: 'B' }),
};

const UB = ['U', 'B'];

test('lands are classified into cycles from their types and rules text', () => {
  const expect = {
    underground: 'dual', watery: 'shock', delta: 'fetch', catacomb: 'check', darkslick: 'fast', marsh: 'slow', river: 'pain',
    clearing: 'horizon', hollow: 'battle', sewers: 'surveil', triome: 'triome', filter: 'filter', bounce: 'bounce', gate: 'gate',
    gain: 'gain', snarl: 'snarl', pathway: 'pathway', wilds: 'basic-fetch', island: 'basic', tarpit: 'utility', cavern: 'utility', bog: 'utility', gemstone: 'utility',
  };
  for (const [key, cycle] of Object.entries(expect)) {
    assert.equal(classifyLand(LANDS[key], { colors: UB, commander: true }).cycle, cycle, key);
  }
  assert.equal(classifyLand(LANDS.tower, { colors: UB, commander: true }).cycle, 'rainbow');
});

test('tapped: always, sometimes or never', () => {
  const t = (key) => classifyLand(LANDS[key], { colors: UB }).tapped;
  assert.equal(t('underground'), 'never');
  assert.equal(t('watery'), 'sometimes');
  assert.equal(t('catacomb'), 'sometimes');
  assert.equal(t('gate'), 'always');
  assert.equal(t('triome'), 'always');
});

test('what a land makes for the deck: fetches by the types they find, any-color by the deck', () => {
  assert.deepEqual(classifyLand(LANDS.delta, { colors: UB }).produces, ['U', 'B']);
  assert.deepEqual(classifyLand(LANDS.wilds, { colors: ['W', 'G'] }).produces, ['W', 'G']);
  assert.deepEqual(classifyLand(LANDS.tower, { colors: ['W', 'U', 'G'], commander: true }).produces, ['W', 'U', 'G']);
  // Command Tower does nothing without a commander
  assert.deepEqual(classifyLand(LANDS.tower, { colors: UB, commander: false }).produces, []);
  assert.deepEqual(classifyLand(LANDS.triome, { colors: UB }).produces, ['U', 'B']);
});

test('special lands: anything beyond making mana', () => {
  for (const key of ['tarpit', 'cavern', 'bog', 'gemstone']) assert.equal(classifyLand(LANDS[key], { colors: UB }).special, true, key);
  for (const key of ['watery', 'delta', 'catacomb', 'river', 'clearing', 'filter', 'bounce', 'triome', 'snarl', 'pathway', 'tower', 'wilds']) {
    assert.equal(classifyLand(LANDS[key], { colors: UB, commander: true }).special, false, key);
  }
  assert.equal(isFixingText('{T}: Add {G}.'), true);
  assert.equal(isFixingText('{2}, {T}: Draw a card.'), false);
});

test('the pool keeps fixers that make two of the deck\'s colors, inside its identity', () => {
  const pool = prepareLandPool(Object.values(LANDS).map((c, i) => ({ ...c, card_id: i + 1, price: 1 })), { colors: UB, commander: true });
  const names = pool.map((c) => c.name);
  assert.ok(names.includes('Watery Grave'));
  assert.ok(names.includes('Polluted Delta'));
  assert.ok(names.includes('Command Tower'));
  assert.ok(!names.includes('Xander\'s Lounge'), 'off-identity triome');
  assert.ok(!names.includes('Creeping Tar Pit'), 'special');
  assert.ok(!names.includes('Cavern of Souls'));
  assert.ok(!names.includes('Island'), 'basics are separate');
  // A fetch that finds only one of your colors isn't a fixer
  const mesa = L('Arid Mesa', '{T}, Pay 1 life, Sacrifice Arid Mesa: Search your library for a Mountain or Plains card, put it onto the battlefield, then shuffle.');
  assert.equal(prepareLandPool([mesa], { colors: ['U', 'R'], commander: true }).length, 0);
});

test('deck lands: special ones are kept unless asked, basics and fixers are swapped', () => {
  const cards = [LANDS.tarpit, LANDS.watery, LANDS.island, LANDS.bog, { ...LANDS.pathway }];
  const split = splitDeckLands(cards, { colors: UB, commander: true });
  assert.deepEqual(split.kept.map((c) => c.name).sort(), ['Bojuka Bog', 'Creeping Tar Pit']);
  assert.equal(split.swappable.length, 3);
  const all = splitDeckLands(cards, { colors: UB, commander: true, swapUtility: true });
  assert.equal(all.kept.length, 0);
});

test('basics follow pip demand against the sources already there', () => {
  assert.deepEqual(allocateBasics(10, { demand: { U: 30, B: 10 }, colors: UB }), { U: 8, B: 2 });
  assert.deepEqual(allocateBasics(4, { demand: { U: 10, B: 10 }, sources: { U: 4 }, colors: UB }), { U: 0, B: 4 });
  // A color with no pips gets none
  assert.deepEqual(allocateBasics(3, { demand: { U: 5, B: 0 }, colors: UB }), { U: 3, B: 0 });
});

test('tier limits: defaults by deck kind and user overrides', () => {
  assert.deepEqual(tierLimits('economy', { commander: true }), { perLand: 1, total: 25 });
  assert.deepEqual(tierLimits('economy', { commander: false }), { perLand: 1, total: 20 });
  assert.deepEqual(tierLimits('nolimit'), { perLand: null, total: null });
  assert.deepEqual(tierLimits('budget', { overrides: { budget: { perLand: 3, total: 50 } } }), { perLand: 3, total: 50 });
  assert.deepEqual(tierLimits('budget', { overrides: { budget: { total: null } } }), { perLand: 5, total: null });
  assert.equal(PACKAGE_TIERS.length, 5);
});

// ---- Building packages ---------------------------------------------------------------------

const spell = (name, cost, cmc, n, ci) => ({ name, mana_cost: cost, cmc, type_line: 'Creature — Wizard', oracle_text: '', quantity: n, board_type: 'mainboard', color_identity: ci });

/** A Dimir Commander deck on 37 basics. */
function dimirDeck() {
  return [
    { name: 'Lazav, the Multifarious', mana_cost: '{U}{B}', cmc: 2, type_line: 'Legendary Creature — Shapeshifter', oracle_text: '', quantity: 1, is_commander: 1, board_type: 'mainboard', color_identity: 'B, U' },
    { ...LANDS.island, quantity: 19, card_id: 900 },
    { ...LANDS.swamp, quantity: 18, card_id: 901 },
    { ...LANDS.bog, card_id: 902 },
    spell('Blue Two', '{U}{U}', 2, 12, 'U'),
    spell('Black Two', '{B}{B}', 2, 12, 'B'),
    spell('Blue Three', '{1}{U}{U}', 3, 12, 'U'),
    spell('Black Three', '{1}{B}{B}', 3, 12, 'B'),
    spell('Gold Four', '{2}{U}{B}', 4, 13, 'B, U'),
  ];
}

const POOL_PRICES = { underground: 600, watery: 18, delta: 22, catacomb: 4, darkslick: 3, marsh: 0.5, river: 2, clearing: 1.5, hollow: 1, sewers: 0.5, filter: 6, bounce: 0.3, gate: 0.2, gain: 0.15, snarl: 0.8, tower: 0.3, wilds: 0.2 };
function pool(extra = {}) {
  return Object.entries(POOL_PRICES).map(([key, price], i) => ({ ...LANDS[key], card_id: 100 + i, price, usable: extra[key] || 0, edhrec_rank: 100 + i }));
}
const basics = [{ ...LANDS.island, card_id: 900, price: 0.05 }, { ...LANDS.swamp, card_id: 901, price: 0.05 }];

function build(options = {}, extra = {}) {
  return buildManaPackages({ cards: dimirDeck(), pool: pool(extra), basics, commander: true, fullSize: 99, copies: 1, options: { trials: 2000, searchTrials: 200, ...options } });
}

test('every tier builds a full mana base within its budget', () => {
  const r = build();
  assert.equal(r.packages.length, 5);
  for (const p of r.packages) {
    assert.equal(p.landCount, r.landCount + 0, `${p.id} land count`);
    if (p.limits.total != null) assert.ok(p.totals.budget <= p.limits.total + 1e-6, `${p.id} over budget: ${p.totals.budget}`);
    for (const l of p.lands) {
      if (l.status === 'kept' || l.basic) continue;
      assert.equal(l.quantity, 1, 'singleton');
      if (p.limits.perLand != null) assert.ok(l.price <= p.limits.perLand, `${l.name} at ${l.price} in ${p.id}`);
    }
  }
  // Bojuka Bog does something special: kept, not swapped
  assert.ok(r.packages.every((p) => p.lands.some((l) => l.name === 'Bojuka Bog' && l.status === 'kept')));
});

test('scores never fall as the budget rises, and beat the all-basics deck', () => {
  const r = build();
  const scores = r.packages.map((p) => p.score);
  for (let i = 1; i < scores.length; i++) assert.ok(scores[i] >= scores[i - 1], `${r.packages[i].id} ${scores[i]} < ${scores[i - 1]}`);
  assert.ok(scores.at(-1) >= r.current.score, `${scores.at(-1)} vs current ${r.current.score}`);
  // No limit on its own buys the original dual (with the other tiers it may reuse a cheaper one that scores the same)
  assert.ok(build({ tiers: ['nolimit'] }).packages[0].lands.some((l) => l.name === 'Underground Sea'));
  // Economy can't
  assert.ok(!r.packages[0].lands.some((l) => l.name === 'Underground Sea' || l.name === 'Watery Grave'));
});

test('owned lands are free with "prefer lands I own"', () => {
  const r = build({ preferOwned: true, tiers: ['economy'] }, { watery: 1 });
  const econ = r.packages[0];
  const grave = econ.lands.find((l) => l.name === 'Watery Grave');
  assert.ok(grave, 'owned shock land used in Economy');
  assert.equal(grave.owned, 1);
  assert.equal(grave.buy, 0);
  assert.ok(econ.totals.buy < econ.totals.value);
});

test('lands going out and coming in are listed, and add up to the package', () => {
  const r = build({ tiers: ['optimized'] });
  const p = r.packages[0];
  assert.ok(p.lands.some((l) => l.status === 'in'));
  const now = new Map(r.current.lands.map((l) => [l.name, l.quantity]));
  for (const l of p.lands) assert.equal((now.get(l.name) || 0) + l.change, l.quantity, l.name);
  for (const o of p.out) assert.equal((now.get(o.name) || 0) - o.quantity, p.lands.find((l) => l.name === o.name)?.quantity || 0, o.name);
  assert.equal(p.totals.added, p.lands.filter((l) => l.change > 0).reduce((s, l) => s + l.change, 0));
  assert.equal(p.totals.removed, p.out.reduce((s, o) => s + o.quantity, 0));
  // Same land count in and out
  assert.equal(p.totals.added - p.totals.removed, p.landCount - r.current.landCount);
});

test('land count: Karsten target or the current count', () => {
  const k = build({ tiers: ['economy'], landCount: 'karsten' });
  const c = build({ tiers: ['economy'] });
  assert.equal(c.landCount, 38);
  assert.equal(k.landCount, k.current.karsten);
  assert.ok(k.landCount >= 30 && k.landCount <= 40, `${k.landCount}`);
  assert.equal(k.sizeChange, k.landCount - 38);
  assert.equal(c.sizeChange, 0);
});

test('60-card decks use up to four copies and deck colors from their spells', () => {
  const cards = [
    { ...LANDS.island, quantity: 12, card_id: 900 },
    { ...LANDS.swamp, quantity: 12, card_id: 901 },
    spell('Blue Two', '{U}{U}', 2, 18, 'U'),
    spell('Black Two', '{B}{B}', 2, 18, 'B'),
  ];
  assert.deepEqual(deckColors(cards, { commander: false }), ['U', 'B']);
  const r = buildManaPackages({ cards, pool: pool(), basics, commander: false, fullSize: 60, copies: 4, options: { trials: 2000, searchTrials: 200, tiers: ['nolimit'] } });
  const p = r.packages[0];
  assert.ok(p.lands.some((l) => !l.basic && l.quantity > 1), 'plays more than one copy of a dual');
  assert.ok(p.lands.every((l) => l.quantity <= 4 || l.basic));
  assert.ok(!p.lands.some((l) => l.name === 'Command Tower'));
});

test('a mono-colored deck stays on basics', () => {
  const cards = [
    { name: 'Mono', mana_cost: '{U}', cmc: 1, type_line: 'Legendary Creature', oracle_text: '', quantity: 1, is_commander: 1, board_type: 'mainboard', color_identity: 'U' },
    { ...LANDS.island, quantity: 36, card_id: 900 },
    spell('Blue Two', '{U}{U}', 2, 63, 'U'),
  ];
  const r = buildManaPackages({ cards, pool: pool(), basics, commander: true, fullSize: 99, options: { trials: 1000, searchTrials: 100, tiers: ['nolimit'] } });
  assert.ok(r.packages[0].lands.every((l) => l.basic));
});

test('current Oracle wording ("this land") and pathways stored with one type line', () => {
  const grave = L('Watery Grave', '({T}: Add {U} or {B}.)\nAs this land enters, you may pay 2 life. If you don\'t, it enters tapped.', 'Land — Island Swamp', { color_identity: 'B, U' });
  assert.equal(classifyLand(grave, { colors: UB }).cycle, 'shock');
  const tarn = L('Scalding Tarn', '{T}, Pay 1 life, Sacrifice this land: Search your library for an Island or Mountain card, put it onto the battlefield, then shuffle.');
  assert.equal(classifyLand(tarn, { colors: ['U', 'R'] }).cycle, 'fetch');
  const sanctum = L('Arcane Sanctum', 'This land enters tapped.\n{T}: Add {W}, {U}, or {B}.', 'Land', { color_identity: 'B, U, W' });
  const info = classifyLand(sanctum, { colors: ['W', 'U', 'B'] });
  assert.equal(info.cycle, 'tri');
  assert.equal(info.special, false);
  const verge = L('Gloomlake Verge', '{T}: Add {U}.\n{T}: Add {B}. Activate only if you control an Island or a Swamp.', 'Land', { color_identity: 'B, U' });
  assert.equal(classifyLand(verge, { colors: UB }).special, false);
  const path = L('Clearwater Pathway // Murkwater Pathway', '{T}: Add {U}.\n\n// Murkwater Pathway\n{T}: Add {B}.', 'Land', { layout: 'modal_dfc' });
  assert.equal(classifyLand(path, { colors: UB }).cycle, 'pathway');
});

test('nonbasics that don\'t fix two colors are kept: Gaea\'s Cradle, Ancient Tomb', () => {
  const cradle = L('Gaea\'s Cradle', '{T}: Add {G} for each creature you control.', 'Legendary Land', { color_identity: 'G' });
  const tomb = L('Ancient Tomb', '{T}: Add {C}{C}. This land deals 2 damage to you.');
  const forest = L('Forest', '({T}: Add {G}.)', 'Basic Land — Forest', { color_identity: 'G' });
  const split = splitDeckLands([cradle, tomb, forest, LANDS.watery], { colors: ['U', 'B', 'G'], commander: true });
  assert.deepEqual(split.kept.map((c) => c.name).sort(), ['Ancient Tomb', 'Gaea\'s Cradle']);
});

/** The Dimir deck with some of its Islands swapped for these lands. */
function deckWith(keys) {
  const cards = dimirDeck();
  cards.find((c) => c.name === 'Island').quantity -= keys.length;
  return [...cards, ...keys.map((k) => ({ ...LANDS[k], card_id: 100 + Object.keys(POOL_PRICES).indexOf(k), price: POOL_PRICES[k] }))];
}
const buildDeck = (cards, options = {}) => buildManaPackages({ cards, pool: pool(), basics, commander: true, fullSize: 99, copies: 1, options: { trials: 2000, searchTrials: 200, ...options } });

test('lands the deck already plays are free: a cheaper tier never cuts them', () => {
  const r = buildDeck(deckWith(['underground', 'watery', 'delta']));
  for (const p of r.packages) {
    const names = p.lands.map((l) => l.name);
    for (const n of ['Underground Sea', 'Watery Grave', 'Polluted Delta']) assert.ok(names.includes(n), `${p.id} cut ${n}`);
    assert.ok(p.out.every((o) => o.basic), `${p.id} cuts a nonbasic: ${p.out.map((o) => o.name)}`);
    // $0 toward the budget: Economy stays within $25 while playing a $600 land
    if (p.limits.total != null) assert.ok(p.totals.budget <= p.limits.total + 1e-6, `${p.id} budget ${p.totals.budget}`);
  }
  // Turned off, Economy can't afford them
  const off = buildDeck(deckWith(['underground', 'watery', 'delta']), { keepDeckLands: false, tiers: ['economy'] });
  assert.equal(off.options.keepDeckLands, false);
  assert.ok(!off.packages[0].lands.some((l) => l.name === 'Underground Sea'));
});

test('a package that doesn\'t raise the score by a point keeps the deck\'s lands', () => {
  // A deck already on the No limit package: rebuilding finds nothing a point better
  const best = build({ tiers: ['nolimit'] }).packages[0];
  const spells = dimirDeck().filter((c) => !/Land/.test(c.type_line));
  const byName = Object.fromEntries([...Object.values(LANDS), ...basics].map((c) => [c.name, c]));
  const strong = [...spells, ...best.lands.map((l) => ({ ...byName[l.name], card_id: l.card_id, price: l.price, quantity: l.quantity }))];
  const r = buildDeck(strong);
  for (const p of r.packages) {
    if (p.changed) {
      assert.ok(p.rawScore - r.current.rawScore >= 1, `${p.id} changes lands for ${p.rawScore - r.current.rawScore}`);
    } else {
      assert.equal(p.noImprovement, true, `${p.id} unchanged but not marked`);
      assert.equal(p.out.length, 0);
      assert.equal(p.totals.added, 0);
      assert.equal(p.score, r.current.score);
    }
  }
  assert.ok(r.packages.some((p) => p.noImprovement), 'some tier has nothing to offer');
});

test('no swapping a deck land for one the scorer can\'t tell apart', () => {
  // Watery Grave and Underground Sea look the same to the scorer: No limit keeps the Grave
  const r = buildDeck(deckWith(['watery']), { tiers: ['nolimit'] });
  const p = r.packages[0];
  assert.ok(p.lands.some((l) => l.name === 'Watery Grave'));
  // Lands going in take basics' places, never a deck nonbasic's
  assert.ok(p.out.every((o) => o.basic), `${p.out.map((o) => o.name)}`);
});
