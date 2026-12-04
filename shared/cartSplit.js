/**
 * Split a shopping list across online stores to pay the least in all, shipping included.
 *
 * Each store charges for the cards you buy there, plus shipping unless the order reaches its
 * free-shipping threshold, plus any flat per-order extra. Using a store at all costs its shipping,
 * so spreading a list over every store's cheapest price is rarely cheapest overall.
 *
 * The search is exact for the sizes this app sees:
 *  1. Every set of stores up to `maxVendors` (at most 15 for four stores) gets a quick plan: each
 *     card goes to its cheapest store in the set, then local improvement moves single cards,
 *     empties a store into the others, and pushes cheap cards into a store to cross its
 *     free-shipping line when that saves money.
 *  2. The best of those plans seeds a branch-and-bound search over card-to-store assignments in
 *     each candidate set of stores, which proves the plan optimal or finds a better one. A node
 *     budget stops it on huge lists; the result then says `exact: false` and is the best found.
 *
 * Cards are moved as whole lines (all copies of a card go to one store). Money is worked in
 * whole cents so totals never drift.
 *
 * Pure, with no DOM or database, so the client and the tests share it.
 */

/**
 * The stores, with starting costs. These are estimates and every one is editable per user.
 *  - TCGplayer: TCGplayer Direct ships free at $50, otherwise $3.99. Marketplace sellers each set
 *    their own shipping, so a marketplace cart from several sellers costs more.
 *  - Card Kingdom: free shipping on US singles orders of $75 or more (their support page, checked
 *    December 2026); the charge below that varies with the carrier, $5.99 is a typical figure.
 *  - Mana Pool: one platform-wide rate per seller package (sellers can't set their own). The
 *    exact rate table wasn't reachable, so $3.99 per order with no free threshold is a guess.
 */
export const VENDORS = [
  {
    id: 'tcgplayer',
    name: 'TCGplayer',
    shipping: 3.99,
    freeAt: 50,
    fee: 0,
    note: 'TCGplayer Direct ships free at $50. Marketplace sellers each charge their own shipping, so add an estimate for extra sellers as a per-order extra.',
  },
  {
    id: 'cardkingdom',
    name: 'Card Kingdom',
    shipping: 5.99,
    freeAt: 75,
    fee: 0,
    note: 'Free shipping on US singles orders of $75 or more. Below that the rate depends on the carrier.',
  },
  {
    id: 'manapool',
    name: 'Mana Pool',
    shipping: 3.99,
    freeAt: null,
    fee: 0,
    note: 'One rate per seller package. A cart from several sellers pays it more than once.',
  },
];

export const VENDOR_IDS = VENDORS.map((v) => v.id);

/** A store's settings with the defaults filled in. */
export function vendorConfig(saved = {}) {
  return VENDORS.map((v) => {
    const s = saved[v.id] || {};
    const num = (value, fallback) => (value === null ? null : Number.isFinite(Number(value)) && value !== '' && value !== undefined ? Number(value) : fallback);
    return {
      id: v.id,
      name: v.name,
      note: v.note,
      enabled: s.enabled === undefined ? true : !!s.enabled,
      shipping: Math.max(0, num(s.shipping, v.shipping) ?? 0),
      freeAt: s.freeAt === undefined ? v.freeAt : num(s.freeAt, null),
      fee: Math.max(0, num(s.fee, v.fee) ?? 0),
      custom: s.shipping !== undefined || s.freeAt !== undefined || s.fee !== undefined,
    };
  });
}

const cents = (dollars) => Math.round(Number(dollars) * 100);
const dollars = (c) => Math.round(c) / 100;

/** What one store's order costs in cents: cards, then shipping unless free, then the extra. */
function orderCost(subtotal, v) {
  const free = v.freeAt != null && subtotal >= v.freeAt;
  const shipping = free ? 0 : v.shipping;
  return { shipping, fee: v.fee, total: subtotal + shipping + v.fee };
}

/**
 * Total cost in cents of assigning each item to a store. `assign[i]` is a store index, or -1 for
 * a card left out.
 */
