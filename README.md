<div align="center">
  <img src="assets/decklotus-icon.png" alt="Deck Lotus" width="220">

  <h1>Deck Lotus</h1>

  <p><strong>A self-hosted home for your Magic: The Gathering decks, cubes and collection.</strong><br>
  Build it, test it, see what you already own, and buy the rest for the least money.</p>

  <p>
    <a href="https://github.com/madeofpendletonwool/deck-lotus/actions/workflows/docker-publish.yml"><img alt="Docker build" src="https://img.shields.io/github/actions/workflow/status/madeofpendletonwool/deck-lotus/docker-publish.yml?label=docker&logo=docker&logoColor=white&style=flat-square"></a>
    <a href="https://github.com/madeofpendletonwool/deck-lotus/pkgs/container/deck-lotus"><img alt="ghcr.io" src="https://img.shields.io/badge/ghcr.io-deck--lotus-e8a838?style=flat-square&logo=github"></a>
    <a href="https://github.com/madeofpendletonwool/deck-lotus/releases/latest"><img alt="Release" src="https://img.shields.io/github/v/release/madeofpendletonwool/deck-lotus?style=flat-square&color=e8a838"></a>
    <img alt="Self-hosted" src="https://img.shields.io/badge/self--hosted-yes-2ea44f?style=flat-square">
    <img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue?style=flat-square">
    <a href="https://www.buymeacoffee.com/collinscoffee"><img alt="Buy me a coffee" src="https://img.shields.io/badge/buy%20me%20a%20coffee-support-ffdd00?style=flat-square&logo=buymeacoffee&logoColor=black"></a>
  </p>

  <p>
    <a href="#-quick-start"><strong>Quick start</strong></a> ·
    <a href="#-a-quick-tour">Tour</a> ·
    <a href="#-everything-it-does">All features</a> ·
    <a href="#-android-app">Android</a> ·
    <a href="#-configuration">Configuration</a> ·
    <a href="#updating">Updating</a> ·
    <a href="#-api">API</a> ·
    <a href="#-mcp-server">MCP</a>
  </p>

  <br>

  <img src="docs/screenshots/builder.png" alt="The Deck Lotus deck builder showing an Atraxa commander deck" width="100%">
</div>

<br>

## Why Deck Lotus?

Most deck builders stop at the list. Deck Lotus covers the rest: will the mana work, which cards are already in your binder, what the missing ones cost, and which seller is cheapest. You run it on your own server, and your collection and your playgroup's decks stay there.

<table>
  <tr>
    <td width="33%" valign="top">
      <h3>🛠️ Build</h3>
      Decks for 20+ formats with real legality checks, and cubes laid out the way CubeCobra users expect. Pick every printing, drag between boards, import from anywhere.
    </td>
    <td width="33%" valign="top">
      <h3>🧪 Test</h3>
      Frank Karsten-style mana base math, draw odds for any condition you can describe, and a goldfish playtester with mulligans, zones, tokens and undo. Cubes get draft bots.
    </td>
    <td width="33%" valign="top">
      <h3>💰 Own &amp; buy</h3>
      Track your collection, see which deck holds each copy, get a shopping list across all your decks, and let the Mana Pool optimizer find the cheapest cart. Price alerts go to your phone.
    </td>
  </tr>
</table>

<br>

## ✨ A quick tour

### Your decks and cubes, at a glance

Every deck and cube shows its art, format and current value.

<img src="docs/screenshots/decks.png" alt="My Decks page with deck tiles showing art, format, card count and price" width="100%">

### Know the mana works before you sleeve it

The **Analysis** tab works out, for every colored cost in the deck, the chance you'll have the right sources on the turn you want to cast it. It follows Frank Karsten's method: London mulligans, on the play or the draw, against a 90% target. Fetches, double-faced lands and Command Tower count for the colors they can really produce in your deck.

<img src="docs/screenshots/analysis.png" alt="Mana base analysis with per-color source counts, targets and a per-cost probability table" width="100%">

### Goldfish it in the browser

A playtester with London mulligans, untap and draw, tapping, counters, tokens, a graveyard, exile, a command zone with commander tax, scry, surveil, library search, a game log and undo. It also has keyboard shortcuts.

<img src="docs/screenshots/playtest.png" alt="Goldfish playtester on turn 5 with lands and artifacts on the battlefield and the commander in the command zone" width="100%">

### Build from what you own

The **Collection** view checks a deck against your binder. You see what you own, which copies another deck is using, and what the rest costs. One click puts free copies into the deck, or copies the missing cards as a list for TCGplayer or Mana Pool.

<img src="docs/screenshots/collection.png" alt="Collection view showing owned percentage, cost to finish, and a per-card status table" width="100%">

### Cubes

A cube is a deck with the Cube format, so pricing, printings, ownership and sharing all work on it. Lay it out in CubeCobra's color columns or as a visual spoiler, tag and recategorize cards in bulk, then check color balance and fixing for every color pair.

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/cube.png" alt="Cube table view with color columns grouped by mana value"></td>
    <td width="50%"><img src="docs/screenshots/cube-visual.jpg" alt="Cube visual spoiler view showing card images by color"></td>
  </tr>
  <tr>
    <td colspan="2"><img src="docs/screenshots/cube-analysis.png" alt="Cube analysis showing color balance, color pair fixing and mana curve by color"></td>
  </tr>
</table>

You can also open sample packs or a sealed pool, or draft against bots that pick by power and settle into colors. Any pool you end up with can be saved as a Limited deck.

### Every card, every printing

Browse the full card pool with color, type, set and rarity filters. The card detail view has prices for each printing, buy links, legality, rulings, languages, and which of your decks use the card.

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/browse.jpg" alt="Card browser grid with color and type filters"></td>
    <td width="50%"><img src="docs/screenshots/card-detail.png" alt="Card detail modal for Atraxa, Praetors' Voice with prices, printings and ownership"></td>
  </tr>
</table>

### Your collection, valued

The inventory tracks quantity per printing and finish and shows what the collection is worth. You can see which copies are in decks, which are free, and which cards are **contested**, meaning more than one deck wants your only copy. Search it with the same syntax as everywhere else: `t:creature c:g usd>=5 is:foil`.

<img src="docs/screenshots/inventory.jpg" alt="Inventory page with value summary, filter chips and a card grid" width="100%">

### Shop smarter

The shopping list combines every missing card from the decks you pick, grouped by set, color, type, rarity or price. Check cards off as you find them at your LGS, or send the whole list to the **Mana Pool cart optimizer**. It finds the cheapest mix of sellers with four strategies: lowest price, fewest packages, balanced, or gathered shipping only.

<img src="docs/screenshots/shopping.png" alt="Shopping list grouped by set with prices and found checkboxes" width="100%">

### Run the night, or the whole weekend

Pairings, a round clock, standings and seating for any draft or prerelease. Share a QR code and players see their table, the clock and the standings on their own phones, without an account. An **event** holds several drafts with one player list, one QR code and overall standings, and players can vote on which cubes to play.

<table>
  <tr>
    <td width="70%" valign="top"><img src="docs/screenshots/tournament-round.png" alt="Tournament round with four tables and one-tap score buttons"><br><br><img src="docs/screenshots/tournament-event.png" alt="An event with a cube vote and two drafts being played"></td>
    <td width="30%" valign="top"><img src="docs/screenshots/tournament-phone.png" alt="A player's phone showing their table, opponent, result and place"></td>
  </tr>
