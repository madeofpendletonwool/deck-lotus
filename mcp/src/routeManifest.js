/**
 * Which API routes the MCP server can reach, and which it can't.
 *
 * EVERY route the API registers must be classified here: mcp/test/routeManifest.test.js reads
 * src/server.js and src/routes/*.js and fails when a route is missing (or listed but gone). So
 * when you add an endpoint, decide here whether assistants should have it:
 *
 *   'read'             any MCP token. GETs, plus the POSTs that only look things up; those must
 *                      also be in MCP_READ_ONLY_POSTS (shared/mcp.js).
 *   'full'             only a Full access MCP token: anything that changes data.
 *   { exclude: why }   never reachable through MCP.
 *
 * Whole areas that are never exposed are in EXCLUDED_PREFIXES; new routes under them are covered.
 * The description is what the assistant reads in list_api_endpoints, so say what it does and
 * which query or body fields matter.
 */

export const EXCLUDED_PREFIXES = [
  { prefix: '/api/admin/', reason: 'Admin routes (users, settings, sync, backup and restore) are never exposed through MCP.' },
  { prefix: '/api/auth/', reason: 'Accounts, sign-in and API keys stay in the app.' },
  { prefix: '/api/mcp/', reason: 'The MCP token is managed in the app; the internal routes are for the sidecar itself.' },
  { prefix: '/api/price-history/admin/', reason: 'Admin only.' },
  { prefix: '/api/live/', reason: 'The public tournament page, for players with its link.' },
  { prefix: '/api/phase/', reason: 'Phase is set up and played from the app, and its links are private.' },
];

const R = 'read';
const F = 'full';
const X = (reason) => ({ exclude: reason });