function planCost(lines, stores, assign) {
  const sub = new Array(stores.length).fill(0);
  const used = new Array(stores.length).fill(false);
  for (let i = 0; i < lines.length; i++) {
    const v = assign[i];
    if (v < 0) continue;
    sub[v] += lines[i].cost[v];
    used[v] = true;
  }
  let total = 0;
  for (let v = 0; v < stores.length; v++) {
    if (!used[v]) continue;
    total += orderCost(sub[v], stores[v]).total;
  }
  return total;
}

function subsetsOf(n, max) {
  const out = [];
  for (let mask = 1; mask < (1 << n); mask++) {
    let bits = 0;
    for (let m = mask; m; m &= m - 1) bits++;
    if (bits <= max) out.push(mask);
  }
  return out;
}

const inMask = (mask, v) => (mask >> v) & 1;

/** Cheapest store in the set for each line, or -1 when none of them sells it. */
function greedy(lines, mask) {
  return lines.map((line) => {
    let best = -1;
    for (let v = 0; v < line.cost.length; v++) {
      if (!inMask(mask, v) || !Number.isFinite(line.cost[v])) continue;
      if (best < 0 || line.cost[v] < line.cost[best]) best = v;
    }
    return best;
  });
}

/**
 * Local improvement within a set of stores: single moves, emptying a store into the others, and
 * pushing cards into a store to cross its free-shipping threshold. Repeats until nothing helps.
 */
function improve(lines, stores, mask, assign) {
  let best = planCost(lines, stores, assign);
  const vendors = stores.map((_, v) => v).filter((v) => inMask(mask, v));
  for (let round = 0; round < 50; round++) {
    let changed = false;

    // Move one card to another store
    for (let i = 0; i < lines.length; i++) {
      if (assign[i] < 0) continue;
      for (const v of vendors) {
        if (v === assign[i] || !Number.isFinite(lines[i].cost[v])) continue;
        const was = assign[i];
        assign[i] = v;
        const cost = planCost(lines, stores, assign);
        if (cost < best) {
          best = cost;
          changed = true;
        } else {
          assign[i] = was;
        }
      }
    }

    // Empty a store into the cheapest of the others, to save its shipping
    for (const v of vendors) {
      const trial = assign.slice();
      let possible = true;
      for (let i = 0; i < lines.length; i++) {
        if (trial[i] !== v) continue;
        let alt = -1;
        for (const w of vendors) {
          if (w === v || !Number.isFinite(lines[i].cost[w])) continue;
          if (alt < 0 || lines[i].cost[w] < lines[i].cost[alt]) alt = w;
        }
        if (alt < 0) {
          possible = false;
          break;
        }
        trial[i] = alt;
      }
      if (!possible) continue;
      const cost = planCost(lines, stores, trial);
      if (cost < best) {
        best = cost;
        assign.splice(0, assign.length, ...trial);
        changed = true;
      }
    }

    // Push cards into a store until it ships free, cheapest extra cost per dollar first
    for (const v of vendors) {
      const store = stores[v];
      if (store.freeAt == null) continue;
      let sub = 0;
      for (let i = 0; i < lines.length; i++) if (assign[i] === v) sub += lines[i].cost[v];
      if (sub >= store.freeAt) continue;
      const candidates = [];
      for (let i = 0; i < lines.length; i++) {
        if (assign[i] === v || assign[i] < 0 || !Number.isFinite(lines[i].cost[v])) continue;
        const extra = lines[i].cost[v] - lines[i].cost[assign[i]];
        candidates.push({ i, ratio: extra / Math.max(1, lines[i].cost[v]) });
      }
      candidates.sort((a, b) => a.ratio - b.ratio);
      const trial = assign.slice();
      for (const { i } of candidates) {
        trial[i] = v;
        sub += lines[i].cost[v];
        if (sub >= store.freeAt) break;
      }
      if (sub < store.freeAt) continue;
      const cost = planCost(lines, stores, trial);
      if (cost < best) {
        best = cost;
        assign.splice(0, assign.length, ...trial);
        changed = true;
      }
    }

    if (!changed) break;
  }
  return best;
}

/**
 * Branch and bound over assignments of the lines to the stores in `mask`. Lines no store in the
 * set sells stay out. Returns the best plan found (or null if none beat `bound`), and whether the
 * search finished inside its node budget.
 */
