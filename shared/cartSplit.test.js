import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitCart, vendorConfig, cartText, VENDORS } from './cartSplit.js';

const V = (id, shipping, freeAt = null, fee = 0) => ({ id, name: id.toUpperCase(), enabled: true, shipping, freeAt, fee });
const item = (name, qty, prices) => ({
  key: name,
  name,
  qty,
  offers: Object.fromEntries(Object.entries(prices).filter(([, p]) => p != null).map(([v, price]) => [v, { price, set_code: 'abc', collector_number: '1' }])),
});

/** Seeded PRNG so failures can be replayed. */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const c = (d) => Math.round(d * 100);

/** Cost in cents of one full assignment (-1 = not bought), the obvious way. */
function costOf(items, vendors, assign) {
  const sub = new Map();
  items.forEach((it, i) => {
    const v = assign[i];
    if (v < 0) return;
    const vid = vendors[v].id;
    sub.set(vid, (sub.get(vid) || 0) + c(it.offers[vid].price) * it.qty);
  });
  let total = 0;
  for (const [vid, s] of sub) {
    const v = vendors.find((x) => x.id === vid);
    const free = v.freeAt != null && s >= c(v.freeAt);
    total += s + (free ? 0 : c(v.shipping)) + c(v.fee);
  }
  return total;
}

/**
 * Brute force: every assignment of every card to every store that sells it, keeping those within
 * maxVendors, leaving out as few cards as possible, then cheapest.
 */
function bruteForce(items, vendors, maxVendors = 4) {
  const options = items.map((it) => vendors.map((v, j) => (it.offers[v.id] ? j : -1)).filter((j) => j >= 0));
  let best = null;
  const assign = new Array(items.length).fill(-1);
  const walk = (i) => {
    if (i === items.length) {
      const usedStores = new Set(assign.filter((v) => v >= 0));
      if (usedStores.size > maxVendors) return;
      const missing = assign.filter((v) => v < 0).length;
      const cost = costOf(items, vendors, assign);
      if (!best || missing < best.missing || (missing === best.missing && cost < best.cost)) best = { missing, cost };
      return;
    }
    const opts = options[i].length ? options[i] : [-1];
    for (const v of opts) {
      assign[i] = v;
      walk(i + 1);
    }
    // With a vendor cap, leaving a card out can be the only way to stay under it
    if (options[i].length && maxVendors < vendors.length) {
      assign[i] = -1;
      walk(i + 1);
    }
    assign[i] = -1;
  };
  walk(0);
  return best;
}

function randomCase(r, n, nv) {
  const vendors = [];
  for (let v = 0; v < nv; v++) {
    const roll = r();
    vendors.push(V(`v${v}`, Math.round((1 + r() * 6) * 100) / 100, roll < 0.6 ? Math.round(5 + r() * 40) : null, r() < 0.2 ? 1 : 0));
  }
  const items = [];
  for (let i = 0; i < n; i++) {
    const base = r() < 0.7 ? r() * 3 : r() * 25;
    const prices = {};
    for (const v of vendors) {
      if (r() < 0.12) continue; // not every store sells every card
      prices[v.id] = Math.max(0.1, Math.round(base * (0.7 + r() * 0.6) * 100) / 100);
    }
    items.push(item(`Card ${i}`, r() < 0.2 ? 2 : 1, prices));
  }
  return { items, vendors };
}

test('matches brute force on random small lists', () => {
  const r = rng(42);
  for (let t = 0; t < 250; t++) {
    const nv = 2 + Math.floor(r() * 3); // 2-4 stores
    const n = 2 + Math.floor(r() * (nv === 4 ? 5 : 7));
    const { items, vendors } = randomCase(r, n, nv);
    const maxVendors = 1 + Math.floor(r() * nv);
    const result = splitCart(items, vendors, { maxVendors });
    const brute = bruteForce(items, vendors, maxVendors);
    const missing = result.uncovered.length + result.unavailable.length;
    assert.equal(missing, brute.missing, `case ${t}: cards left out`);
    assert.equal(c(result.total), brute.cost, `case ${t}: total`);
    assert.ok(result.exact);
    assert.ok(result.carts.length <= maxVendors);
  }
});

/**
 * An exact reference that scales to 40 cards: dynamic programming over cards, keeping for each
 * reachable state (stores used, each store's subtotal capped at its free-shipping line) the
 * cheapest card cost. Prices in quarters keep the state count small.
 */
