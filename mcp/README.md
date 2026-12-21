# Deck Lotus MCP server

An optional [Model Context Protocol](https://modelcontextprotocol.io) server that lets an AI assistant (Claude, ChatGPT, IDE agents) work with **your** Deck Lotus instance, as you: search cards, read and edit decks, find where a card is stored, check a decklist against your collection.

It runs as its own container (`deck-lotus-mcp`) beside the API. This page is the full guide; the short version is in the [main README](../README.md#-mcp-server).

- [Set up](#set-up)
- [Using it without burning tokens](#using-it-without-burning-tokens)
- [Tools](#tools)
- [Safety](#safety)
- [Configuration](#configuration)
- [Troubleshooting](#troubleshooting)
- [For developers](#for-developers)

## Set up

1. `docker compose up -d`. The `deck-lotus-mcp` service starts beside the app and listens on port 3001. Remove the service from `docker-compose.yml` to leave MCP out.
2. In Deck Lotus open **Settings → MCP server**. The panel shows whether the server is running and the URL to connect to.
3. Press **Auto-generate**, choose **Full access** or **Read-only**, and **Save**. A new token works from the very next request and the one it replaced stops working at once.
4. Open **Connect an assistant** in the same panel for ready-to-paste config (Claude Code, JSON-configured clients such as Cursor and VS Code, Claude Desktop via `mcp-remote`, and a connector URL for clients that can't send headers).

Each user has their own token and only ever sees their own data. An MCP token never has admin rights.

**Using it from outside your network** (for example as a claude.ai custom connector) needs a public HTTPS address that routes to port 3001. Point your reverse proxy at it and set `MCP_PUBLIC_URL` so Settings shows the right URL. The connector URL has the token in its path, so treat it like a password.

## Using it without burning tokens

Every message in a chat re-sends the whole conversation, and every request lists every tool with its description and arguments. A few habits keep the bill (and the context window) small.

**One rule, bulk changes, per chat.** Give a chat one rule to apply ("cut every card over 4 mana that doesn't ramp or draw"), let the assistant gather everything that matches, and have it apply the lot in a **single** `edit_deck` call (up to 100 changes at once). Then start a **new chat** for the next rule. Fifty small edits across fifty calls cost far more than one batch, and a long chat keeps paying for everything said earlier.

More habits:

- **Start a new chat for a new job.** Old tool results stay in the conversation and are re-read on every turn. Don't carry a finished deck review into the next task.
- **Use a Read-only token for research.** Read-only tokens aren't given the write tools, so the tool list the assistant has to carry is shorter on every request.
- **Don't re-fetch after an edit.** `edit_deck` already returns the updated deck, so there's no need to ask for `get_deck` again.
- **Ask for what you need.** "The ten cheapest upgrades" beats "list everything". Tools page their results (`limit`, `offset`, `page`), and anything over `MCP_MAX_RESPONSE_CHARS` (60,000 characters) is cut with a note saying so.
- **Use ids when you have them.** `deck_id`, `row_id` and `card_id` skip the name look-ups (one to three extra API calls per card). `get_deck` and `find_card` print the ids you need.
- **Keep the compact view.** `get_deck` defaults to a short text list; `format: json` returns every field of every row and is much larger. `get_card` shows 15 printings by default, `deck_health` leaves out mana base packages unless you ask, and `list_api_endpoints` takes a `filter`, so use it instead of listing all endpoints.
- **Turn off previews once you trust it.** With **Preview changes before saving** on (the default), each change is two calls: a dry run, then the real one. Off, the assistant makes the change straight away. Leave it on while you learn what the assistant does; switch it off for routine edits. Deleting or replacing data through `call_api` still needs `confirm: true`, and deck edits still save a version.
- **Say what you want done, not how.** The assistant already knows the tools. Lengthy instructions on which tool to call add tokens without adding accuracy.

## Tools

Every token gets the read tools:

| Tool | What it does |
| --- | --- |
| `search_cards`, `get_card` | Card data, legality, printings and prices; how many you own |
| `list_decks`, `get_deck` | Your decks and their full lists, with row ids |
| `deck_health` | Health report, Commander bracket and (optionally) mana base packages |
| `check_decklist` | Compare any pasted list or deck URL with your collection and see the cost to finish |
| `shopping_list` | What your decks need that you don't own |
| `search_collection`, `find_card` | What you own, and where each copy is |
| `list_locations`, `location_contents` | Boxes and binders, and what is in them |
| `pull_list`, `put_away_list` | Where to find a deck's cards, and where they go back |
| `list_api_endpoints` | Every other endpoint the token can reach |

Full access adds the write tools: `create_deck`, `edit_deck`, `apply_mana_package`, `move_cards` and `add_price_watch`. `call_api` reaches any other exposed endpoint (writes only with Full access).

## Safety

- **Previews.** By default write tools run as a dry run first and return exactly what would change. Turn this off in Settings → MCP server (Full access only) to let the assistant act immediately.
- **Deck versions.** Every deck edit and mana base change saves a version first. Restore it from the deck's **History**.
- **Confirmation.** Deleting, or replacing the collection, through `call_api` always needs `confirm: true`, whatever the preview setting.
- **Read-only tokens** can look things up only, enforced by the API as well as by the tool list.
- **What is never exposed.** Admin, account, sign-in and API key routes, and the MCP token settings themselves. Paths are checked so that `..`, encoded dots and backslashes can't be used to reach them.
- **Two secrets.** The sidecar proves where it's calling from with an internal secret shared with the API (generated into the data volume on first start), and says who it acts for with the user's token. A token on its own opens nothing on the public API.
- **Backups** leave MCP tokens out, like API keys. After a restore, save a new token.

## Configuration

Set these under `environment:` on the `deck-lotus-mcp` service (`MCP_PUBLIC_URL` and `MCP_INTERNAL_SECRET` are already passed through from `.env`).

| Variable | Default | |
| --- | --- | --- |
| `MCP_PUBLIC_URL` | `http://<host>:3001/mcp` | The URL assistants connect to, shown in Settings. |
| `MCP_INTERNAL_SECRET` | generated | Shared with the API. Set on both containers only to manage it yourself. |
| `DECK_LOTUS_API_URL` | `http://deck-lotus:3000` | Where the API is. |
| `MCP_PORT` | `3001` | Port the server listens on (in compose, this is the host port). |
| `MCP_SECRET_FILE` | `/data/mcp-internal.secret` | Where the generated secret is read from. |
| `MCP_API_TIMEOUT_MS` | `60000` | How long to wait for the API before giving up. |
| `MCP_MAX_RESPONSE_CHARS` | `60000` | Longest tool result sent back; longer is cut with a note. |
| `MCP_TIMING_LOG` | on | `off` stops the one-line-per-request timing log. |
| `MCP_SLOW_MS` | `2000` | Timing lines over this start with `SLOW`. |

**Reading the timing log.** Each request logs a line like:

```
mcp tools/call edit_deck user=alice 812ms (auth 6ms, api 3 calls 790ms, mcp 16ms) | GET /api/decks/12 95ms, ...
```

`auth` is the token check, `api` the calls made to Deck Lotus, `mcp` everything else. Tokens are never logged. Check it with `docker compose logs deck-lotus-mcp`.

## Troubleshooting

- **"Not running" in Settings.** The container hasn't checked in. Run `docker compose up -d` and check `docker compose logs deck-lotus-mcp`.
- **401 / "token not accepted".** The token was replaced or removed. Copy the current one from Settings.
- **403 "read-only".** The token is Read-only; switch it to Full access in Settings.
- **503 or "not reachable".** The API is starting, or still importing card data on first boot. Try again in a few minutes.
- **"Cannot read the internal secret".** The MCP container can't see the data volume. It needs `deck-lotus-data` mounted at `/data` read-only, as in `docker-compose.yml`.
- **claude.ai can't connect.** The connector URL needs a public HTTPS address, not `localhost` or a LAN IP.

## For developers

```
mcp/
  src/server.js         HTTP server, auth check, per-request timing
  src/tools.js          the tools
  src/routeManifest.js  which API routes are read, full or excluded
  src/path.js           rejects paths that change when normalised
  src/api.js            calls the API with the secret and the user's token
  src/format.js         keeps results small, says when something was cut
  src/timing.js         the timing log line
  test/                 node --test
```

- **Adding an API route?** Classify it in `src/routeManifest.js` as `read`, `full` or excluded. `test/routeManifest.test.js` fails until you do. Read-only POSTs must also be listed in `shared/mcp.js`.
- **Adding a write tool?** Use the `write(...)` helper and the `dryRun` argument from `registerTools`, so it follows the token's preview setting and is left out for Read-only tokens.
- **Tests.** From the repo root: `npm test`, or `node --test mcp/test/*.test.js` for just these.