function branchAndBound(lines, stores, mask, bound, budget) {
  const vendors = stores.map((_, v) => v).filter((v) => inMask(mask, v));
  const idx = lines.map((_, i) => i).filter((i) => vendors.some((v) => Number.isFinite(lines[i].cost[v])));
  // Hardest choices first: the lines where picking wrong costs the most
  const regret = (i) => {
    const c = vendors.map((v) => lines[i].cost[v]).filter(Number.isFinite).sort((a, b) => a - b);
    return c.length > 1 ? c[1] - c[0] : 0;
  };
  idx.sort((a, b) => regret(b) - regret(a) || Math.min(...vendors.map((v) => lines[b].cost[v])) - Math.min(...vendors.map((v) => lines[a].cost[v])));
  const n = idx.length;
  const minRest = new Array(n + 1).fill(0);
  const maxRest = vendors.map(() => new Array(n + 1).fill(0));
  for (let k = n - 1; k >= 0; k--) {
    const line = lines[idx[k]];
    minRest[k] = minRest[k + 1] + Math.min(...vendors.map((v) => line.cost[v]));
    vendors.forEach((v, j) => {
      maxRest[j][k] = maxRest[j][k + 1] + (Number.isFinite(line.cost[v]) ? line.cost[v] : 0);
    });
  }

  const sub = vendors.map(() => 0);
  const used = vendors.map(() => 0); // lines assigned, so a store can be released again
  const choice = new Array(n).fill(-1);
  let bestCost = bound;
  let bestChoice = null;
  let nodes = 0;
  let complete = true;

  const lowerBound = (k, itemsCost) => {
    let lb = itemsCost + minRest[k];
    vendors.forEach((v, j) => {
      if (!used[j]) return;
      const s = stores[v];
      lb += s.fee;
      if (s.freeAt == null || sub[j] + maxRest[j][k] < s.freeAt) lb += s.shipping;
    });
    return lb;
  };

  const dfs = (k, itemsCost) => {
    if (++nodes > budget) {
      complete = false;
      return;
    }
    if (k === n) {
      let total = itemsCost;
      vendors.forEach((v, j) => {
        if (used[j]) total += orderCost(sub[j], stores[v]).total - sub[j];
      });
      if (total < bestCost) {
        bestCost = total;
        bestChoice = choice.slice();
      }
      return;
    }
    if (lowerBound(k, itemsCost) >= bestCost) return;
    const line = lines[idx[k]];
    const order = vendors.map((v, j) => j).filter((j) => Number.isFinite(line.cost[vendors[j]]))
      .sort((a, b) => line.cost[vendors[a]] - line.cost[vendors[b]]);
    for (const j of order) {
      const c = line.cost[vendors[j]];
      sub[j] += c;
      used[j]++;
      choice[k] = vendors[j];
      dfs(k + 1, itemsCost + c);
      sub[j] -= c;
      used[j]--;
      if (!complete) return;
    }
  };
  dfs(0, 0);

  if (!bestChoice) return { assign: null, cost: bestCost, complete };
  const assign = lines.map(() => -1);
  idx.forEach((i, k) => {
    assign[i] = bestChoice[k];
  });
  return { assign, cost: bestCost, complete };
}

/** Lines left out of a plan because no store in it sells them. */
const uncoveredBy = (lines, mask) => lines.filter((l) => !l.cost.some((c, v) => inMask(mask, v) && Number.isFinite(c))).length;

/** The cheapest plan among sets of at most `maxVendors` stores, leaving out the fewest cards. */
function solve(lines, stores, { maxVendors, nodeBudget }) {
  const masks = subsetsOf(stores.length, Math.max(1, Math.min(maxVendors, stores.length)));
  if (!lines.length || !masks.length) return { assign: lines.map(() => -1), cost: 0, exact: true };

  const fewest = Math.min(...masks.map((m) => uncoveredBy(lines, m)));
  const candidates = masks.filter((m) => uncoveredBy(lines, m) === fewest);

  let best = null;
  for (const mask of candidates) {
    const assign = greedy(lines, mask);
    const cost = improve(lines, stores, mask, assign);
    if (!best || cost < best.cost) best = { assign: assign.slice(), cost, mask };
  }

  // Prove it, or find better, set by set. The budget is shared so a huge list can't stall.
  let exact = true;
  const budget = Math.max(1000, Math.floor(nodeBudget / candidates.length));
  for (const mask of candidates) {
    const result = branchAndBound(lines, stores, mask, best.cost, budget);
    if (!result.complete) exact = false;
    if (result.assign && result.cost < best.cost) best = { assign: result.assign, cost: result.cost, mask };
  }
  return { ...best, exact };
}