/** [route, access, description] */
export const ROUTES = [
  // ── Cards ──
  ['GET /api/cards/browse', R, 'Browse cards with filters. ?name, type, colors=W,U, subtypes, sets, rarities, cmcMin, cmcMax, onlyOwned=true, sort, page, limit (max 200).'],
  ['GET /api/cards/search', R, 'Search cards by name (autocomplete). ?q= (2+ chars), limit (max 100), type.'],
  ['GET /api/cards/random', R, 'Random cards. ?count='],
  ['GET /api/cards/stats', R, 'How many cards, printings and sets the database holds.'],
  ['GET /api/cards/subtypes', R, 'Every creature/land/etc. subtype, for searching.'],
  ['GET /api/cards/commanders/popular', R, 'The most played commanders. ?limit= (max 36)'],
  ['POST /api/cards/commander-art', R, 'Colors and art for commanders by name. { names: [] } (up to 40)'],
  ['GET /api/cards/variant/:kind', R, 'Every Planechase plane or Archenemy scheme. kind = planes|schemes'],
  ['GET /api/cards/:id', R, 'A card with oracle text, every printing and its prices.'],
  ['GET /api/cards/:id/printings', R, 'Every printing of a card.'],
  ['POST /api/cards/resolve', R, 'Card data and prices for names or a pasted list. { names: [] } or { text }.'],
  ['GET /api/cards/name/:name', R, 'A card by exact name.'],
  ['GET /api/cards/printing/:uuid', R, 'One printing by MTGJSON uuid.'],
  ['POST /api/cards/:id/owned', F, 'Set owned quantities for a card.'],
  ['GET /api/cards/owned/all', R, 'Every owned card id and quantity.'],
  ['GET /api/cards/:id/owned', R, 'How many of a card you own, by printing.'],
  ['GET /api/cards/:id/ownership-usage', R, 'Owned copies of a card and which decks use them.'],
  ['POST /api/cards/printings/:printingId/quantity', F, 'Set owned quantity of one printing. { quantity, finish }'],

  // ── Decks ──
  ['GET /api/decks', R, 'Your decks and cubes with counts, prices and brackets.'],
  ['GET /api/decks/collection-summary', R, 'Per deck: how much of it you own.'],
  ['POST /api/decks', F, 'Create an empty deck. { name, format, description }'],
  ['GET /api/decks/:id', R, 'A deck with every card row (row id, board, printing, ownership).'],
  ['PUT /api/decks/:id', F, 'Change a deck\'s name, format, description or settings. settings.exactPrintings: true counts only the exact printing and finish as owned.'],
  ['DELETE /api/decks/:id', F, 'Delete a deck.'],
  ['GET /api/decks/:id/stats', R, 'Mana curve, colors and type counts.'],
  ['GET /api/decks/:id/price', R, 'What the deck costs, total and per card.'],
  ['POST /api/decks/:id/cards', F, 'Add a printing. { printingId, quantity, boardType: mainboard|sideboard|maybeboard, isCommander }'],
  ['PUT /api/decks/:id/cards/:cardId', F, 'Change a deck row (cardId = row id): { quantity, foilQuantity, boardType, printingId, isCommander, tags, notes }'],
  ['DELETE /api/decks/:id/cards/:cardId', F, 'Remove a deck row (cardId = row id).'],
  ['POST /api/decks/import', F, 'Create a deck from pasted text. { name, format, deckList }'],
  ['POST /api/decks/:id/import', F, 'Add a pasted list (or a deck link) to an existing deck. { source, boardType?: mainboard|sideboard|maybeboard for every card, ownershipMode?: default|owned|proxy }'],
  ['POST /api/decks/:id/share', F, 'Create or get the deck\'s public share link.'],
  ['DELETE /api/decks/:id/share', F, 'Turn the share link off.'],
  ['GET /api/decks/share/:token', R, 'A shared deck by its share token.'],
  ['GET /api/decks/share/:token/export/text', R, 'A shared deck as plain text.'],
  ['POST /api/decks/share/:token/import', F, 'Copy a shared deck into your decks.'],
  ['GET /api/decks/:id/versions', R, 'Saved versions of a deck, newest first.'],
  ['POST /api/decks/:id/versions', F, 'Save the deck as a version. { name }'],
  ['DELETE /api/decks/:id/versions/:versionId', F, 'Delete a saved version.'],
  ['GET /api/decks/:id/events', R, 'Cube events with seats and matches.'],
  ['POST /api/decks/:id/events', F, 'Create a cube event.'],
  ['PUT /api/decks/:id/events/:eventId', F, 'Change a cube event.'],
  ['DELETE /api/decks/:id/events/:eventId', F, 'Delete a cube event.'],
  ['POST /api/decks/:id/events/:eventId/seats', F, 'Add a seat to an event.'],
  ['PUT /api/decks/:id/events/:eventId/seats/:seatId', F, 'Change a seat.'],
  ['DELETE /api/decks/:id/events/:eventId/seats/:seatId', F, 'Remove a seat.'],
  ['POST /api/decks/:id/events/:eventId/rounds', F, 'Pair the next Swiss round.'],
  ['DELETE /api/decks/:id/events/:eventId/rounds/:round', F, 'Remove a round.'],
  ['POST /api/decks/:id/events/:eventId/matches', F, 'Add a match.'],
  ['PUT /api/decks/:id/events/:eventId/matches/:matchId', F, 'Record a match result.'],
  ['DELETE /api/decks/:id/events/:eventId/matches/:matchId', F, 'Delete a match.'],
  ['POST /api/decks/:id/events/:eventId/photos', X('Takes a raw image upload.')],
  ['GET /api/decks/:id/events/:eventId/photos/:photoId', X('Returns an image file, not JSON.')],
  ['PUT /api/decks/:id/events/:eventId/photos/:photoId', F, 'Assign a photo to a seat. { seat_id }'],
  ['DELETE /api/decks/:id/events/:eventId/photos/:photoId', F, 'Delete an event photo.'],
  ['POST /api/decks/:id/cards/bulk', F, 'Change many rows: { ids, addTags, removeTags, colorCategory, boardType, foil, remove }'],
  ['GET /api/decks/share/:token/collection', R, 'A shared deck against your collection.'],
  ['GET /api/decks/:id/cards/:deckCardId/owned', R, 'Which owned copies a deck row uses.'],
  ['PUT /api/decks/:id/cards/:deckCardId/owned', F, 'Pick the owned copies a deck row uses.'],
  ['PUT /api/decks/:id/cards/:deckCardId/proxy', F, 'Mark a deck row as proxied or not.'],
  ['POST /api/decks/:id/proxies', F, 'Mark missing cards as proxies.'],
  ['POST /api/decks/:id/ownership', F, 'Mark a whole deck as owned (adds missing copies to the collection) or as proxies. { as: owned|proxy, replace: true to change cards already set }'],
  ['POST /api/decks/:id/claim-free', F, 'Give the deck any owned copies no other deck uses.'],
  ['GET /api/decks/:id/collection', R, 'The deck against your collection: owned, free, in other decks, missing.'],
  ['GET /api/decks/:id/collection/binder', R, 'Where each card of the deck is in your binders and boxes.'],
  ['GET /api/decks/:id/history', R, 'Every change made to the deck.'],
  ['GET /api/decks/:id/legality', R, 'Legality in every format.'],
  ['GET /api/decks/:id/tokens', R, 'Tokens the deck makes.'],
  ['GET /api/decks/:id/legality/:format', R, 'Legality in one format, with the reasons.'],
  ['GET /api/decks/:id/optimize-printings', R, 'Cheaper or owned printings for the deck.'],
  ['GET /api/decks/:id/optimize-printings/sets', R, 'Sets the deck could be rebuilt from.'],
  ['POST /api/decks/:id/optimize-printings/analyze-set', R, 'How much of the deck one set covers. { setCode, onlyUnowned }'],
  ['POST /api/decks/:id/optimize-printings/apply', F, 'Switch deck rows to the chosen printings.'],

  // ── Deck versions and play log ──
  ['GET /api/decks/:id/versions/compare', R, 'Compare two versions. ?from=&to='],
  ['PUT /api/decks/:id/versions/:versionId', F, 'Rename a version.'],
  ['POST /api/decks/:id/versions/:versionId/restore', F, 'Restore the deck to a version (the current list is saved first).'],
  ['GET /api/decks/:id/games', R, 'Games logged with a deck.'],
  ['GET /api/decks/:id/games/:gameId', R, 'One logged game with its details.'],
  ['POST /api/decks/:id/games', F, 'Log a game.'],
  ['PUT /api/decks/:id/games/:gameId', F, 'Change a logged game.'],
  ['DELETE /api/decks/:id/games/:gameId', F, 'Delete a logged game.'],
  ['GET /api/play/games', R, 'Every logged game.'],
  ['GET /api/tournaments', R, 'Your standalone tournaments and those you help with (role: owner|co|judge), Swiss, single elimination or a team draft (cube nights are under /api/decks/:id/events).'],
  ['GET /api/tournaments/matches', R, 'Your own tournament matches, where your account is linked to a player: opponent, score, round, place, deck, and your record.'],
  ['PUT /api/tournaments/matches/:key/deck', F, 'Note which of your decks you played. { deckId } or null. key: from GET /api/tournaments/matches'],
  ['DELETE /api/tournaments/matches/:key', F, 'Take a tournament out of your match history.'],
  ['GET /api/tournaments/:id/activity', R, 'Who changed what in a tournament you run or help with, newest first. ?before=<id>'],
  ['GET /api/tournaments/:id', R, 'One tournament: players in seat order, matches by round, settings. A team draft also has teams: [{ id, name, seats }]; the first two are pod 1, the next two pod 2, and the last player listed in a seat holds it.'],
  ['POST /api/tournaments', F, 'Create a tournament. { data: { name, players: [{ id, name }], format?: swiss|single|team, rounds?, timerMinutes?, topCut? } }'],
  ['POST /api/tournaments/:id/ops', F, 'Change a tournament while others use it. { ops: [{ type, ...fields }] }. Types: add { players: [{ name }], losses?, bye?: { round, player } } (also after the start: losses false forgives missed rounds, bye plays a player who has one), remove { player }, order { players: [ids] }, rename { player, name }, settings { name?, timerMinutes?, topCut?, untimed?, format?, rounds?, acrossTable? }, round { round: number to start, extra? }, playoff { round: the last Swiss round, size: 2|4|8|16, untimed? }, undo { round }, result { round, a, b, score: [a wins, b wins, draws] | null } (a, b: player ids; no draws in a bracket, whose next matches appear by themselves), drop { player, dropped }, clock { action: start|pause|reset|adjust, ms? }, finish { round }, reopen. For a team draft (3 against 3, format team), before the start: teams { teams: [{ id, name, seats: [[player id], [player id], [player id]] }] } for all of them in order, seat { player, team: id|null, swap?: player to change places with }, team { team: id, name }; round 1 starts all three rounds at once; then sub { player, by: { name } } for a substitute, or by: { id } of who had the seat before to undo it, and drop gives the opponents the matches left. It takes no late players, playoff or extra rounds. Each result has an error when it was refused.'],
  ['PUT /api/tournaments/:id', F, 'Replace a tournament. { data, rev }: send the whole data and the rev you read; 409 if it changed since. Prefer /ops for single changes.'],
  ['DELETE /api/tournaments/:id', F, 'Delete a tournament.'],
  ['PUT /api/tournaments/:id/cube', F, "The cube a tournament is played with. { cube: { deckId: one of your cubes } | { name } | null, feeds?: false to keep its results out of that cube's Events }"],
  ['GET /api/events', R, 'Your tournament events and those you help with: several drafts with one list of players (records of cube nights are under /api/decks/:id/events).'],
  ['GET /api/events/:id', R, 'One event: players, cubes, and each draft as in GET /api/tournaments/:id, with who: { player id in the draft: id on the event list }, startsAt (ms) and counts (in the overall standings).'],
  ['GET /api/events/:id/activity', R, 'Who changed what in an event and its drafts, newest first. ?before=<id>'],
  ['POST /api/events', F, 'Create an event. { name }'],
  ['PUT /api/events/:id', F, 'Rename an event. { name }'],
  ['DELETE /api/events/:id', F, 'Delete an event and all its drafts. ?drafts=keep makes the drafts single tournaments again instead.'],
  ['POST /api/events/:id/players', F, 'Put players on the list. { names: [] }'],
  ['PUT /api/events/:id/players/:player', F, 'Rename a player in every draft, or mark that they went home, which drops them from drafts being played. { name?, gone? }'],
  ['DELETE /api/events/:id/players/:player', F, 'Take a player off the list. Not once a draft they are in has started.'],
  ['POST /api/events/:id/players/:player/merge', F, 'The same person is listed twice: { into: the other id } takes over their drafts.'],
  ['POST /api/events/:id/drafts', F, 'Add a draft. { name, format?: swiss|single|team, people?: [ids from the list, in seat order], like?: a draft id to copy settings from, startsAt?: ms, counts?, cube?: { id: from the list } | { deckId } | { name }, feeds? }. Then run it with POST /api/tournaments/:id/ops.'],
  ['PUT /api/events/:id/drafts/:draft', F, 'Any of { name, startsAt, counts, cube, feeds } of a draft.'],
  ['POST /api/events/:id/drafts/:draft/in', F, 'Make one of your single tournaments a draft in your event, which lets the event helpers into it. { who: [{ player, person: id on the list | null for someone new, name? }] for every player }'],
  ['POST /api/events/:id/drafts/:draft/out', F, 'Make a draft a single tournament again. { forget?: true takes players who are in no other draft off the list }'],
  ['POST /api/events/:id/votes', F, 'Let players rank the cubes for a time slot. { cubes: [{ cube: { id: from the list } | { deckId } | { name }, tables?: at most, seats?: per table at most }], name?, startsAt?: ms, settings?: { format: swiss|single, timerMinutes, counts, feeds }, self?: players may add their own name, open?: start voting now, everyone?: sign up the whole list }'],
  ['PUT /api/events/:id/votes/:vote', F, 'Any of { name, startsAt, cubes, settings, self, state: open|closed } of a cube vote. Closing it suggests pods.'],
  ['DELETE /api/events/:id/votes/:vote', F, 'Delete a cube vote. Drafts made from it stay.'],
  ['POST /api/events/:id/votes/:vote/people', F, 'Sign players up for a cube vote. { people?: [ids from the list], names?: [new names] }'],
  ['PUT /api/events/:id/votes/:vote/people/:player', F, 'Enter or correct what a player wants. { playing?, ranks?: [cube ids, best first], avoids?: [cube ids] }'],
  ['POST /api/events/:id/votes/:vote/pods', F, 'Change the pods before they are published. { rev: podsRev from the event, type: suggest | move { person, from, to } | swap { a, b, podA, podB } | lock { pod, on } | keep { person, on } | add { cube, fill? } | remove { pod, fill? } | cube { pod, cube } | fit | undo }'],
  ['POST /api/events/:id/votes/:vote/publish', F, 'Make a draft of every pod and show players their pod and seat. { rev: podsRev }'],
  ['DELETE /api/events/:id/votes/:vote/publish', F, 'Take published pods back, while none has started.'],
  ['POST /api/events/:id/votes/:vote/seat', F, 'Move a signed-up player to another published pod that has not started. { person, to: draft id | null to take them out }'],
  ['POST /api/events/:id/votes/:vote/start', F, 'Start round 1 in all published pods. { drafts?: [ids] for only these }'],
  ['GET /api/events/:id/share', X('The public link is a credential: it is managed in the app.')],
  ['PUT /api/events/:id/share', X('Making an event public is up to a person, in the app.')],
  ['DELETE /api/events/:id/share/names/:player', X('Who may report as a player is up to a person, in the app.')],
  ['GET /api/events/:id/people', X('Who else has access is up to a person, in the app.')],
  ['POST /api/events/:id/people', X('Who else has access is up to a person, in the app.')],
  ['PUT /api/events/:id/people/:person', X('Who else has access is up to a person, in the app.')],
  ['DELETE /api/events/:id/people/:person', X('Who else has access is up to a person, in the app.')],
  ['DELETE /api/events/:id/people/me', X('Who else has access is up to a person, in the app.')],
  ['GET /api/tournaments/:id/share', X('The public link is a credential: it is managed in the app.')],
  ['PUT /api/tournaments/:id/share', X('Making a tournament public is up to a person, in the app.')],
  ['DELETE /api/tournaments/:id/share/names/:player', X('Who may report as a player is up to a person, in the app.')],
  ['GET /api/tournaments/:id/people', X('Who else has access is up to a person, in the app.')],
  ['POST /api/tournaments/:id/people', X('Who else has access is up to a person, in the app.')],
  ['PUT /api/tournaments/:id/people/:person', X('Who else has access is up to a person, in the app.')],
  ['DELETE /api/tournaments/:id/people/:person', X('Who else has access is up to a person, in the app.')],
  ['DELETE /api/tournaments/:id/people/me', X('Who else has access is up to a person, in the app.')],
  ['GET /api/tournaments/invitations', X('Invitations are answered in the app.')],
  ['POST /api/tournaments/invitations/:id', X('Invitations are answered in the app.')],
  ['GET /api/tournaments/link/:token', X('Players link their account themselves, on the public page.')],
  ['PUT /api/tournaments/link/:token', X('Players link their account themselves, on the public page.')],
  ['DELETE /api/tournaments/link/:token', X('Players link their account themselves, on the public page.')],
  ['GET /api/play/suggest', R, 'Which deck to play next.'],

  // ── Sets ──
  ['GET /api/sets', R, 'Every set.'],
  ['GET /api/sets/search', R, 'Search sets. ?q='],
  ['GET /api/sets/:code', R, 'One set.'],
  ['GET /api/sets/:code/cards', R, 'The cards of a set.'],

  // ── Collection ──
  ['GET /api/shopping', R, 'Cards your decks need that you don\'t own, with prices. ?deckIds=1,2 (all decks if left out).'],
  ['GET /api/inventory', R, 'Collection, a page at a time. ?name, colors, type, sets, finish, availability, sort, page, limit.'],
  ['GET /api/inventory/index', R, 'The whole collection in one compact response (large). ?cards=1,2 for some cards only.'],
  ['GET /api/inventory/stats', R, 'Collection totals: cards, copies, value.'],
  ['GET /api/inventory/contested', R, 'Cards more decks want than you own.'],
  ['GET /api/inventory/search', R, 'Search the collection by name. ?q='],
  ['GET /api/inventory/sets', R, 'Sets in your collection.'],
  ['POST /api/inventory/bulk-add', F, 'Add copies. { items: [{ cardName, setCode?, quantity, finish } | { printingId, quantity }] }'],
  ['POST /api/inventory/quick-add', F, 'Set how many of one printing and finish you own. { printingId, quantity, finish }'],
  ['POST /api/inventory/scans', F, 'Add a batch of scanned cards. { batchId, items: [{ scryfallId, finish, quantity }], deckId?, locationId? }'],

  // ── Copies and storage ──
  ['GET /api/copies/settings', R, 'Which copy features are on (condition, purchase price, locations).'],
  ['PUT /api/copies/settings', F, 'Turn copy features on or off.'],
  ['GET /api/copies/legacy-currency', R, 'Purchase and sale amounts with no currency recorded, and which one the user says they are in.'],
  ['PUT /api/copies/legacy-currency', F, 'Say which currency those amounts are in. { currency: USD | EUR }'],
  ['GET /api/copies/locations', R, 'Storage locations (boxes, binders) with card counts.'],
  ['POST /api/copies/locations', F, 'Create a location. { name, kind }'],
  ['PUT /api/copies/locations/order', F, 'Reorder locations. { ids }'],
  ['PUT /api/copies/locations/:id', F, 'Rename or change a location.'],
  ['DELETE /api/copies/locations/:id', F, 'Delete a location. ?moveTo= another location id.'],
  ['GET /api/copies/cards/:cardId/stacks', R, 'Every stack of a card you own: location, finish, condition, claiming deck.'],
  ['PATCH /api/copies/stacks/:id', F, 'Change a stack (condition, language, price, location, quantity split).'],
  ['POST /api/copies/stacks/merge', F, 'Merge stacks. { ids }'],
  ['POST /api/copies/move', F, 'Move copies to a location. { cardIds?, stackIds?, locationId (null = unsorted) }'],
  ['GET /api/copies/decks/:deckId/pull-list', R, 'Where to find each card to build a deck.'],
  ['GET /api/copies/decks/:deckId/put-away', R, 'Where to put each card back when taking a deck apart.'],
  ['GET /api/copies/report', R, 'Cost basis and gain per card.'],
  ['GET /api/copies/bulk-sorting', R, 'Which copies are worth more than bulk. ?min='],

  // ── Price watches and history ──
  ['GET /api/price-monitoring/status', R, 'Whether price checks are set up.'],
  ['GET /api/price-monitoring', R, 'Your price watches with latest prices.'],
  ['POST /api/price-monitoring', F, 'Watch a card. { card_name, max_price?, condition?, rule_type?, pct_change?, window_days? }'],
  ['PUT /api/price-monitoring/:id', F, 'Change a watch.'],
  ['DELETE /api/price-monitoring/:id', F, 'Delete a watch.'],
  ['GET /api/price-monitoring/:id/history', R, 'Price checks recorded for a watch.'],
  ['POST /api/price-monitoring/check-now', X('Runs price checks for your own watches.')],
  ['GET /api/price-monitoring/schedule', R, 'The server\'s price check schedule.'],
  ['POST /api/price-monitoring/schedule', X('Changes the schedule for the whole server.')],
  ['GET /api/price-history/card/:cardId', R, 'Price history of a card.'],
  ['GET /api/price-history/collection', R, 'Collection value over time.'],
  ['GET /api/price-history/decks', R, 'Deck values over time.'],
  ['GET /api/price-history/deck/:deckId/trend', R, 'One deck\'s value trend.'],
  ['POST /api/price-history/signals', R, 'Buy signals for cards. { cardIds }'],
  ['GET /api/price-history/movers', R, 'Biggest price movers. ?window=7&by=cents|pct&format=&mine=1'],

  // ── Want list (purchase pipeline) ──
  ['GET /api/wants', R, 'Your want list. ?status=wanted|ordered|received'],
  ['POST /api/wants', F, 'Want a card or sealed product. { card_id? | sealed_uuid?, printing_id?, quantity?, target_price?, source?, status? }'],
  ['PATCH /api/wants/:id', F, 'Change a want\'s quantity, target price or notes.'],
  ['POST /api/wants/:id/transition', F, 'Move a want through the pipeline. { status: ordered|received|failed|wanted, printing_id?, finish?, quantity? }'],
  ['DELETE /api/wants/:id', F, 'Remove a want.'],

  // ── Shopping helpers ──
  ['GET /api/manapool/status', R, 'Whether the Mana Pool integration is set up.'],
  ['POST /api/manapool/optimize', F, 'Ask Mana Pool for the cheapest cart. { items: [{ name, quantity }] }'],
  ['POST /api/manapool/validate-deck', F, 'Check a decklist with Mana Pool. { decklist, format }'],
  ['POST /api/manapool/card-info', F, 'Card info from Mana Pool. { names }'],
  ['GET /api/cart-split/vendors', R, 'Your store settings for splitting a cart.'],
  ['PUT /api/cart-split/vendors', F, 'Change store settings.'],
  ['POST /api/cart-split/offers', R, 'Cheapest printing per card at each store. { cards: [{ card_id, qty }], finish }'],
  ['GET /api/new-cards', R, 'New cards that fit your decks. ?days='],
  ['GET /api/new-cards/summary', R, 'Count of new cards worth a look.'],
  ['GET /api/new-cards/settings', R, 'New-card watch settings.'],
  ['PUT /api/new-cards/settings', F, 'Change new-card watch settings.'],
  ['POST /api/new-cards/viewed', F, 'Mark new cards as seen.'],
  ['POST /api/new-cards/dismiss', F, 'Dismiss a suggested new card.'],
  ['POST /api/new-cards/mute', F, 'Mute suggestions for a deck or card.'],
  ['POST /api/new-cards/add', F, 'Add a suggested card to a deck.'],
  ['POST /api/new-cards/detect', F, 'Look for new cards now.'],

  // ── Formats, notifications ──
  ['GET /api/formats/canlander-points', R, 'Canadian Highlander points list.'],
  ['GET /api/notifications/events', R, 'Event types a notification channel can subscribe to.'],
  ['GET /api/notifications/channels', R, 'Your notification channels.'],
  ['POST /api/notifications/channels', F, 'Add a channel. { kind: ntfy|discord|webhook, name, config, event_types }'],
  ['PUT /api/notifications/channels/:id', F, 'Change a channel.'],
  ['DELETE /api/notifications/channels/:id', F, 'Delete a channel.'],
  ['POST /api/notifications/channels/:id/test', F, 'Send a test message.'],
  ['POST /api/notifications/channels/:id/rotate-secret', X('Returns a webhook signing secret; rotate it in the app.')],
  ['GET /api/notifications/channels/:id/deliveries', R, 'Recent deliveries of a channel.'],

  // ── Import ──
  ['GET /api/import/formats', R, 'Collection CSV formats the importer reads.'],
  ['POST /api/import/collection/preview', F, 'Start a collection CSV import. { text, fileName } → a job to poll.'],
  ['GET /api/import/collection/jobs/:id', R, 'Import job progress and summary.'],
  ['GET /api/import/collection/jobs/:id/rows', R, 'Rows of an import job.'],
  ['POST /api/import/collection/jobs/:id/commit', F, 'Write a previewed import. { mode: merge|replace, picks, exclude }. replace swaps out the whole collection.'],
  ['POST /api/import/deck/resolve', R, 'Read a deck from a URL (Archidekt, Moxfield, MTGGoldfish, TappedOut) or text without saving. { source }'],
  ['POST /api/import/deck', F, 'Create a deck from a URL or text. { source, name?, format?, ownershipMode?: default|owned|proxy, exactPrintings?: only the exact printing and finish counts as owned }'],
  ['GET /api/import/precons', R, 'Every official Commander precon, with the file name the other precon routes take.'],
  ['POST /api/import/precons/resolve', R, 'Read a Commander precon decklist without saving. { file }'],
  ['POST /api/import/precons/import', F, 'Create a deck from a Commander precon. { file, name?, format?, ownershipMode: default (claim free copies)|owned (add the cards to your collection)|proxy }'],

  // ── Deck intelligence, health and brackets ──
  ['GET /api/intel/features', R, 'Which deck intelligence features are on.'],
  ['PUT /api/intel/features/:feature', F, 'Turn a deck intelligence feature on or off.'],
  ['GET /api/intel/combos/status', R, 'Combo data status.'],
  ['POST /api/intel/combos/sync', F, 'Refresh combo data from Commander Spellbook.'],
  ['GET /api/intel/combos/collection', R, 'Combos you can assemble from your collection.'],
  ['GET /api/intel/decks/:id/combos', R, 'Combos in or near a deck. ?identity=&legal='],
  ['GET /api/intel/decks/:id/upgrades', R, 'Upgrade suggestions for a deck.'],
  ['POST /api/intel/build/analyze', R, 'A list against your collection: owned, free, in other decks, missing, cost. { text } | { commander }'],
  ['POST /api/intel/build/create', F, 'Create a deck from an analyzed list. { name, format, entries, missing: shop|proxy }'],
  ['GET /api/intel/buildable', R, 'Decks you could build mostly from cards you own.'],
  ['POST /api/intel/buildable/refresh', F, 'Recompute buildable decks.'],
  ['GET /api/health/decks', R, 'Health scores of every deck.'],
  ['GET /api/health/decks/:id', R, 'Deck health report: power level, mana base, roles, card evaluations. ?refresh=1'],
  ['GET /api/health/decks/:id/find', R, 'Cards that fill a role the deck is short on. ?role=&owned=all|owned|free&maxMv=&limit='],
  ['GET /api/health/decks/:id/cards/:cardId/related', R, 'Cards related to one in the deck.'],
  ['GET /api/health/decks/:id/mana-packages', R, 'Mana base packages for a deck.'],
  ['POST /api/health/decks/:id/mana-packages/apply', F, 'Apply a mana package (the deck is saved as a version first).'],
  ['GET /api/brackets/decks/:id', R, 'Commander bracket estimate with reasons.'],
  ['PUT /api/brackets/decks/:id', F, 'Pick a bracket by hand. { bracket: 1-5 | null }'],
  ['PUT /api/brackets/settings', F, 'Bracket settings. { spellbook }'],
  ['GET /api/brackets/settings', R, 'Bracket settings.'],
  ['GET /api/brackets/tags', R, 'Bracket card tag status.'],
  ['POST /api/brackets/tags/sync', F, 'Refresh bracket card tags.'],

  // ── Sealed ──
  ['GET /api/sealed/status', R, 'Sealed product data status.'],
  ['GET /api/sealed/sets', R, 'Sets with sealed products.'],
  ['GET /api/sealed/products', R, 'Sealed products. ?set=&q='],
  ['GET /api/sealed/products/:uuid', R, 'One sealed product and its contents.'],
  ['GET /api/sealed/owned', R, 'Sealed product you own.'],
  ['GET /api/sealed/summary', R, 'Value of your sealed product.'],
  ['PUT /api/sealed/settings', F, 'Sealed settings.'],
  ['POST /api/sealed/owned', F, 'Add sealed product you own.'],
  ['PUT /api/sealed/owned/:id', F, 'Change owned sealed product.'],
  ['DELETE /api/sealed/owned/:id', F, 'Remove owned sealed product.'],
  ['POST /api/sealed/owned/:id/preview', R, 'What opening a product would add.'],
  ['POST /api/sealed/owned/:id/open', F, 'Open a product into your collection.'],
  ['GET /api/sealed/openings', R, 'Products you opened.'],
  ['DELETE /api/sealed/openings/:id', F, 'Undo an opening.'],

  // ── Trades, loans and sales ──
  ['GET /api/exchange/settings', R, 'Trade and loan settings.'],
  ['PUT /api/exchange/settings', F, 'Change trade and loan settings.'],
  ['GET /api/exchange/loans', R, 'Cards lent and borrowed.'],
  ['GET /api/exchange/loans/summary', R, 'Loan totals.'],
  ['POST /api/exchange/loans', F, 'Record a loan.'],
  ['POST /api/exchange/loans/deck/:deckId', F, 'Lend a whole deck.'],
  ['POST /api/exchange/loans/deck/:deckId/return', F, 'Return a lent deck.'],
  ['POST /api/exchange/loans/:id/return', F, 'Return a loan.'],
  ['PATCH /api/exchange/loans/:id', F, 'Change a loan.'],
  ['DELETE /api/exchange/loans/:id', F, 'Delete a loan.'],
  ['GET /api/exchange/spares', R, 'Copies no deck needs (tradeable).'],
  ['POST /api/exchange/sales', F, 'Record a sale.'],
  ['GET /api/exchange/sales', R, 'Your sell list and sales.'],
  ['PATCH /api/exchange/sales/:id', F, 'Change a sale.'],
  ['DELETE /api/exchange/sales/:id', F, 'Delete a sale.'],
  ['GET /api/exchange/matches', R, 'Trade matches.'],
  ['POST /api/exchange/trades/evaluate', R, 'Value of trade items. { items, provider }'],
  ['POST /api/exchange/trades/resolve', R, 'Read pasted trade lines. { text, side }'],
  ['GET /api/exchange/owned', R, 'Search owned printings. ?q='],
  ['GET /api/exchange/trades', R, 'Your trades.'],
  ['POST /api/exchange/trades', F, 'Record a trade.'],
  ['GET /api/exchange/trades/:id', R, 'One trade.'],
  ['PATCH /api/exchange/trades/:id', F, 'Change a trade.'],
  ['DELETE /api/exchange/trades/:id', F, 'Delete a trade.'],
  ['POST /api/exchange/trades/:id/complete', F, 'Complete a trade (moves the cards).'],
  ['GET /api/exchange/sets', R, 'Set completion for every set.'],
  ['GET /api/exchange/sets/:code', R, 'Which cards of a set you own and miss.'],
  ['POST /api/exchange/sets/:code/shopping', F, 'Add a set\'s missing cards to shopping.'],
];

