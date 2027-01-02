/**
 * The MCP tools. Each is a thin layer over the API (see routeManifest.js for the full map), run as
 * the user whose MCP token came with the request.
 *
 * Read tools are there for every token; write tools only for a Full access token. With "Preview
 * changes before saving" on (Settings → MCP server, the default), write tools default to
 * dry_run: true and return what would change; the assistant calls again with dry_run: false to
 * apply. With it off they default to dry_run: false and act at once. Either way deleting or
 * replacing data needs confirm: true, and deck edits save a deck version first, so anything an
 * assistant does can be undone from the deck's History. call_api reaches every other exposed endpoint.
 */
import { z } from 'zod';
import { EXPOSED, matchRoute, exclusionReason } from './routeManifest.js';
import { assertSafePath } from './path.js';
import { text, failure, page, pick, printingLabel, deckText } from './format.js';

const BOARDS = ['mainboard', 'sideboard', 'maybeboard'];
/** The dry_run argument, defaulting to the token's "Preview changes before saving" setting. */
export const dryRunArg = (preview) => z.boolean().default(preview).describe(preview
  ? 'true (default): only show what would change. false: make the change.'
  : 'false (default): make the change. true: only show what would change.');

/** Tool descriptions are written for the preview default; say the right default when it's off. */
export const describeDryRun = (description, preview) => (preview
  ? description
  : description
    .replace('dry_run (default)', 'dry_run: true')
    .replace('default to dry_run and need dry_run: false to run', 'run straight away (dry_run: true previews them)'));

const offset = z.number().int().min(0).default(0).describe('Skip this many results (for paging).');
const limit = (n = 50, max = 200) => z.number().int().min(1).max(max).default(n).describe(`Results per page (max ${max}).`);

/** Wrap a handler so any error comes back as a readable tool error. */
const safe = (fn) => async (args) => {
  try {
    return await fn(args);
  } catch (error) {
    return failure(error);
  }
};

// ── Lookups shared by several tools ──────────────────────────────────────────

/** A card id from an id or a name (exact first, then a unique search hit). */
async function resolveCardId(api, { card_id, card_name }) {
  if (card_id) return Number(card_id);
  const name = String(card_name || '').trim();
  if (!name) throw new Error('Give card_id or card_name.');
  try {
    const { card } = await api.get(`/api/cards/name/${encodeURIComponent(name)}`);
    if (card?.id) return card.id;
  } catch (error) {
    if (error.status !== 404) throw error;
  }
  const { cards = [] } = await api.get('/api/cards/search', { q: name, limit: 8 });
  const exact = cards.find((c) => c.name?.toLowerCase() === name.toLowerCase());
  if (exact) return exact.id;
  if (cards.length === 1) return cards[0].id;
  if (!cards.length) throw new Error(`No card named "${name}".`);
  throw new Error(`"${name}" matches several cards: ${cards.map((c) => c.name).join('; ')}. Use the exact name or card_id.`);
}

/** A printing id for a card: the one asked for, else the one in set_code, else the app's default. */
async function resolvePrintingId(api, { printing_id, card_id, card_name, set_code, collector_number }) {
  if (printing_id) return { printingId: Number(printing_id), label: `printing ${printing_id}` };
  const cardId = await resolveCardId(api, { card_id, card_name });
  const { printings = [] } = await api.get(`/api/cards/${cardId}/printings`);
  if (!printings.length) throw new Error(`No printings found for card ${cardId}.`);
  let chosen = printings[0];
  if (set_code) {
    const inSet = printings.filter((p) => String(p.set_code).toLowerCase() === String(set_code).toLowerCase());
    if (!inSet.length) throw new Error(`No printing of ${card_name || cardId} in set ${set_code}.`);
    chosen = (collector_number && inSet.find((p) => String(p.collector_number) === String(collector_number))) || inSet[0];
  }
  return { printingId: chosen.id, label: printingLabel({ ...chosen, name: chosen.name || card_name }) };
}

async function copySettings(api) {
  return api.get('/api/copies/settings').catch(() => ({}));
}

/** What GET /api/inventory calls each choice of search_collection's availability. It ignores values it doesn't know. */
const AVAILABILITY = { all: 'all', free: 'available', 'in-decks': 'in_decks' };

const LOCATIONS_OFF = 'Storage locations are off for this account. Turn on "Track storage locations" in Deck Lotus under Settings → Features.';