</table>

### And the rest

- 🔔 **Price watches**: set a target price and condition. Deck Lotus checks on a schedule and pushes an alert to your phone through [ntfy](https://ntfy.sh), with a price history chart for each watch.
- 🖨️ **Print proxies**: a print-ready PDF of a deck, a pasted list, tokens, emblems or a whole set, with true double-sided printing that puts each back behind its front.
- ❤️ **Life counter**: put a phone in the middle of the table. Every player's panel faces their seat, with commander damage, counters, dice and a clock, and a finished game goes into your deck's log.
- 🤝 **Trades and loans**: see whether a trade is even, keep track of who has your cards, and find spare copies worth selling.
- 📱 **Android app**: scan cards with the camera and take your decks and collection to the store. See [Android app](#-android-app).
- 🔁 **Import and export**: Moxfield, MTG Arena, MTGO, plain text, CSV and CubeCobra.
- 🔗 **Share links**: a read-only deck page anyone can open. Signed-in viewers see how much of it they already own and can save a copy.
- 🎨 **Themes**: nine per-user color themes.
- 👥 **Multi-user**: everyone gets their own decks, inventory and watches, with JWT auth, API keys, and admin tools for backup and restore.

<br>

## 🚀 Quick start

One container, SQLite, no external database. On first boot it downloads card data from MTGJSON, which takes about two minutes.

```bash
mkdir -p deck-lotus && cd deck-lotus

# Signs everyone's sessions: made up once, kept secret, and kept the same
(umask 077 && echo "JWT_SECRET=$(openssl rand -hex 32)" > .env)

cat > docker-compose.yml << 'EOF'
services:
  deck-lotus:
    image: ghcr.io/madeofpendletonwool/deck-lotus:latest
    ports:
      - "3000:3000"
    environment:
      - NODE_ENV=production
      - JWT_SECRET=${JWT_SECRET:?Set JWT_SECRET in .env}
      - ADMIN_USERNAME=admin
      - ADMIN_EMAIL=admin@example.com
      # Empty: a password is made up and printed in the log once
      - ADMIN_PASSWORD=${ADMIN_PASSWORD:-}
      # Optional but recommended: enables price monitoring and the cart optimizer
      - MANAPOOL_USER_EMAIL=
      - MANAPOOL_API_TOKEN=
      # Optional: push notifications for price alerts
      - NTFY_TOPIC=
    volumes:
      - ./deck-lotus-data:/app/data
    restart: unless-stopped
EOF

docker compose up -d
sleep 10 && docker compose logs deck-lotus | grep Password   # the admin password, printed on the first start
```

Open **http://localhost:3000** and sign in as `admin`. Then change the password in Settings, and turn sign-ups off there if the server is only for you. Before opening it to the internet, read [Putting it on the internet](#putting-it-on-the-internet).

<details>
<summary><strong>Build from source instead</strong></summary>

```bash
git clone https://github.com/madeofpendletonwool/deck-lotus.git
cd deck-lotus

cp .env.example .env
# Edit .env and set JWT_SECRET at minimum (openssl rand -hex 32)

docker compose up -d --build
```

</details>

<br>

## 📋 Everything it does

<details>
<summary><strong>Full feature list</strong> (click to expand)</summary>

### Deck Building
- **Intuitive Deck Builder** — real-time search with autocomplete as you type
- **Multiple Boards** — mainboard, sideboard, and maybeboard support
- **Commander Support** — mark commanders, color identity displayed automatically
- **Multiple Printings** — choose specific card art, set, and foil version per card
- **Printing Optimizer** — automatically find the cheapest or most thematic set for your entire deck
- **Deck Statistics** — live mana curve, type distribution, color breakdown, and estimated value
- **Format Support** — Standard, Pioneer, Modern, Premodern, Legacy, Vintage, Pauper, Timeless, Historic, Alchemy, Penny Dreadful, Old School; Commander, Duel Commander, Pauper Commander, Brawl, Standard Brawl, Oathbreaker, Pre-EDH; Canadian Highlander, Gladiator; Two-Headed Giant; Limited
- **Real Legality Checks** — deck size, copy limits (basics and "any number of" cards exempt), restricted cards, sideboard size, commander eligibility per format, partners and backgrounds, color identity, Canadian Highlander points, and the Two-Headed Giant team limit. A chip in the deck header shows the result live, and one click lists every format the deck is legal in
- **Drag & Drop** — reorder cards between boards
- **Layout Views** — full card, compact, and ultra-compact views
- **Foils** — mark cards foil from their row (or how many copies, in the printing picker); prices, exports and the shopping list follow
- **Whole-deck Ownership** — mark a deck as owned or proxied in one go, filling only what's missing or changing every card. Deck tiles show Owned, Proxies, Owned + proxies or what's missing
- **Exact Versions** — a deck can count only the exact printing and finish it lists as owned, instead of any copy of the card

### Deck Analysis and Playtesting
Every deck (and every shared deck link) has **Analysis** and **Playtest** views next to the list, at `/decks/:id/analysis` and `/decks/:id/playtest`.
- **Mana Base Check** — for each colored cost, the chance of having enough sources of that color by the turn you'd cast it, following Frank Karsten's method: on curve, given you hit your land drops, London mulligans, a 90% target. Shows the fewest sources that would reach 90% for your deck's size and land count, on the play or the draw. Fetch lands count for the colors they can actually find in your deck, double-faced lands and "any color" lands (Command Tower follows your commander) count too, and a breakdown shows how each land was counted
- **Draw Odds** — "at least 3 lands and a 2-drop by turn 3": combine lands, mana values, creatures, color sources, specific cards or any search (`t:creature mv<=2`), on the play or draw, with or without a London mulligan rule, and see the chance for every turn
- **Goldfish Playtester** — London mulligans (choose what to bottom; first one free in Commander), turns that untap and draw, a battlefield you tap by clicking, counters, tokens, graveyard, exile, command zone with commander tax, scry/surveil, library search, mill, life total, a game log, undo, and keyboard shortcuts

### Play in Phase (optional)
Needs your own [Phase](https://github.com/phase-rs/phase) and `PHASE_URL`. Without them it doesn't show.
- **Play in Phase button** — opens the deck in Phase from its page. With the [patched client](#one-click-play-and-automatic-logs) it lands on game setup with the deck selected; the client Phase publishes opens its import box with the list filled in
- **Games log themselves** — with the patched client, a finished game is added to the deck's Games tab once, tied to the version you played: result, seat, turns, mulligans, how it ended and what you played against. Conceding counts as a loss. Turn it off in Settings
- **Kept apart from paper** — your record counts paper games. A Paper / Digital / All switch shows the rest, and games against the AI are marked with its difficulty

### Simulations (optional, with Phase)
Needs your own [Phase](https://github.com/phase-rs/phase) and the [simulation runner](#simulation-runner). Without them it doesn't show.
- **Simulate tab** — Phase's AI plays your deck against your other decks or against metagame decks, in a four-player pod or one on one, while you do something else
- **Honest results** — win rate with a 95% interval, turn order, game length and who you lost to; draws, cut-off and crashed games are counted apart, and cards Phase can't play fully are listed
- **Did this change help?** — two saved versions of a deck play the same games (same opponents, seats and shuffles), and it says plainly when they can't be told apart

### Building From Your Collection
Every deck has a **Collection** view at `/decks/:id/collection` that checks it against the cards you own (any printing counts; maybeboards and basic lands don't).
- **What you own and what the rest costs** — cards and copies owned, the cost to finish at the deck's printings or the cheapest ones, and a list you can paste into TCGplayer or Mana Pool mass entry. "Alongside my other decks" counts copies your other decks use as taken, to show what to buy to have every deck built at once
- **What in your binder fits** — owned cards in the commander's color identity (or the deck's colors), legal in the format and not already in the deck, with search, type filters, free-copies-only and EDHREC sort; add one and it goes in as the printing you own
- **Contested cards** — which decks are fighting over your only copy, on each deck and across all of them from the Inventory page
- **Shared decks** — signed in, a shared deck link shows how much of it you already own

### Cube Building
- **Cubes** — a cube is a deck with the Cube format: pricing, printings, ownership, sharing and export all work on it
- **Table and Visual Views** — columns by color (CubeCobra's categories, including Hybrid), rows by mana value or card type, or a card image spoiler
- **Per-card Tags, Color Category and Notes** — click any card to edit it; override where a card sorts (put a hybrid card in a mono-color column)
- **Bulk Editing** — Ctrl/⌘-click or Shift-click to select cards, then tag, untag, recategorize, move to the maybeboard or remove them together
- **Search Filters** — `t:creature c:r mv<=2`, `c=wu`, `ci<=bg`, `is:fixing`, `#aggro`, `r>=rare`, `-t:land`, `or`
- **Analysis** — color balance against the average, gold cards and fixing per color pair (flags pairs with no fixing), mana curve and card types by color, fixing by color, tag counts, rarity, and the tokens and emblems the cube needs
- **Playtest** — sample packs, sealed pools and a full draft against bots that pick by power and settle into colors; save any draft or sealed pool as a Limited deck
- **History** — every add, cut and maybeboard move, by day
- **Settings** — target size, card pool (Vintage, Legacy, Modern, Pioneer, Premodern, Pauper, Peasant, Commander legal), singleton, players, packs and pack size
- **Events** — records of real drafts with the cube: decks, photos and results, with win rates by color and by card, trophy decks and pick order
- **CubeCobra** — import a CubeCobra CSV export (tags, color categories, notes and maybeboard come with it) and export one back

### Print Proxies
The Print page (`/print`, or **Print** in a deck's header) builds a PDF in your browser from Scryfall's scans.
- **Any source** — search for any card, token or emblem and click to add it; a deck (every card, only proxied copies, or only the missing copies: not owned and not proxied), or just the cards you tick from its list; a pasted list in any deck-site format, tokens and emblems by name, `back` for the card back, `set:eld` (or a bare `eld`) for a whole set, `search: t:goblin c:r` for any Scryfall search, or your own images
- **Tokens** — add every token and emblem a deck, or the whole queue, makes
- **Pick the art** — any printing Scryfall has, per card; low-resolution scans are flagged
- **Double-sided printing** — each sheet of fronts is followed by its backs, mirrored so every back lands behind its front, for flipping on the long or the short edge. Two-faced cards get their other face; the rest get the Magic card back, a blank, or your own back image. A back offset and a two-page test sheet fix printers that shift the back side
- **Choose the faces** — print a two-faced card's both faces, front only or back only. Without double-sided printing both faces print side by side
- **Cutting aids** — gap (none, 0.2 mm, 3 mm or any), crop marks, bleed that spreads each card's border into the gap, black corners
- **Extras** — skip basic lands, a decklist page, a playtest watermark with your own wording, Letter, A4, Legal, A3 or Tabloid with the orientation that fits the most cards, card size and margin adjustments
- **Sheet preview** — see every sheet, front and back, before you print

### Tournaments and Events
- **Formats** — Swiss, Swiss with a top 2, 4, 8 or 16 playoff, single elimination, and 3v3 team drafts with a live team score and substitutes
- **At the table** — pairings, a round clock, standings with tiebreakers, a seating chart, late arrivals and drops. Results, rounds and the clock keep working without a connection and are sent once it's back
- **Share with a QR code** — players follow along on their own phones without an account: their table and opponent, the clock, standings. They can report their own results if you allow it, and you're told when two players disagree
- **Events** — several drafts, one after another or at once, with one list of players, one QR code, a schedule and overall standings
- **Cube votes** — players rank the cubes on their phones and mark any to avoid. Deck Lotus suggests pods to suit; you change what you like, publish them and start them all together
- **Your cubes' data** — play with one of your cubes and the results go into its win rates by themselves
- **Helpers** — invite judges and co-organizers with their own accounts, with a list of who changed what
- **My matches** — players with an account can link it to their name and keep every match, searchable

### Life Counter and Games
- **Life counter** — two to eight players, each panel turned to its seat; commander damage, poison and other counters, dice, a clock, best of three, Two-Headed Giant, Planechase and Archenemy. Works offline once it has been opened
- **Games log** — a game from the life counter is added to the deck you played, or log one by hand in a few taps
- **Play stats** — every deck's record, which decks are gathering dust, and the people you play against

### Deck Health and Ideas
- **Deck Health** — scores for power level, mana base and overall health, every check behind them, and cards that fill what the deck is short of
- **Mana Base Packages** — ready-made land bases for the deck at different budgets, applied in one go (the deck is saved as a version first)
- **Commander Brackets** — an estimate from 1 to 5 with the reasons, or pick one yourself
- **Combos** — the combos in a deck and the ones a card away, from Commander Spellbook
- **Budget Upgrades** — suggestions within a budget, cards you own first, each with a card to replace
- **Brew** — what you can build from cards you own: from a list, a commander or your own decks
- **New Cards** — cards from new sets that fit your decks, and why
- **Versions** — save, compare and restore a deck's versions, with a timeline of every change

### Mana Pool Integration
- **Cart Optimizer** — find the cheapest combination of sellers for your deck or shopping list across four strategies:
  - **Lowest Total Price** — minimize spend
  - **Fewest Packages** — minimize shipping costs
  - **Balanced** — balance between price and convenience
  - **Gathered Shipping Only** — sellers offering combined shipping
- **Deck Validator** — check any deck for format legality via Mana Pool (Commander, Standard, Modern, Pioneer, Legacy, Vintage, Pauper)
- **Buy Links** — every card in the deck builder and shopping list has a direct "Buy on Mana Pool" link
- **Price Monitoring** — watch card prices and get notified when they hit your target

### Price Monitoring & Alerts
- **Price Watches** — set a target price and condition (NM/LP/MP/HP/DM) for any card
- **Automated Checks** — prices polled on a configurable schedule (default: every 6 hours)
- **Notifications** — to [ntfy](https://ntfy.sh), Discord or a webhook of your own. Each user sets up their channels in Settings and picks what they are told about
- **Price History Charts** — beautiful Chart.js line graphs showing price over time with your target threshold overlaid
- **Smart Alerting** — won't re-notify more than once per 24 hours for the same watch
- **Watch Management** — pause, resume, expire, and delete watches from a single dashboard
- **Card Autocomplete** — instant card name search when adding a watch

### Shopping List
- **Cross-Deck Aggregation** — see every card you need across all your decks in one list, organized by set
- **Mana Pool Optimizer** — run the optimizer directly from the shopping list to get a ready-to-buy cart
- **Per-Card Buy Links** — one-click links to Mana Pool search for every card
- **Filters** — price range, rarity, color, set search, and budget mode
- **Session Tracking** — mark cards as "found" or "skip" during an LGS visit
- **Export** — export the full shopping list as formatted text
- **Split Cart** — the cheapest way to split the list over TCGplayer, Card Kingdom and Mana Pool, shipping included
- **Want List** — tap the heart on any card, or Want on a sealed product, then track it from wanted to ordered to received; set a target price to get an alert, and received copies go into your collection

### Collection Tools
- **Import a collection** — CSV exports from ManaBox, Dragon Shield, Deckbox, Moxfield, TCGplayer, Collectr, Archidekt, Delver Lens or any CSV with clear column names, with a preview before anything is saved
- **Value** — what your collection is worth over time, the biggest movers, and each deck's value
- **Set completion** — progress for every set, what's missing and what it costs
- **Copy details** — condition, language and purchase price for each copy, if you turn them on in Settings
- **Storage locations** — binders, boxes and deck boxes, with pull lists that say where every card of a deck is and put-away lists for taking it apart
- **Sealed products** — what yours are worth, what's inside, and opening one into your collection
- **Trades and loans** — compare both sides of a trade, record who has your cards, and list what to sell

### Card Browsing & Inventory
- **Advanced Card Browser** — filter by color, type, CMC range, set, subtype, and rarity
- **Inventory Management** — track cards you own with quantity per printing
- **Owned Card Badges** — see which cards in your decks you already own
- **Card Detail Modal** — all printings with prices, artist, set, legality, and rulings
- **Hover Previews** — full card image on hover throughout the app

### Deck Import & Export
- **One New Deck dialog** — start empty, from a list, file or link (Moxfield, MTG Arena, MTGO, plain text, CSV including CubeCobra), or from an official Commander precon
- **Add a List** — paste many cards into a deck that's already open
- **Export to** Moxfield (with set codes), Arena, MTGO, plain text, CSV, and CubeCobra
- **Smart Parser** — auto-detects set codes in brackets or parentheses
- **Shared Deck Import** — one-click import of any publicly shared deck

### Deck Sharing
- **Public Links** — generate a unique read-only URL for any deck
- **No Account Required** — anyone with the link can view the deck
- **Import Shared Decks** — viewers can save a copy to their own account

### Phase

[Phase](https://github.com/phase-rs/phase) is an open source Magic rules engine and client you can host yourself. Set `PHASE_URL` to connect it; without it, nothing here shows up.

- Play your decks in Phase: Settings → Phase makes a private link to add there as a feed. It follows your edits, and you can replace it or turn it off at any time
- One link for all your decks, or one per format (`?format=commander`), which Phase lists right away on its Play page
- See on each deck page which cards Phase doesn't fully support, with the rules text it misses. The list is downloaded from Phase's project (about 6 MB, only when it changes) and checked daily

Browsers fetch the link from inside Phase, so if Phase is on https, open Deck Lotus on https too. Oathbreaker decks are in the link but Phase can't tell which card is the signature spell.

### User Management
- **Multi-User** — each user has their own decks, inventory, and price watches
- **JWT Authentication** — secure token-based auth with refresh tokens
- **API Keys** — generate named API keys for external integrations
- **MCP Server** — let AI assistants (Claude, ChatGPT, IDE agents) search cards, read and edit decks, and check lists against your collection, with an MCP token from Settings (see [MCP server](#-mcp-server))
- **Gravatar Support** — profile pictures via Gravatar with colorful initials fallback
- **Price Source** — each user picks where prices come from in Settings → Prices: the US market (TCGplayer, then Card Kingdom, then Mana Pool), one of those stores, or Cardmarket in euros. Price history, movers, buy signals and new price alerts follow it; an alert or target price keeps the currency it was made in. Sealed prices are Card Kingdom's in dollars or Cardmarket's in euros. Cart optimizing stays in dollars. The MCP server and the Android app follow the setting; API keys get dollars unless they name a source
- **Purchase and sale currency** — what you paid or sold for keeps its currency. Gains compare it with today's value at the European Central Bank's daily rate, and say so; card prices are never converted. Amounts from before this was recorded count as dollars until you say otherwise (asked on the first switch to Cardmarket). Set `EXCHANGE_RATES_URL=off` to never fetch rates
- **User Statistics** — deck count, card count, shared decks, and API keys at a glance

### Admin Tools
- **User Management** — view, promote/demote, and delete users
- **Backup & Restore** — export and restore all user data as JSON, or have backups made on a schedule
- **Database Sync** — manually trigger MTGJSON card data and pricing refresh
- **Auto-Sync** — card data and prices are updated every Sunday at 3 AM (the server's time zone, UTC in Docker)
- **Safe Reimport** — `FORCE_REIMPORT` updates card data on the next start and preserves all user decks via UUIDs

</details>

<br>

## 🔧 Configuration

### Environment variables

| Variable | Default | Required | Description |
|---|---|---|---|
| `JWT_SECRET` | — | **Yes** | Secret for signing sessions: `openssl rand -hex 32`. The server doesn't start without one, or with one from an example. |
| `REGISTRATION_ENABLED` | (Settings) | No | `false`: nobody can sign up, and an admin adds people. Unset, the switch in Settings decides. |
| `TRUST_PROXY` | — | No | Behind a reverse proxy: how many proxies are in front, usually `1`. Sign-in limits then count each visitor. |
| `PUBLIC_URL` | — | No | The address people open, such as `https://decks.example.com`, for links in notifications |
| `NOTIFY_ALLOW_PRIVATE_TARGETS` | (Settings) | No | `true` lets users send notifications to addresses on your own network. Unset, the switch in Settings decides. |
| `EVENT_PHOTO_QUOTA_MB` | `2048` | No | How much space each user's event photos can take |
| `PORT` | `3000` | No | Port the server listens on |
| `NODE_ENV` | `development` | No | `production` or `development` |
| `DATABASE_PATH` | `./data/deck-lotus.db` | No | Path to the SQLite database |
| `MANAPOOL_USER_EMAIL` | — | No | Your Mana Pool account email address. Required alongside the token. |
| `MANAPOOL_API_TOKEN` | — | No | Enables price monitoring, cart optimizer, and deck validator. Generate at [manapool.com/seller/settings/integrations](https://manapool.com/seller/settings/integrations) |
| `TCGPLAYER_CLIENT_ID` | — | No | TCGPlayer API fallback (keys no longer publicly issued) |
| `TCGPLAYER_CLIENT_SECRET` | — | No | TCGPlayer API fallback |
| `NTFY_URL` | `https://ntfy.sh` | No | ntfy server URL for push notifications |
| `NTFY_TOPIC` | — | No | ntfy topic for the admins' own alerts, when they have no notification channel. Everyone else sets up a channel in Settings. On the public server anyone who knows a topic can read it, so pick one nobody could guess. |
| `PRICE_CHECK_SCHEDULE` | `0 */6 * * *` | No | Cron expression for price check frequency |
| `PRICE_HISTORY_SCHEDULE` | `30 7 * * *` | No | Cron expression (UTC) for saving the day's prices to the price history |
| `ADMIN_USERNAME` | — | No | Username for initial admin account |
| `ADMIN_EMAIL` | — | No | Email for initial admin account |
| `ADMIN_PASSWORD` | (made up) | No | Password for initial admin account. Left out, one is made up and printed in the log once. |
| `JWT_EXPIRES_IN` | `7d` | No | Access token lifetime |
| `JWT_REFRESH_EXPIRES_IN` | `30d` | No | Refresh token lifetime |
| `MTGJSON_URL` | (auto) | No | Custom MTGJSON download URL |
| `PHASE_URL` | — | No | Where your browser opens your own [Phase](https://github.com/phase-rs/phase) client. Turns on the Phase features; unset, none of them show. |
| `PHASE_SERVER_URL` | — | No | Address Deck Lotus uses to reach your phase-server |
| `PHASE_SIM_URL` | — | No | Address Deck Lotus uses to reach the simulation runner. Turns on deck simulations. |
| `PHASE_SIM_TOKEN` | — | No | Shared secret for the simulation runner |
| `PHASE_COVERAGE_URL` | (Phase's published data) | No | Phase's card support report, `coverage-data.json`. Set it only to use the report of a Phase you built yourself. |
| `FORCE_REIMPORT` | `false` | No | Set `true` to import all card data again on startup. Decks and collections are kept. Unset it afterwards, or it runs on every start. |
| `MCP_PUBLIC_URL` | `http://<host>:3001/mcp` | No | (`deck-lotus-mcp` container) The URL assistants connect to, shown in Settings → MCP server. Set it when the MCP server is behind a reverse proxy. |
| `MCP_PORT` | `3001` | No | (compose) Host port for the MCP server |
| `IMAGE_PREFIX` | *(empty: build locally)* | No | (compose) Pull published images instead of building, e.g. `ghcr.io/<owner>/` (with the trailing `/`). Applies to `deck-lotus` and `deck-lotus-mcp`. |
| `IMAGE_TAG` | `latest` | No | (compose) Image tag to run: see [Updating](#updating). Every build is also tagged `sha-<commit>`. |
| `MCP_INTERNAL_SECRET` | (generated) | No | Secret the API and the MCP container share. Generated on first start into a file both can read; set it on both only to manage it yourself. |
| `MCP_SECRET_FILE` | beside the database | No | Where that file is. In compose it has a small volume of its own, so the MCP container can't read the database. |

### Putting it on the internet

On a home network Deck Lotus is fine as it comes. Before anyone can reach it from outside:

1. **Put a reverse proxy with HTTPS in front** (Caddy, Traefik, nginx) and don't forward port 3000 itself. Without HTTPS, passwords cross the network readable. Publish the port as `127.0.0.1:3000:3000` if the proxy runs on the same machine.
2. **Set `TRUST_PROXY=1`** (the number of proxies in front) so limits on sign-in attempts count each visitor. Leave it unset without a proxy.
3. **Turn sign-ups off** with `REGISTRATION_ENABLED=false` or in Settings, unless strangers may have accounts. An admin can still add people.
4. **Keep `.env`, the data volume and backups private.** Backups hold password hashes and notification secrets.
5. **[Update](#updating) when a release comes out.** `latest` is always a release.

Leave `NOTIFY_ALLOW_PRIVATE_TARGETS` off if you don't trust everyone with an account: it lets users make the server send requests inside your network.

**What leaves your server.** It downloads card data from MTGJSON and Scryfall. Browsers load card images from Scryfall and profile pictures from Gravatar, which gets a hash of the email address. Features you use send what they need: the cards in a deck to Mana Pool, EDHREC, Commander Spellbook or MPC Autofill, a deck's address to the site you import it from, and notifications to the channels people set up. Nothing is sent to the makers of Deck Lotus.

### Updating

What changed in each release is in the [changelog](CHANGELOG.md).

1. **Make a backup.** Settings → Backup & Restore, or stop the container and copy the whole data folder or volume.
2. **Get the new version:**
   ```bash
   docker compose pull && docker compose up -d
   ```
   Built from source? `git pull && docker compose up -d --build` instead.

The database is updated by itself when the new version starts. An older version can't be relied on to work with an updated database, so to go back, use the backup too.

Image tags: `latest` is the newest release, `1.0.0` one exact release, `1.0` and `1` its newest fixes and features, and `main` the newest development build.

### One-click play and automatic logs

Phase's published web client can't open a deck from an address or report results. `phase-web/` builds it with two small patches that add both, from the same release Phase published, so it works with that phase-server.

1. **Build it on a machine with 6 GB of free memory**, not on a small server. No Rust needed; the engine is taken from Phase's own image.
   ```bash
   ./phase-web/build.sh                                  # for this machine
   ./phase-web/build.sh --platform linux/amd64           # for an x86 server
   docker save deck-lotus-phase-web:latest | gzip | ssh SERVER 'gunzip | docker load'
   ```
2. **Use it** by setting these in `.env`, then `docker compose --profile phase up -d`:
   ```bash
   PHASE_WEB_IMAGE=deck-lotus-phase-web:latest
   PHASE_SERVER_IMAGE=ghcr.io/phase-rs/phase-server:v0.152.0
   PHASE_URL=https://phase.example.com
   PHASE_MULTIPLAYER_SERVER_URL=wss://phase.example.com/ws
   ```
3. **Press Play in Phase** on a deck. Phase asks once whether to take decks from your Deck Lotus.

Phase treats each address of Deck Lotus as its own site: it asks again and keeps a second copy of the deck. Use the same address each time. If Phase is on https, open Deck Lotus on https too, or the browser won't let Phase read the deck. Results are sent from the browser you play in, so it needs to reach Deck Lotus; a result that can't be sent waits in that browser for up to 30 days. A game you leave without finishing or conceding isn't logged, and neither are drafts.

Each opened deck gets its own results address. Anyone who has it can log games on that deck and nothing else. **Settings → Phase → Disconnect opened decks** replaces it. Phase keeps the address with the deck, so it is also in Phase's own backups.

To move to a newer Phase, see `phase-web/build.sh --help`.

phase-server only downloads card data it doesn't have, so a newer one keeps using the old cards. When you upgrade it, delete them and it fetches the matching ones as it starts (saved games stay):
```bash
docker compose --profile phase pull phase-server
docker compose --profile phase run --rm --entrypoint sh phase-server -c 'cd /var/lib/phase-server && rm -f card-data.json draft-pools.json'
docker compose --profile phase up -d phase-server
```

### Simulation runner

`phase-sim` is a separate small service that plays decks against each other with Phase's engine and AI. It's in `docker-compose.yml` under the `phase` profile, and can run on another machine than Deck Lotus.

1. **Build the image on a workstation, never on the server.** It compiles Phase, which took 13 minutes with 4 jobs on a quiet M-series Mac (over two hours with the Mac busy) and about 14 GB of memory at its peak. Doing that on a small server pushes it into swap. Building for an x86 server from an ARM Mac cross-compiles, with no emulation. Then send the image over:
   ```bash
   docker buildx build --platform linux/amd64 -t deck-lotus-phase-sim:latest --load phase-sim
   docker save deck-lotus-phase-sim:latest | gzip | ssh SERVER 'gunzip | docker load'
   ```
   It runs on x86-64-v2 processors (no AVX needed). `--build-arg AMD64_CPU=x86-64-v3` builds for newer ones only, and `--build-arg CARGO_JOBS=4` limits how much of the build machine it uses.
2. **Start it** with a token of your own: `PHASE_SIM_TOKEN=$(openssl rand -hex 32)` in `.env`, then `docker compose --profile phase up -d phase-sim`.
3. **Point Deck Lotus at it**: `PHASE_URL`, `PHASE_SIM_URL=http://SERVER:4100` and the same `PHASE_SIM_TOKEN`. The token crosses the network in the clear over plain http, so keep the runner on your own network.

It plays one run at a time at the lowest CPU priority. It uses about 20 MB when idle and about 1 GB while playing. Expect a 60-card game to take seconds, a one-on-one Commander game 10 to 30 seconds, and a four-player game one to two minutes at Easy and up to ten or more at Medium, on a laptop core, and two or three times that on an older server. These go in the runner's environment:

| Variable | Default | Description |
|----------|---------|-------------|
| `PHASE_SIM_TOKEN` | — | Shared secret. Without it the runner refuses every request. |
| `PHASE_SIM_THREADS` | `3` | Games played at once, one core each |
| `PHASE_SIM_CPUS` | `3` | CPU limit for the container |
| `PHASE_SIM_MEMORY` | `3g` | Memory limit for the container |
| `PHASE_SIM_MAX_GAMES` | `200` | Most games in one run; a comparison counts both versions |
| `PHASE_SIM_GAME_TIMEOUT` | `900` | Seconds before a game is cut off and counted as not finished. Some four-player games take over ten minutes at Medium, and a low limit throws those out. |

The runner is pinned to one Phase release, with card data to match. To move it, change the three pins at the top of `phase-sim/Dockerfile`.

### Mana Pool setup

Mana Pool is the preferred price source and unlocks the most powerful features. To enable it:

1. Create a Mana Pool account at [manapool.com](https://manapool.com)
2. Go to **Seller Settings → Integrations**
3. Generate an API access token
4. Set both `MANAPOOL_USER_EMAIL` (your account email) and `MANAPOOL_API_TOKEN` in your `.env` or `docker-compose.yml`

With the token set you get:
- Price monitoring that actually works
- Cart optimizer in the buy modal and shopping list
- Deck legality validator
- Per-card buy links throughout the app

### Price alert notifications (ntfy)

Each user can add ntfy, Discord or webhook channels in **Settings**, and nothing has to be set on the server. `NTFY_TOPIC` is for the admins' alerts when they have no channel of their own:

1. Install the [ntfy app](https://ntfy.sh) on your phone, or use the web UI
2. Pick a unique topic name (e.g. `deck-lotus-alerts-abc123`)
3. Set `NTFY_TOPIC` to that name
4. Subscribe to the same topic in the ntfy app

You'll receive a push notification whenever a watched card price drops to or below your target.

### Admin user setup

On every startup, Deck Lotus checks whether an admin user exists:

- **Admin exists** → nothing happens, server starts normally
- **No admin exists + env vars set** → creates or promotes `ADMIN_USERNAME` to admin
- **No admin exists + no env vars** → auto-generates credentials and prints them to the console **once**

Auto-generated credentials look like this:

```
╔════════════════════════════════════════════════════════════╗
║  AUTO-GENERATED ADMIN CREDENTIALS                          ║
╠════════════════════════════════════════════════════════════╣
║  Username: admin                                           ║
║  Email:    admin@localhost                                 ║
║  Password: a1b2c3d4e5f6...                                 ║
╠════════════════════════════════════════════════════════════╣
║  ⚠️  SAVE THESE CREDENTIALS NOW!                           ║
║  They will not be shown again.                             ║
╚════════════════════════════════════════════════════════════╝
```

**Change the password in Settings after your first login.**

<br>

## 📖 Usage guide

<details>
<summary><strong>Step-by-step guides</strong> for building, buying, validating, cubes, price watches, shopping, importing and API keys</summary>

### Building a Deck

1. Go to **My Decks** → **New Deck**
2. Name your deck and optionally set a format
3. Search for cards — autocomplete shows results as you type
4. Click a card to select a printing and add it
5. Use **+/-** or the quantity field to adjust counts
6. Switch between **Mainboard**, **Sideboard**, and **Maybeboard** tabs
7. Right-click any card for the actions menu (move board, set as commander, buy on Mana Pool, remove)
8. Click **Save**

### Buying a Deck

1. Open a deck → click **Buy Deck**
2. The **Mana Pool Optimizer** tab opens by default:
   - Choose a strategy (Lowest Price, Fewest Packages, Balanced, or Gathered Shipping Only)
   - Click **Optimize Cart** — results show a per-seller breakdown with prices
   - Click **View on Mana Pool** to complete the purchase
3. Switch to **Quick Export** to copy the deck list for Mana Pool or TCGplayer mass entry

### Validating a Deck

1. Pick the deck's format in the header. A chip next to it shows whether the deck is legal, its size against the target, and Canadian Highlander points
2. Click the chip (or **Check legality** in the stats panel) for the full report: every problem, the cards involved, your commander and color identity
3. Click **Every format** to see everywhere the deck is legal at once

Commander formats use the crown on a card to mark the commander. In Oathbreaker, crown both the planeswalker and its signature spell. For Two-Headed Giant, the sliders button next to the format picks the card pool and your teammate's deck, so the team's shared four-copy limit can be checked.

Canadian Highlander's points list changes a few times a year, so it isn't built in. An admin pastes the current list from [canadianhighlander.ca](https://canadianhighlander.ca/points-list/) into **Settings → Access control**. Until then, Canadian Highlander checks skip points and say so.

### Building a Cube

1. **My Decks** → **New Cube**, then choose a target size and card pool (or **New Deck** → **List or link** with a CubeCobra CSV)
2. Add cards with the search box. **Table** lays the cube out in color columns; **Visual** shows the images
3. Click a card to tag it, change its color category or add notes. Ctrl/⌘-click or Shift-click to select several and edit them together
4. **Analysis** shows balance, color-pair support, curves and the tokens you'll need
5. **Playtest** opens sample packs, sealed pools, or a draft against bots. **Build a deck from your picks** saves the pool as a Limited deck with every card in the sideboard
6. **History** lists what changed and when

### Setting Up Price Watches

1. Go to **Price Watch** in the nav
2. Click **Add Watch**
3. Start typing a card name — autocomplete suggests matching cards
4. Set a target price and condition
5. Optionally set an expiry date and notes
6. Click **Save Watch**

Prices are checked on the configured schedule. When a price hits your target you get a push notification (if ntfy is configured) and the watch shows a green "Price Hit!" badge.

Click the chart icon on any watch to see the full price history graph with your target threshold.

### Shopping List

1. Go to **Shopping List**
2. Select the decks you want to shop for
3. Use filters to narrow down by price, rarity, or color
4. Click **Optimize Cart** to run the Mana Pool optimizer across your entire list
5. Click the **Mana Pool** button on any individual card to search for it directly
6. Mark cards as **Found** during an LGS visit to track progress

### Importing Decks

1. Go to **My Decks** → **New Deck** (or **New deck** in the Android app) and pick **List or link**
2. Paste a link to a public deck, or your deck list — any of these formats work:
   - `4 Lightning Bolt` (Arena / MTGO)
   - `4 Counterspell [DMR]` (Moxfield with set code)
   - `1 Black Lotus (LEA)` (set code in parentheses)
   - A CSV with a `name` column, such as a CubeCobra export
3. Pick a name, a format, and whether the cards are from your collection, all yours, or proxies
4. Click **Create deck**

**Commander precon** in the same dialog loads any official precon. To add many cards to a deck you already have, open it and click **Add a list**.

### API Keys

Generate API keys for external integrations:

1. Go to **Settings** → **Generate New API Key**
2. Enter a name → save the key (shown once only)

Use in requests:
```bash
curl -H "X-API-Key: your-api-key" http://localhost:3000/api/cards/search?q=lightning
```

Prices are in US dollars unless a request names another source. For Cardmarket's euros:
```bash
curl -H "X-API-Key: your-api-key" -H "X-Price-Source: cardmarket" http://localhost:3000/api/shopping
```
The sources are `market` (the default), `tcgplayer`, `cardkingdom`, `manapool` and `cardmarket`. The response's `X-Price-Source` header names the one used. The MCP server and the Android app follow the account's setting.

</details>

<br>

## 📱 Android app

A native app for your own server: decks, collection, shopping list and prices, readable without a connection once loaded. Its scanner recognizes cards as you lay them under the camera, with no button to press, and adds them to your collection.

1. On your phone (Android 8 or newer), download **[deck-lotus.apk](https://github.com/madeofpendletonwool/deck-lotus/releases/download/android-latest/deck-lotus.apk)** and open it. Android asks once whether to allow installs from your browser.
2. Enter your server's address and sign in.

It isn't on Google Play. New builds install over the old one; [Obtainium](https://obtainium.imranr.dev) can fetch them for you (turn on **Include prereleases**). The app has its own version number and is younger than the web app, which does more. For developers: [`android/README.md`](android/README.md).

<br>

## 🤖 MCP server

> **Full guide: [`mcp/README.md`](mcp/README.md)**: setup, tools, safety, configuration, troubleshooting, and how to use it without burning tokens.

Deck Lotus ships an optional [Model Context Protocol](https://modelcontextprotocol.io) server, so an AI assistant can work with your own instance: "build me a Golgari aristocrats deck mostly from cards I own", "where is my spare Sol Ring?", "what am I missing across these three decks?". It talks only to your server, as you.

- **Its own container.** `deck-lotus-mcp` (in `mcp/`) runs beside the API in `docker-compose.yml` and listens on port 3001 (`POST /mcp`, Streamable HTTP; clients that can't send headers, such as claude.ai custom connectors, use `POST /<token>/mcp`). It reaches the API over the compose network with a secret the two containers share, so nobody has to create an API key for it. Remove the service to leave MCP out.
- **Turn it on per user.** In **Settings → MCP server** (below API Keys), press **Auto-generate**, pick Full access or Read-only, and **Save**. The MCP server accepts the new token on the very next request and the old one stops working. The saved token loads as dots; the eye shows it (it is kept encrypted with `JWT_SECRET`, and only a signed-in session can read it). The same panel shows whether the MCP server is running, its URL, and ready-to-paste config for Claude Code, JSON-configured clients, local-only clients (via `mcp-remote`) and a connector URL for clients that can't send headers (claude.ai custom connectors). A token you type yourself must be at least 24 characters of letters, numbers and `. _ ~ -`; Auto-generate makes a strong one.
- **Tools.** `search_cards`, `get_card`, `list_decks`, `get_deck`, `deck_health`, `check_decklist`, `shopping_list`, `search_collection`, `find_card`, `list_locations`, `location_contents`, `pull_list`, `put_away_list`; with Full access also `create_deck`, `edit_deck`, `apply_mana_package`, `move_cards` and `add_price_watch`. `list_api_endpoints` and `call_api` reach every other endpoint the token is allowed.
- **Safe by default.** Write tools default to `dry_run: true` and return exactly what would change (Settings → MCP server has a **Preview changes before saving** switch to let them act straight away). Deleting or replacing data through `call_api` also needs `confirm: true`. Every deck edit saves a deck version first, so you can restore it from the deck's History. Admin, account and API key routes are never exposed.
- **Keep token use down.** The habits that save the most (one rule and bulk changes per chat, a new chat per job, a Read-only token for research) are in the MCP guide.
- **New endpoints.** Every API route is listed in `mcp/src/routeManifest.js` as read, full or excluded; `mcp/test/routeManifest.test.js` fails until a new route is added there.

```bash
claude mcp add --transport http deck-lotus http://localhost:3001/mcp --header "Authorization: Bearer <your MCP token>"
```

<br>

## 🔌 API

<details>
<summary><strong>REST API reference</strong></summary>

The endpoints most integrations need, with examples to copy, are in the app under **Settings → API**. Every route is listed with a short description in [`mcp/src/routeManifest.js`](mcp/src/routeManifest.js), apart from the account and admin routes, which are below.

All endpoints require authentication via `Authorization: Bearer <token>` or `X-API-Key: <key>` unless noted.

### Auth

| Method | Path | Description |
|---|---|---|
| `POST` | `/api/auth/register` | Register a new account |
| `POST` | `/api/auth/login` | Login, returns JWT |
| `PUT` | `/api/auth/me/password` | Change your password; signs out every other session |
| `GET` | `/api/auth/me` | Current user profile |
| `GET` | `/api/auth/stats` | User statistics |
| `GET` | `/api/auth/api-keys` | List API keys |
| `POST` | `/api/auth/api-keys` | Create API key |
| `DELETE` | `/api/auth/api-keys/:id` | Revoke API key |

### Cards

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/cards/search?q=&limit=` | Autocomplete search |
| `GET` | `/api/cards/browse` | Filtered card browser (name, colors, type, cmc, sets, sort, page) |
| `GET` | `/api/cards/:id` | Card details |
| `GET` | `/api/cards/:id/printings` | All printings with prices |
| `POST` | `/api/cards/:id/owned` | Toggle card ownership |

### Decks

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/decks` | List decks |
| `POST` | `/api/decks` | Create deck |
| `GET` | `/api/decks/:id` | Get deck |
| `PUT` | `/api/decks/:id` | Update deck |
| `DELETE` | `/api/decks/:id` | Delete deck |
| `POST` | `/api/decks/:id/cards` | Add card |
| `PUT` | `/api/decks/:id/cards/:cardId` | Update card quantity / board |
| `DELETE` | `/api/decks/:id/cards/:cardId` | Remove card |
| `GET` | `/api/decks/:id/stats` | Mana curve, type distribution, colors |
| `GET` | `/api/decks/:id/price` | Deck total estimated value |
| `POST` | `/api/decks/import` | Import from text |
| `POST` | `/api/decks/:id/share` | Create public share link |
| `DELETE` | `/api/decks/:id/share` | Remove share link |
| `GET` | `/api/decks/share/:token` | View shared deck (public) |
| `POST` | `/api/decks/share/:token/import` | Import shared deck |
| `GET` | `/api/decks/:id/legality/:format` | Full legality report for one format |
| `GET` | `/api/decks/:id/legality` | Legal or not in every format |
| `POST` | `/api/decks/:id/cards/bulk` | Change many cards: `{ ids, addTags, removeTags, colorCategory, boardType, remove }` |
| `GET` | `/api/decks/:id/history` | Cube change history |
| `GET` | `/api/formats/canlander-points` | The Canadian Highlander points list in use |

### Price Monitoring

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/price-monitoring/status` | Check if price source and ntfy are configured |
| `GET` | `/api/price-monitoring` | List all price watches |
| `POST` | `/api/price-monitoring` | Create price watch |
| `PUT` | `/api/price-monitoring/:id` | Update watch (price, condition, active state) |
| `DELETE` | `/api/price-monitoring/:id` | Delete watch |
| `GET` | `/api/price-monitoring/:id/history` | Price check history |
| `POST` | `/api/price-monitoring/check-now` | Trigger immediate check of all active watches |

### Mana Pool

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/manapool/status` | Check if `MANAPOOL_API_TOKEN` is configured |
| `POST` | `/api/manapool/optimize` | Cart optimizer — body: `{ items, model }` |
| `POST` | `/api/manapool/validate-deck` | Deck validator — body: `{ decklist, format }` |
| `POST` | `/api/manapool/card-info` | Card info lookup — body: `{ names }` |

#### Optimizer models

| Model | Description |
|---|---|
| `lowest_price` | Minimize total spend |
| `fewest_packages` | Minimize number of sellers (saves shipping) |
| `balanced` | Balance between price and packages |
| `gathered_shipping_only` | Sellers offering combined shipping only |

#### Example: optimize a cart

```http
POST /api/manapool/optimize
Authorization: Bearer <token>
Content-Type: application/json

{
  "model": "fewest_packages",
  "items": [
    { "name": "Sol Ring", "quantity": 1 },
    { "name": "Arcane Signet", "quantity": 1 },
    { "name": "Command Tower", "quantity": 1 }
  ]
}
```

#### Example: validate a deck

```http
POST /api/manapool/validate-deck
Authorization: Bearer <token>
Content-Type: application/json

{
  "format": "commander",
  "decklist": "1 Atraxa, Praetors' Voice\n1 Sol Ring\n..."
}
```

### Tournaments and events

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/tournaments` | Your tournaments and those you help with |
| `POST` | `/api/tournaments` | Create a tournament |
| `GET` | `/api/tournaments/:id` | One tournament with players and matches |
| `POST` | `/api/tournaments/:id/ops` | Change one while others use it: results, rounds, drops, the clock |
| `GET` | `/api/tournaments/matches` | Your own matches |
| `GET` | `/api/events` | Your events and those you help with |
| `POST` | `/api/events` | Create an event |
| `GET` | `/api/events/:id` | One event with players, drafts and cube votes |
| `POST` | `/api/events/:id/drafts` | Add a draft |
| `POST` | `/api/events/:id/votes` | Let players rank the cubes |

### Admin

All admin endpoints require admin privileges.

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/admin/users` | List all users |
| `PUT` | `/api/admin/users/:id` | Update user (promote/demote admin) |
| `DELETE` | `/api/admin/users/:id` | Delete user and all their data |
| `POST` | `/api/admin/users/:id/reset-password` | Reset user password |
| `POST` | `/api/admin/sync` | Trigger MTGJSON sync |
| `GET` | `/api/admin/sync-status` | Last sync timestamp |
| `POST` | `/api/admin/backup` | Create data backup |
| `POST` | `/api/admin/restore` | Restore from backup |
| `GET` | `/api/admin/backups` | List saved backup files |

</details>

<br>

## 🧱 Under the hood

**Backend**: Node.js, Express, SQLite (better-sqlite3), JWT, bcrypt, node-cron

**Frontend**: Vanilla JavaScript (ES6+), Vite, Chart.js, Phosphor Icons

**Data**: [MTGJSON](https://mtgjson.com/) for card data (synced automatically), [Mana Pool](https://manapool.com) for live prices, the optimizer and the validator

<details>
<summary><strong>Project structure</strong></summary>

```
deck-lotus/
├── src/                 # the server
│   ├── db/migrations/   # database changes, run in order at startup
│   ├── middleware/      # sign-in, API keys, errors
│   ├── routes/          # one file per part of the API
│   └── services/        # what the routes do
├── client/src/          # the web app
│   ├── components/      # pages and dialogs
│   ├── services/        # API clients and offline stores
│   ├── styles/
│   └── utils/
├── shared/              # rules used by both: formats, tournaments, prices, themes
├── mcp/                 # MCP server for AI assistants
├── android/             # Android app and its card scanner
├── phase-web/           # patched Phase client (optional)
├── phase-sim/           # simulation runner (optional)
├── scripts/             # card data import
├── Dockerfile
└── docker-compose.yml
```

</details>

### Backup & restore

Admins can export and restore all user data from Settings → Backup & Restore.

Backups include users, decks with their versions and games, cubes and their events (without photos), collections, price watches, want lists, tournaments and events, notification channels, API keys and share links. A full backup holds password hashes and channel secrets, and your own export holds your channels' addresses and secrets, so keep the files private. Card data is left out; it comes from MTGJSON again.

Restores can **merge** (keeps existing data, adds backup data) or **overwrite** (replaces everything). Deck integrity is maintained via stable UUIDs.

### Docker build

The Dockerfile uses a three-stage build to keep the image small (about 85 MB to download):

1. **Frontend builder** — runs `npm run build` in the client directory
2. **Backend builder** — installs production dependencies only
3. **Final image** — Alpine Node.js with runtime files only

```bash
# Build and run locally
docker compose up -d --build

# Force a card data reimport (preserves user decks)
FORCE_REIMPORT=true docker compose up -d
```

<br>

## 🤝 Contributing

Issues and pull requests are welcome.

1. Fork the repository and create a branch
2. Install the dependencies: `npm install` here, in `client/` and in `mcp/`
3. Make your changes. For development, copy `.env.example` to `.env`, set `JWT_SECRET`, then run `npm run dev` (server) and `npm run client:dev` (web app)
4. Run `npm test`
5. Open a pull request

Found a security problem? Please [report it privately](https://github.com/madeofpendletonwool/deck-lotus/security/advisories/new) and not in an issue.

## ☕ Support

If Deck Lotus saves you money on cards, consider buying me a coffee.

<a href="https://www.buymeacoffee.com/collinscoffee"><img src="https://img.buymeacoffee.com/button-api/?text=Buy%20me%20a%20coffee&emoji=%E2%98%95&slug=collinscoffee&button_colour=e8a838&font_colour=000000&font_family=Inter&outline_colour=000000&coffee_colour=ffffff" alt="Buy me a coffee" height="48"></a>

## 🙏 Credits

- Card data: [MTGJSON](https://mtgjson.com/)
- Prices and marketplace: [Mana Pool](https://manapool.com)
- Push notifications: [ntfy](https://ntfy.sh)
- Mana symbols: [Mana](https://mana.andrewgioia.com/) by Andrew Gioia
- Icons: [Phosphor Icons](https://phosphoricons.com)
- Charts: [Chart.js](https://www.chartjs.org)

Deck Lotus is unofficial Fan Content permitted under the Wizards of the Coast Fan Content Policy. It is not approved or endorsed by Wizards. Portions of the materials used are property of Wizards of the Coast. ©Wizards of the Coast LLC.

## 📄 License

[MIT](LICENSE)

<br>

<div align="center">
  <img src="assets/decklotus-icon.png" alt="" width="64">
  <br>
  <strong>Deck Lotus</strong>: build decks with style.
  <br>
  <sub>Made with love for the Magic: The Gathering community.</sub>
</div>