/** Route key → { method, path, access, description } for the routes MCP can call. */
export const EXPOSED = ROUTES
  .filter(([, access]) => typeof access === 'string')
  .map(([key, access, description]) => {
    const [method, path] = key.split(' ');
    return { method, path, access, description, pattern: new RegExp(`^${path.replace(/:\w+/g, '[^/]+')}$`) };
  });

/** The exposed route a request would hit, or null. Literal segments win over :params. */
export function matchRoute(method, path) {
  const clean = String(path || '').split('?')[0].replace(/\/+$/, '') || '/';
  const hits = EXPOSED.filter((r) => r.method === method && r.pattern.test(clean));
  if (!hits.length) return null;
  const literal = (r) => r.path.split('/').filter((s) => s && !s.startsWith(':')).length;
  return hits.sort((a, b) => literal(b) - literal(a))[0];
}

/** Why a route can't be called, or null when it can. */
export function exclusionReason(method, path) {
  const clean = String(path || '').split('?')[0];
  const prefixed = EXCLUDED_PREFIXES.find((p) => clean.startsWith(p.prefix));
  if (prefixed) return prefixed.reason;
  for (const [key, access] of ROUTES) {
    if (typeof access === 'string') continue;
    const [m, p] = key.split(' ');
    if (m === method && new RegExp(`^${p.replace(/:\w+/g, '[^/]+')}$`).test(clean)) return access.exclude;
  }
  return null;
}