function dpReference(items, vendors) {
  let states = new Map([[JSON.stringify([0, vendors.map(() => 0)]), 0]]);
  for (const it of items) {
    const next = new Map();
    for (const [key, cost] of states) {
      const [mask, subs] = JSON.parse(key);
      vendors.forEach((v, j) => {
        const offer = it.offers[v.id];
        if (!offer) return;
        const add = c(offer.price) * it.qty;
        const s = subs.slice();
        s[j] = v.freeAt == null ? 0 : Math.min(c(v.freeAt), s[j] + add);
        const k = JSON.stringify([mask | (1 << j), s]);
        const total = cost + add;
        if (!next.has(k) || next.get(k) > total) next.set(k, total);
      });
    }
    states = next;
  }
  let best = Infinity;
  for (const [key, cost] of states) {
    const [mask, subs] = JSON.parse(key);
    let total = cost;
    vendors.forEach((v, j) => {
      if (!((mask >> j) & 1)) return;
      const free = v.freeAt != null && subs[j] >= c(v.freeAt);
      total += (free ? 0 : c(v.shipping)) + c(v.fee);
    });
    best = Math.min(best, total);
  }
  return best;
}

test('a 40-card list matches an exact reference', () => {
  const r = rng(7);
  const vendors = [V('tcgplayer', 3.99, 50), V('cardkingdom', 5.99, 75), V('manapool', 3.99, null, 0.5)];
  const items = [];
  for (let i = 0; i < 40; i++) {
    const base = r() < 0.75 ? 0.25 + r() * 3 : 3 + r() * 20;
    const prices = {};
    for (const v of vendors) prices[v.id] = Math.max(0.25, Math.round(base * (0.75 + r() * 0.5) * 4) / 4);
    items.push(item(`Card ${i}`, r() < 0.15 ? 2 : 1, prices));
  }
  const result = splitCart(items, vendors);
  assert.ok(result.exact, 'search finished inside its budget');
  assert.equal(c(result.total), dpReference(items, vendors));
  assert.equal(result.carts.reduce((n, cart) => n + cart.cards, 0), 40);
  // Never worse than any one store on its own
  for (const s of result.singles) assert.ok(result.total <= s.total + 1e-9);
});

test('pushes a cheap card over a free-shipping line when that is cheaper', () => {
  const vendors = [V('a', 5, 20), V('b', 5, null)];
  // A alone: 19 + 5 shipping = 24. Moving the $1.50 card from B to A: 20.50, free shipping.
  const items = [item('Big', 1, { a: 19, b: 19.5 }), item('Small', 1, { a: 1.5, b: 1 })];
  const result = splitCart(items, vendors);
  assert.equal(result.total, 20.5);
  assert.equal(result.carts.length, 1);
  assert.equal(result.carts[0].vendor, 'a');
  assert.equal(result.carts[0].shipping, 0);
});

test('threshold edges: exactly at the line ships free, a cent under pays', () => {
  const vendors = [V('a', 4, 10)];
  assert.equal(splitCart([item('X', 1, { a: 10 })], vendors).total, 10);
  assert.equal(splitCart([item('X', 1, { a: 9.99 })], vendors).total, 13.99);
  // Two copies count toward the line
  assert.equal(splitCart([item('X', 2, { a: 5 })], vendors).total, 10);
  const short = splitCart([item('X', 1, { a: 9 })], vendors);
  assert.equal(short.carts[0].toFree, 1);
});

test('splits when the saving beats the extra shipping, not otherwise', () => {
  const vendors = [V('a', 2), V('b', 2)];
  const cheapSplit = [item('X', 1, { a: 10, b: 20 }), item('Y', 1, { a: 20, b: 10 })];
  assert.equal(splitCart(cheapSplit, vendors).carts.length, 2); // 10+2 + 10+2 = 24 beats 30+2
  const smallGap = [item('X', 1, { a: 10, b: 11 }), item('Y', 1, { a: 11, b: 10 })];
  const r = splitCart(smallGap, vendors);
  assert.equal(r.carts.length, 1); // 21+2 = 23 beats 20+4 = 24
  assert.equal(r.total, 23);
});