// ── Registration ─────────────────────────────────────────────────────────────

/**
 * Register every tool the token's scope allows.
 * @param server McpServer
 * @param ctx { api, scope, user, preview, currency } preview: the token's "Preview changes before saving"
 *   (default true); currency: what the account's prices are in
 */
export function registerTools(server, { api, scope, preview = true, currency = 'USD' }) {
  const full = scope === 'full';
  const dryRun = dryRunArg(preview);
  const read = (name, config, fn) => server.registerTool(name, { ...config, annotations: { readOnlyHint: true, openWorldHint: false, ...config.annotations } }, safe(fn));
  const write = (name, config, fn) => {
    if (full) {
      server.registerTool(name, {
        ...config,
        description: describeDryRun(config.description, preview),
        annotations: { readOnlyHint: false, openWorldHint: false, ...config.annotations },
      }, safe(fn));
    }
  };

  // ── Cards ──
  read('search_cards', {
    title: 'Search cards',
    description: 'Search every Magic card in Deck Lotus by name and filters. Returns card ids for get_card and edit_deck. Names in other languages work too, without other filters.',
    inputSchema: {
      name: z.string().optional().describe('Part of the card name.'),
      type: z.string().optional().describe('Type line text, e.g. "Creature", "Legendary Creature — Elf".'),
      colors: z.array(z.enum(['W', 'U', 'B', 'R', 'G', 'C'])).optional().describe('Colors to include.'),
      subtypes: z.array(z.string()).optional(),
      sets: z.array(z.string()).optional().describe('Set codes, e.g. ["MH3"].'),
      rarities: z.array(z.enum(['common', 'uncommon', 'rare', 'mythic'])).optional(),
      cmc_min: z.number().int().optional(),
      cmc_max: z.number().int().optional(),
      only_owned: z.boolean().default(false).describe('Only cards in your collection.'),
      sort: z.string().default('name').describe('name, cmc, price, random…'),
      page: z.number().int().min(1).default(1),
      limit: limit(25, 100),
    },
  }, async (a) => {
    const result = await api.get('/api/cards/browse', {
      name: a.name, type: a.type, colors: a.colors, subtypes: a.subtypes, sets: a.sets, rarities: a.rarities,
      cmcMin: a.cmc_min, cmcMax: a.cmc_max, onlyOwned: a.only_owned ? 'true' : undefined, sort: a.sort, page: a.page, limit: a.limit,
    });
    let { cards: found = [], total } = result;
    // Browsing only knows English names; the name search knows the others
    const nameOnly = a.name?.trim().length >= 2 && !a.only_owned && a.cmc_min == null && a.cmc_max == null
      && ![a.type, a.colors, a.subtypes, a.sets, a.rarities].some((f) => f?.length);
    if (!total && nameOnly) {
      const { cards: matches = [] } = await api.get('/api/cards/search', { q: a.name.trim(), limit: 100 });
      total = matches.length;
      found = matches.slice((a.page - 1) * a.limit, a.page * a.limit);
    }
    const cards = found.map((c) => pick(c, ['id', 'name', 'mana_cost', 'type_line', 'oracle_text', 'power', 'toughness', 'color_identity', 'price', 'owned_quantity']));
    return text({ total, page: a.page, cards });
  });

  read('get_card', {
    title: 'Get a card',
    description: 'One card: oracle text, legality, printings with prices, how many you own and which of your decks use it.',
    inputSchema: {
      card_id: z.number().int().optional(),
      card_name: z.string().optional().describe('Exact or near-exact name.'),
      printings_limit: limit(15, 100),
    },
  }, async (a) => {
    const id = await resolveCardId(api, a);
    const [{ card } = {}, usage] = await Promise.all([
      api.get(`/api/cards/${id}`).then((r) => ({ card: r.card || r })),
      api.get(`/api/cards/${id}/ownership-usage`).catch(() => null),
    ]);
    const printings = (card?.printings || []).slice(0, a.printings_limit).map((p) => pick(p, ['id', 'set_code', 'set_name', 'collector_number', 'rarity', 'price_normal', 'price_foil', 'price_etched']));
    const { printings: _all, rulings, ...rest } = card || {};
    for (const k of ['legalities', 'leadership_skills', 'keywords', 'colors', 'color_identity']) {
      if (typeof rest[k] === 'string') { try { rest[k] = JSON.parse(rest[k]); } catch { /* leave as text */ } }
    }
    return text({ card: rest, rulings: (rulings || []).slice(0, 10), printings, printings_total: card?.printings?.length || 0, ownership: usage });
  });

  // ── Decks ──
  read('list_decks', {
    title: 'List decks',
    description: 'Your decks and cubes: id, name, format, card counts, value and bracket.',
    inputSchema: {},
  }, async () => {
    const { decks = [] } = await api.get('/api/decks');
    return text(decks.map((d) => pick(d, ['id', 'name', 'format', 'description', 'mainboard_count', 'sideboard_count', 'maybeboard_count', 'total_price', 'price', 'bracket', 'updated_at'])));
  });

  read('get_deck', {
    title: 'Get a deck',
    description: 'A deck\'s full list by board, with each row id (for edit_deck) and how many copies you own.',
    inputSchema: {
      deck_id: z.number().int(),
      format: z.enum(['text', 'json']).default('text').describe('text: a compact list. json: every field of every row.'),
    },
  }, async (a) => {
    const { deck } = await api.get(`/api/decks/${a.deck_id}`);
    const head = pick(deck, ['id', 'name', 'format', 'description', 'updated_at']);
    if (a.format === 'json') return text({ ...head, cards: deck.cards });
    return text(`# ${deck.name} (deck ${deck.id}, ${deck.format || 'no format'})\n${deck.description ? `${deck.description}\n` : ''}\n${deckText(deck)}`);
  });

  read('deck_health', {
    title: 'Deck health',
    description: 'Health report for a deck (power level, mana base, roles, weak cards) plus its Commander bracket and mana base packages.',
    inputSchema: {
      deck_id: z.number().int(),
      include_mana_packages: z.boolean().default(false),
    },
  }, async (a) => {
    const [health, bracket, packages] = await Promise.all([
      api.get(`/api/health/decks/${a.deck_id}`),
      api.get(`/api/brackets/decks/${a.deck_id}`).catch((e) => ({ unavailable: e.message })),
      a.include_mana_packages ? api.get(`/api/health/decks/${a.deck_id}/mana-packages`).catch((e) => ({ unavailable: e.message })) : null,
    ]);
    return text({ health, bracket, ...(packages ? { mana_packages: packages } : {}) });
  });

  read('check_decklist', {
    title: 'Check a decklist against the collection',
    description: 'Paste a decklist (or a deck URL) and see which cards you own, which are free, which another deck holds, which are missing, and the cost to finish.',
    inputSchema: {
      decklist: z.string().describe('A decklist in any common format, or an Archidekt/Moxfield/MTGGoldfish/TappedOut URL.'),
    },
  }, async (a) => {
    const result = await api.post('/api/intel/build/analyze', { text: a.decklist });
    const cards = (result.report?.cards || []).map((c) => pick(c, ['card_id', 'name', 'need', 'status', 'owned', 'free', 'missing', 'cheapest_each', 'held_elsewhere', 'other_decks']));
    return text({ title: result.title, format: result.format, headline: result.headline, summary: result.report?.summary, unresolved: result.unresolved, cards });
  });

  read('shopping_list', {
    title: 'Shopping list',
    description: 'Cards your decks need that you don\'t own, with prices. Leave deck_ids out for every deck.',
    inputSchema: { deck_ids: z.array(z.number().int()).optional() },
  }, async (a) => text(await api.get('/api/shopping', { deckIds: a.deck_ids })));

  // ── Collection ──
  read('search_collection', {
    title: 'Search the collection',
    description: 'Your collection a page at a time, with filters.',
    inputSchema: {
      name: z.string().optional(),
      type: z.string().optional(),
      colors: z.array(z.string()).optional(),
      sets: z.array(z.string()).optional(),
      finish: z.enum(['all', 'nonfoil', 'foil']).default('all').describe('foil: foil or etched.'),
      availability: z.enum(['all', 'free', 'in-decks']).default('all').describe('free: copies no deck uses.'),
      sort: z.string().default('name').describe('name, value, quantity, recent…'),
      page: z.number().int().min(1).default(1),
      limit: limit(50, 200),
    },
  }, async (a) => text(await api.get('/api/inventory', {
    name: a.name, type: a.type, colors: a.colors, sets: a.sets, finish: a.finish,
    availability: AVAILABILITY[a.availability], sort: a.sort, page: a.page, limit: a.limit,
  })));

  read('find_card', {
    title: 'Find my copies of a card',
    description: 'Every stack of a card you own: where it is (box/binder), finish, condition and which deck holds it.',
    inputSchema: { card_id: z.number().int().optional(), card_name: z.string().optional() },
  }, async (a) => {
    const id = await resolveCardId(api, a);
    const [stacks, usage] = await Promise.all([
      api.get(`/api/copies/cards/${id}/stacks`),
      api.get(`/api/cards/${id}/ownership-usage`).catch(() => null),
    ]);
    const note = stacks.settings?.trackLocations ? undefined : LOCATIONS_OFF;
    return text({ card_id: id, ...(note ? { note } : {}), stacks: stacks.stacks, decks: usage?.deckUsage || usage?.decks });
  });

  read('list_locations', {
    title: 'List storage locations',
    description: 'Your boxes and binders with how many cards each holds.',
    inputSchema: {},
  }, async () => {
    const settings = await copySettings(api);
    if (!settings.trackLocations) return text(LOCATIONS_OFF);
    return text(await api.get('/api/copies/locations'));
  });

  read('location_contents', {
    title: 'What is in a location',
    description: 'The cards in one box or binder (or unsorted cards), a page at a time.',
    inputSchema: {
      location_id: z.number().int().nullable().describe('A location id from list_locations, or null for unsorted cards.'),
      offset,
      limit: limit(100, 500),
    },
  }, async (a) => {
    const index = await api.get('/api/inventory/index');
    if (!index.copySettings?.trackLocations) return text(LOCATIONS_OFF);
    const want = a.location_id ?? null;
    const rows = [];
    for (const card of index.cards || []) {
      for (const [printingId, setCode, number, , finish, , price, , stacks = []] of card.printings || []) {
        for (const [stackId, qty, condition, language, locationId] of stacks) {
          if ((locationId ?? null) !== want) continue;
          rows.push({ card: card.name, card_id: card.card_id, printing_id: printingId, set: setCode, number, finish, quantity: qty, condition, language, price, stack_id: stackId });
        }
      }
    }
    rows.sort((x, y) => String(x.card).localeCompare(String(y.card)));
    const location = (index.locations || []).find((l) => l.id === want);
    return text({ location: location ? pick(location, ['id', 'name', 'kind']) : (want == null ? 'unsorted' : `location ${want}`), copies: rows.reduce((n, r) => n + r.quantity, 0), ...page(rows, a) });
  });

  read('pull_list', {
    title: 'Pull list for a deck',
    description: 'Where to find each card to build a deck: location, stack, how many.',
    inputSchema: { deck_id: z.number().int() },
  }, async (a) => text(await api.get(`/api/copies/decks/${a.deck_id}/pull-list`)));

  read('put_away_list', {
    title: 'Put-away list for a deck',
    description: 'Where each card goes back when taking a deck apart.',
    inputSchema: { deck_id: z.number().int() },
  }, async (a) => text(await api.get(`/api/copies/decks/${a.deck_id}/put-away`)));

  // ── Every other endpoint ──
  read('list_api_endpoints', {
    title: 'List API endpoints',
    description: 'Every Deck Lotus API endpoint this token can call with call_api, with what each does. Filter by text.',
    inputSchema: { filter: z.string().optional().describe('Only endpoints whose path or description contains this.') },
  }, async (a) => {
    const f = String(a.filter || '').toLowerCase();
    const list = EXPOSED
      .filter((e) => full || e.access === 'read')
      .filter((e) => !f || `${e.path} ${e.description}`.toLowerCase().includes(f))
      .map((e) => `${e.method} ${e.path}${e.access === 'full' ? ' [write]' : ''} — ${e.description}`);
    return text(`${list.length} endpoint(s). Call them with call_api.\n\n${list.join('\n')}`);
  });

  server.registerTool('call_api', {
    title: 'Call any Deck Lotus API endpoint',
    description: describeDryRun('Call an endpoint from list_api_endpoints directly, for anything the other tools don\'t cover. '
      + 'Changes (POST/PUT/PATCH/DELETE that write) default to dry_run and need dry_run: false to run; deleting, and replacing the whole collection, also need confirm: true.', preview),
    inputSchema: {
      method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']),
      path: z.string().describe('e.g. /api/decks/12/stats. Fill in every :param.'),
      query: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
      body: z.record(z.string(), z.any()).optional().describe('JSON body for POST/PUT/PATCH.'),
      dry_run: dryRun,
      confirm: z.boolean().default(false).describe('Must be true to delete or replace data.'),
    },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
  }, safe(async (a) => {
    const path = assertSafePath(a.path);
    const reason = exclusionReason(a.method, path);
    if (reason) throw new Error(`${a.method} ${path} is not available through MCP: ${reason}`);
    const route = matchRoute(a.method, path);
    if (!route) throw new Error(`${a.method} ${path} is not a known endpoint. Use list_api_endpoints.`);
    if (route.access === 'full' && !full) throw new Error('That endpoint changes data, and this MCP token is read-only.');
    const writes = route.access === 'full';
    const destructive = a.method === 'DELETE' || (/\/commit$/.test(route.path) && a.body?.mode === 'replace');
    if (writes && a.dry_run) {
      return text({ dry_run: true, would_call: `${a.method} ${path}`, endpoint: route.description, query: a.query, body: a.body,
        next: `Call again with dry_run: false${destructive ? ' and confirm: true' : ''} to do it.` });
    }
    if (destructive && !a.confirm) throw new Error('This deletes or replaces data. Call again with confirm: true once the user has agreed.');
    return text(await api.request(a.method, path, { query: a.query, body: a.body }));
  }));

  // ── Writes ──
  write('create_deck', {
    title: 'Create a deck',
    description: 'Create a deck: empty, from a pasted list, or from an Archidekt/Moxfield/MTGGoldfish/TappedOut URL. dry_run (default) shows what would be imported.',
    inputSchema: {
      name: z.string().optional().describe('Required for an empty deck; taken from the source otherwise.'),
      format: z.string().optional().describe('commander, modern, standard, pauper, cube…'),
      description: z.string().optional(),
      source: z.string().optional().describe('A decklist or a deck URL. Leave out for an empty deck.'),
      dry_run: dryRun,
    },
  }, async (a) => {
    if (!a.source) {
      if (!a.name) throw new Error('name is required for an empty deck.');
      if (a.dry_run) return text({ dry_run: true, would_create: { name: a.name, format: a.format || '', description: a.description || '' }, next: 'Call again with dry_run: false.' });
      return text(await api.post('/api/decks', { name: a.name, format: a.format, description: a.description }));
    }
    if (a.dry_run) {
      const preview = await api.post('/api/import/deck/resolve', { source: a.source });
      return text({
        dry_run: true, name: a.name || preview.name, format: a.format ?? preview.format, cards: (preview.cards || []).length,
        missing: preview.missing, warnings: preview.warnings, list: (preview.cards || []).map((c) => `${c.quantity} ${c.name}${c.boardType && c.boardType !== 'mainboard' ? ` [${c.boardType}]` : ''}${c.isCommander ? ' [commander]' : ''}`),
        next: 'Call again with dry_run: false to create it.',
      });
    }
    const result = await api.post('/api/import/deck', { source: a.source, name: a.name, format: a.format });
    return text({ deck_id: result.deck?.id, name: result.deck?.name, imported: result.imported, not_found: result.notFound, missing: result.missing, warnings: result.warnings });
  });

  const change = z.object({
    action: z.enum(['add', 'remove', 'set_quantity', 'move', 'set_commander', 'set_printing']),
    card_name: z.string().optional().describe('The card (for add), or which row to change.'),
    row_id: z.number().int().optional().describe('The deck row id from get_deck; more exact than card_name.'),
    printing_id: z.number().int().optional(),
    set_code: z.string().optional().describe('Pick the printing from this set (add, set_printing).'),
    collector_number: z.string().optional(),
    quantity: z.number().int().min(0).optional().describe('add: how many (default 1). remove: how many to take out (default all). set_quantity: the new count.'),
    board: z.enum(BOARDS).optional().describe('add: which board (default mainboard). move: the target board. Also narrows card_name to one board.'),
    commander: z.boolean().optional().describe('set_commander: true to make it a commander, false to unset.'),
  });

  write('edit_deck', {
    title: 'Edit a deck',
    description: 'Add, remove, re-count, move between boards, set commander or change printing, several changes at once. '
      + 'dry_run (default) lists exactly what would change. Applying saves a deck version first, so it can be undone from the deck\'s History.',
    inputSchema: {
      deck_id: z.number().int(),
      changes: z.array(change).min(1).max(100),
      dry_run: dryRun,
    },
  }, async (a) => {
    const { deck } = await api.get(`/api/decks/${a.deck_id}`);
    const rows = deck.cards || [];
    const findRow = (c) => {
      if (c.row_id) {
        const row = rows.find((r) => r.deck_card_id === c.row_id);
        if (!row) throw new Error(`Deck ${deck.id} has no row ${c.row_id}.`);
        return row;
      }
      const name = String(c.card_name || '').toLowerCase();
      if (!name) throw new Error(`${c.action} needs row_id or card_name.`);
      const hits = rows.filter((r) => r.name?.toLowerCase() === name && (!c.board || r.board_type === c.board || c.action === 'move'));
      if (!hits.length) throw new Error(`"${c.card_name}" is not in ${deck.name}${c.board && c.action !== 'move' ? ` (${c.board})` : ''}.`);
      if (hits.length > 1) throw new Error(`"${c.card_name}" is in ${deck.name} more than once (rows ${hits.map((h) => h.deck_card_id).join(', ')}). Use row_id.`);
      return hits[0];
    };

    const plan = [];
    for (const c of a.changes) {
      if (c.action === 'add') {
        const { printingId, label } = await resolvePrintingId(api, c);
        const qty = c.quantity ?? 1;
        if (qty < 1) throw new Error('add needs quantity 1 or more.');
        plan.push({ say: `add ${qty} ${label} to ${c.board || 'mainboard'}${c.commander ? ' as commander' : ''}`, method: 'POST', path: `/api/decks/${deck.id}/cards`, body: { printingId, quantity: qty, boardType: c.board || 'mainboard', isCommander: !!c.commander } });
        continue;
      }
      const row = findRow(c);
      const where = `${printingLabel(row)} [row ${row.deck_card_id}, ${row.board_type}]`;
      const rowPath = `/api/decks/${deck.id}/cards/${row.deck_card_id}`;
      if (c.action === 'remove' || (c.action === 'set_quantity' && c.quantity === 0)) {
        const take = c.action === 'remove' && c.quantity ? Math.min(c.quantity, row.quantity) : row.quantity;
        if (take >= row.quantity) plan.push({ say: `remove ${where} (all ${row.quantity})`, method: 'DELETE', path: rowPath });
        else plan.push({ say: `remove ${take} of ${row.quantity} ${where}`, method: 'PUT', path: rowPath, body: { quantity: row.quantity - take } });
      } else if (c.action === 'set_quantity') {
        if (c.quantity == null) throw new Error('set_quantity needs quantity.');
        plan.push({ say: `set ${where} from ${row.quantity} to ${c.quantity}`, method: 'PUT', path: rowPath, body: { quantity: c.quantity } });
      } else if (c.action === 'move') {
        if (!c.board) throw new Error('move needs board.');
        plan.push({ say: `move ${where} to ${c.board}`, method: 'PUT', path: rowPath, body: { boardType: c.board } });
      } else if (c.action === 'set_commander') {
        const on = c.commander ?? true;
        plan.push({ say: `${on ? 'make' : 'unset'} ${where} ${on ? 'the' : 'as'} commander`, method: 'PUT', path: rowPath, body: { isCommander: on } });
      } else if (c.action === 'set_printing') {
        const { printingId, label } = await resolvePrintingId(api, { ...c, card_id: row.card_id, card_name: row.name });
        plan.push({ say: `change ${where} to ${label}`, method: 'PUT', path: rowPath, body: { printingId } });
      }
    }

    if (a.dry_run) {
      return text({ dry_run: true, deck: `${deck.name} (deck ${deck.id})`, changes: plan.map((p) => p.say), next: 'Call again with the same changes and dry_run: false to apply them.' });
    }
    // No version, no edit: it's the only way back
    let version;
    try {
      ({ version } = await api.post(`/api/decks/${deck.id}/versions`, { name: `Before an MCP edit (${plan.length} change${plan.length === 1 ? '' : 's'})` }));
    } catch (error) {
      throw new Error(`Nothing was changed: the version to go back to could not be saved first. ${error.message}`);
    }
    const done = [];
    for (const p of plan) {
      try {
        await api.request(p.method, p.path, { body: p.body });
        done.push(p.say);
      } catch (error) {
        return failure(new Error(`Stopped after ${done.length} of ${plan.length} changes: "${p.say}" failed: ${error.message}. `
          + `Restore version "${version.name}" in the deck's History to undo the rest.`));
      }
    }
    const { deck: after } = await api.get(`/api/decks/${deck.id}`);
    return text(`Applied ${done.length} change(s) to ${after.name}; saved version "${version.name}" first (restore it to undo):\n- ${done.join('\n- ')}\n\n${deckText(after)}`);
  });

  write('apply_mana_package', {
    title: 'Apply a mana base package',
    description: 'Swap a deck\'s lands for one of the mana base packages from deck_health (include_mana_packages). dry_run (default) shows the package. Applying saves a deck version first.',
    inputSchema: {
      deck_id: z.number().int(),
      tier: z.string().describe('The package tier id, as listed by deck_health with include_mana_packages.'),
      dry_run: dryRun,
    },
  }, async (a) => {
    const packages = await api.get(`/api/health/decks/${a.deck_id}/mana-packages`);
    if (!packages.applicable) throw new Error(packages.reason || 'Mana packages don\'t apply to this deck.');
    const pkg = (packages.packages || []).find((p) => p.tier === a.tier || p.id === a.tier);
    if (a.dry_run) {
      if (!pkg) throw new Error(`No package "${a.tier}". Tiers: ${(packages.tiers || []).map((t) => t.id).join(', ')}.`);
      return text({ dry_run: true, package: pkg, next: 'Call again with dry_run: false to apply it.' });
    }
    return text(await api.post(`/api/health/decks/${a.deck_id}/mana-packages/apply`, { tier: a.tier, signature: packages.signature }));
  });

  write('move_cards', {
    title: 'Move cards between locations',
    description: 'Move copies to a box or binder (or to unsorted). Give card names/ids to move every copy of those cards, or stack ids (from find_card) for exact copies. dry_run (default) lists what would move.',
    inputSchema: {
      location_id: z.number().int().nullable().describe('Target location id from list_locations, or null for unsorted.'),
      card_names: z.array(z.string()).optional(),
      card_ids: z.array(z.number().int()).optional(),
      stack_ids: z.array(z.number().int()).optional(),
      dry_run: dryRun,
    },
  }, async (a) => {
    const settings = await copySettings(api);
    if (!settings.trackLocations) throw new Error(LOCATIONS_OFF);
    const cardIds = [...(a.card_ids || [])];
    for (const name of a.card_names || []) cardIds.push(await resolveCardId(api, { card_name: name }));
    const stackIds = a.stack_ids || [];
    if (!cardIds.length && !stackIds.length) throw new Error('Give card_names, card_ids or stack_ids.');
    if (a.dry_run) {
      const preview = [];
      for (const id of cardIds) {
        const { stacks = [] } = await api.get(`/api/copies/cards/${id}/stacks`);
        for (const s of stacks) if ((s.location_id ?? null) !== (a.location_id ?? null)) preview.push(pick(s, ['id', 'name', 'card_name', 'set_code', 'finish', 'quantity', 'location_id', 'location_name']));
      }
      return text({ dry_run: true, to_location: a.location_id, stacks_by_card: preview, stack_ids: stackIds, next: 'Call again with dry_run: false to move them.' });
    }
    return text(await api.post('/api/copies/move', { cardIds, stackIds, locationId: a.location_id }));
  });

  write('add_price_watch', {
    title: 'Watch a card\'s price',
    description: 'Get told when a card drops to a price (or on every new low). dry_run (default) shows the watch.',
    inputSchema: {
      card_name: z.string(),
      max_price: z.number().positive().optional().describe(`Alert at or below this price (${currency}). Leave out for every new low.`),
      condition: z.string().optional().describe('nm, lp, mp…'),
      notes: z.string().optional(),
      dry_run: dryRun,
    },
  }, async (a) => {
    const body = { card_name: a.card_name, max_price: a.max_price, condition: a.condition, notes: a.notes };
    if (a.dry_run) return text({ dry_run: true, would_watch: body, next: 'Call again with dry_run: false to add it.' });
    return text(await api.post('/api/price-monitoring', body));
  });
}