function linesFor(items, stores) {
  return items.map((item) => {
    const qty = Math.max(1, Number(item.qty) || 1);
    return {
      item,
      qty,
      cost: stores.map((s) => {
        const offer = item.offers?.[s.id];
        return offer && offer.price != null && Number.isFinite(Number(offer.price)) ? cents(offer.price) * qty : Infinity;
      }),
    };
  });
}

/** The plan in dollars, store by store. */
function describe(lines, stores, assign) {
  const carts = stores.map((s) => ({ vendor: s.id, name: s.name, items: [], subtotal: 0 }));
  const uncovered = [];
  lines.forEach((line, i) => {
    const v = assign[i];
    if (v < 0) {
      uncovered.push(line.item);
      return;
    }
    const offer = line.item.offers[stores[v].id];
    carts[v].items.push({ ...line.item, offer, price: Number(offer.price), cost: dollars(line.cost[v]) });
    carts[v].subtotal += line.cost[v];
  });
  const out = [];
  let subtotal = 0;
  let shipping = 0;
  let fees = 0;
  carts.forEach((cart, v) => {
    if (!cart.items.length) return;
    const store = stores[v];
    const o = orderCost(cart.subtotal, store);
    subtotal += cart.subtotal;
    shipping += o.shipping;
    fees += o.fee;
    cart.items.sort((a, b) => String(a.name).localeCompare(String(b.name)));
    out.push({
      vendor: cart.vendor,
      name: cart.name,
      items: cart.items,
      cards: cart.items.length,
      copies: cart.items.reduce((n, i) => n + (Number(i.qty) || 1), 0),
      subtotal: dollars(cart.subtotal),
      shipping: dollars(o.shipping),
      fee: dollars(o.fee),
      total: dollars(o.total),
      freeAt: store.freeAt == null ? null : dollars(store.freeAt),
      // How far short of free shipping, when it's close enough to be worth knowing
      toFree: store.freeAt != null && o.shipping > 0 ? dollars(store.freeAt - cart.subtotal) : null,
    });
  });
  return {
    carts: out.sort((a, b) => b.total - a.total),
    subtotal: dollars(subtotal),
    shipping: dollars(shipping),
    fees: dollars(fees),
    total: dollars(subtotal + shipping + fees),
    uncovered,
  };
}

/**
 * Split items across stores.
 *
 * @param {Array} items   [{ key, name, qty, offers: { [vendorId]: { price, ...anything } } }],
 *                        one per card to buy; `price` is per copy, in dollars
 * @param {Array} vendors from vendorConfig(): { id, name, enabled, shipping, freeAt, fee } in dollars
 * @param {object} options
 *   maxVendors   most stores to order from (1-4)
 *   preferred    a store id to buy from wherever it sells the card...
 *   preferUnless ...unless splitting saves more than this many dollars
 *   nodeBudget   branch-and-bound nodes before settling for the best plan found
 * @returns {{ carts, subtotal, shipping, fees, total, unavailable, uncovered, singles, baseline,
 *   savings, preferred, exact }}
 */