test('max vendors caps the stores used', () => {
  const vendors = [V('a', 0), V('b', 0), V('c', 0)];
  const items = [item('X', 1, { a: 1, b: 5, c: 5 }), item('Y', 1, { a: 5, b: 1, c: 5 }), item('Z', 1, { a: 5, b: 5, c: 1 })];
  assert.equal(splitCart(items, vendors).carts.length, 3);
  const two = splitCart(items, vendors, { maxVendors: 2 });
  assert.equal(two.carts.length, 2);
  assert.equal(two.total, 7);
  const one = splitCart(items, vendors, { maxVendors: 1 });
  assert.equal(one.carts.length, 1);
  assert.equal(one.total, 11);
});

test('cards no enabled store sells are reported, not dropped silently', () => {
  const vendors = [V('a', 1), { ...V('b', 1), enabled: false }];
  const items = [item('X', 1, { a: 2 }), item('Y', 1, { b: 3 }), item('Z', 1, {})];
  const r = splitCart(items, vendors);
  assert.deepEqual(r.unavailable.map((i) => i.name).sort(), ['Y', 'Z']);
  assert.equal(r.total, 3);
});

test('with a vendor cap, a card only another store sells is left uncovered', () => {
  const vendors = [V('a', 1), V('b', 1)];
  const items = [item('X', 1, { a: 2 }), item('Y', 1, { b: 3 }), item('W', 1, { a: 1, b: 1 })];
  const r = splitCart(items, vendors, { maxVendors: 1 });
  assert.equal(r.uncovered.length, 1);
  assert.equal(r.carts.length, 1);
});

test('preferred store is kept unless splitting saves more than the threshold', () => {
  const vendors = [V('a', 0), V('b', 0)];
  const items = [item('X', 1, { a: 5, b: 3 }), item('Y', 1, { a: 5, b: 5 })];
  // Best is X from B: 3 + 5 = 8. All from A: 10. Saving $2.
  const keep = splitCart(items, vendors, { preferred: 'a', preferUnless: 2 });
  assert.equal(keep.preferred.kept, true);
  assert.equal(keep.total, 10);
  const split = splitCart(items, vendors, { preferred: 'a', preferUnless: 1.99 });
  assert.equal(split.preferred.kept, false);
  assert.equal(split.total, 8);
  assert.equal(split.preferred.extra, 2);
});

test('savings compare with the cheapest single store', () => {
  const vendors = [V('a', 3), V('b', 3)];
  const items = [item('X', 1, { a: 10, b: 20 }), item('Y', 1, { a: 20, b: 10 })];
  const r = splitCart(items, vendors);
  assert.equal(r.total, 26);
  assert.equal(r.baseline.total, 33);
  assert.equal(r.savings, 7);
});

test('an empty list costs nothing', () => {
  const r = splitCart([], vendorConfig());
  assert.equal(r.total, 0);
  assert.deepEqual(r.carts, []);
});

test('vendorConfig fills defaults and keeps edits, including "never free"', () => {
  const cfg = vendorConfig({ cardkingdom: { shipping: 4, freeAt: null }, manapool: { enabled: false } });
  assert.equal(cfg.length, VENDORS.length);
  const ck = cfg.find((v) => v.id === 'cardkingdom');
  assert.equal(ck.shipping, 4);
  assert.equal(ck.freeAt, null);
  assert.equal(cfg.find((v) => v.id === 'manapool').enabled, false);
  assert.equal(cfg.find((v) => v.id === 'tcgplayer').freeAt, 50);
});

test('cart text in each store format', () => {
  const items = [
    { name: 'Delver of Secrets // Insectile Aberration', qty: 2, offer: { set_code: 'isd', collector_number: '51', finish: 'nonfoil' } },
    { name: 'Lightning Bolt', qty: 1, offer: { set_code: 'sld', collector_number: '84', finish: 'foil' } },
  ];
  assert.equal(cartText({ vendor: 'tcgplayer', items }), '2 Delver of Secrets\n1 Lightning Bolt');
  assert.equal(cartText({ vendor: 'manapool', items }), '2 Delver of Secrets\n1 Lightning Bolt *F*');
  assert.equal(cartText({ vendor: 'tcgplayer', items }, { exact: true }), '2 Delver of Secrets [ISD] 51\n1 Lightning Bolt [SLD] 84');
  assert.equal(cartText({ vendor: 'cardkingdom', items }), '2 Delver of Secrets\n1 Lightning Bolt');
  assert.equal(cartText({ vendor: 'manapool', items }, { exact: true }), '2 Delver of Secrets [ISD] 51\n1 Lightning Bolt [SLD] 84 *F*');
});
