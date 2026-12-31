# Changelog

What changed in each release of Deck Lotus. Versions follow [semantic versioning](https://semver.org): a new first number means something needs your attention when you update.

The Android app has its own version number and builds: see [android-latest](https://github.com/madeofpendletonwool/deck-lotus/releases/tag/android-latest).

## 1.0.0 (2026-12-31)

The first numbered release. Until now Deck Lotus was only published as development builds.

### What's in it

- **Decks and cubes**: a builder for more than 20 formats with real legality checks, versions and history, mana base math, draw odds, a goldfish playtester, deck health, Commander brackets, combos and budget upgrades. Cubes have color columns, analysis, sample packs, draft bots, and win rates from real drafts.
- **Collection**: every printing and finish you own, what it's worth over time, set completion, storage locations with pull lists, sealed products, trades and loans, and import from other collection apps.
- **Buying**: one shopping list over all your decks, a want list, the Mana Pool cart optimizer, splitting a cart over several stores, and price alerts to ntfy, Discord or a webhook.
- **Tournaments and events**: Swiss, playoffs, single elimination and 3v3 team drafts. Players follow along on their phones through a QR code and can report results. Events hold several drafts, with overall standings, judges and co-organizers, and votes on which cubes to play.
- **At the table**: a life counter for up to eight players that logs games to your decks, and proxy printing with true double-sided sheets.
- **Android app**: card scanner, decks, collection and shopping list.
- **For tinkerers**: a REST API with keys, an optional MCP server for AI assistants, and optional play and simulations with your own [Phase](https://github.com/phase-rs/phase) server.

### Updating from a development build

- **Make a backup first**, then update as described in the [README](README.md#updating). The database is updated by itself when the new version starts. To go back to an older version you need that backup.
- **`JWT_SECRET` must be set** to a long random string of your own. The server doesn't start without one, or with one copied from an example: `openssl rand -hex 32`.
- **Behind a reverse proxy, set `TRUST_PROXY=1`**, so limits on sign-in attempts count each visitor.
- `latest` now always points to a release. For the newest development build, use the `main` image tag.

### Known limits

- The players' tournament page hasn't been tested on iPhones or in Safari and Firefox. Try it before a big event.
- Changing an event's player list or schedule needs a connection. Entering results and running rounds doesn't.

### Thanks

To everyone who contributed code: @thegliffy, @berv63, @GrosserLacher, @w-dan, @ericrkjones and others, and to everyone who reported problems and suggested features.