export function splitCart(items, vendors, { maxVendors = 4, preferred = null, preferUnless = 0, nodeBudget = 300000 } = {}) {
  const stores = (vendors || []).filter((v) => v.enabled !== false).map((v) => ({
    id: v.id,
    name: v.name || v.id,
    shipping: cents(v.shipping || 0),
    freeAt: v.freeAt == null || v.freeAt === '' ? null : cents(v.freeAt),
    fee: cents(v.fee || 0),
  }));
  const all = (items || []).filter((i) => (Number(i.qty) || 0) > 0);
  const priced = (item) => stores.some((s) => item.offers?.[s.id]?.price != null);
  const unavailable = all.filter((i) => !priced(i));
  const buyable = all.filter(priced);
  const lines = linesFor(buyable, stores);

  const best = solve(lines, stores, { maxVendors, nodeBudget });
  let chosen = best;
  let preferredInfo = null;

  const p = preferred ? stores.findIndex((s) => s.id === preferred) : -1;
  if (p >= 0) {
    // Everything the preferred store sells goes there; the rest is split as usual
    const pinned = lines.map((line) => (Number.isFinite(line.cost[p])
      ? { ...line, cost: line.cost.map((c, v) => (v === p ? c : Infinity)) }
      : line));
    const kept = solve(pinned, stores, { maxVendors, nodeBudget });
    const sameCoverage = kept.assign.filter((v) => v < 0).length <= best.assign.filter((v) => v < 0).length;
    const extra = kept.cost - best.cost;
    const keep = sameCoverage && extra <= cents(preferUnless || 0);
    preferredInfo = {
      vendor: stores[p].id,
      name: stores[p].name,
      kept: keep,
      extra: dollars(extra),
      threshold: Number(preferUnless) || 0,
      total: dollars(kept.cost),
    };
    if (keep) chosen = kept;
  }

  const plan = describe(lines, stores, chosen.assign);

  // Every store on its own, for comparison: what it sells, at its prices and shipping
  const singles = stores.map((s, v) => {
    const assign = lines.map((line) => (Number.isFinite(line.cost[v]) ? v : -1));
    return {
      vendor: s.id,
      name: s.name,
      total: dollars(planCost(lines, stores, assign)),
      missing: assign.filter((a) => a < 0).length + unavailable.length,
    };
  });
  const fewestMissing = singles.length ? Math.min(...singles.map((s) => s.missing)) : 0;
  const baseline = singles.filter((s) => s.missing === fewestMissing).sort((a, b) => a.total - b.total)[0] || null;
  const missing = plan.uncovered.length + unavailable.length;

  return {
    ...plan,
    unavailable,
    singles,
    baseline,
    // Only a fair comparison when the split buys at least as many cards as the single store
    savings: baseline && missing <= baseline.missing ? Math.round((baseline.total - plan.total) * 100) / 100 : null,
    preferred: preferredInfo,
    exact: chosen.exact,
  };
}

// ---- Store import formats ----------------------------------------------------------------------

const frontName = (name) => String(name || '').split(' // ')[0];

/**
 * Text to paste into a store's mass entry, one line per card:
 *  - TCGplayer Mass Entry (tcgplayer.com/massentry): "1 Lightning Bolt [SLD] 84". Set code and
 *    number are optional; without the number any art from that set will do.
 *  - Card Kingdom Deck Builder (cardkingdom.com/builder): "1 Lightning Bolt"; you pick the edition
 *    on their page.
 *  - Mana Pool Mass Entry (manapool.com/add-deck): "4 Plains [M20] 261 *F*", with *F* to prefer
 *    foil and *E* for etched.
 * Double-faced cards go by their front face, which every store matches. Set codes and numbers
 * go in only for exact printings: when any printing will do, the store picks its cheapest, and
 * promo set codes (PSTX, PLST...) often don't match a store's own codes.
 *
 * @param {object} opts exact: name the set and collector number (when the list asks for exact printings)
 */
export function cartText(cart, { exact = false } = {}) {
  const lines = cart.items.map((item) => {
    const qty = Number(item.qty) || 1;
    const name = frontName(item.name);
    const offer = item.offer || {};
    const set = exact && offer.set_code ? String(offer.set_code).toUpperCase() : '';
    const number = exact && offer.collector_number ? ` ${offer.collector_number}` : '';
    const finish = offer.finish === 'foil' ? ' *F*' : offer.finish === 'etched' ? ' *E*' : '';
    if (cart.vendor === 'cardkingdom') return `${qty} ${name}`;
    if (cart.vendor === 'manapool') return `${qty} ${name}${set ? ` [${set}]${number}` : ''}${finish}`;
    return `${qty} ${name}${set ? ` [${set}]${number}` : ''}`;
  });
  return lines.join('\n');
}

/** Where to paste a store's list. */
export const VENDOR_ENTRY_URLS = {
  tcgplayer: 'https://www.tcgplayer.com/massentry',
  cardkingdom: 'https://www.cardkingdom.com/builder',
  manapool: 'https://manapool.com/add-deck',
};
