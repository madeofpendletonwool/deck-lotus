# Deck Lotus for Android

Native Kotlin + Jetpack Compose. Lay cards under the camera and they're
identified as soon as they're still, with no button. Your collection and decks
are in the app too, with a page for every card.

## Modules

| Module    | What it is |
|-----------|------------|
| `core`    | Plain Kotlin, shared by the phone and the indexer: the card fingerprint (`CardHasher`), the index file (`CardIndex`), OCR helpers and the identification logic (`Identifier`). |
| `indexer` | Desktop tool. Downloads Scryfall's card list and images, fingerprints every paper printing, and writes `card-index.bin`. Also evaluates accuracy. |
| `app`     | The Android app: CameraX frames, then OpenCV card detection and straightening, then fingerprint plus ML Kit OCR, then the session list. |

## How the app is put together

- **Navigation** (`ui/Nav.kt`, `ui/AppRoot.kt`): the app opens on Decks. The bottom tabs are
  Decks, Collection, Shop and Account. Navigation 3 keeps one back stack per tab, so leaving a tab
  and coming back finds you where you were. Screens are `Route` keys; a screen moves around with
  `nav.push(...)`, `nav.openCard(id)` and `nav.back()`. Tapping the tab you're on goes back to its
  first screen, and back on another tab's first screen goes to Decks. Stacks survive the app being
  killed in the background. Pushed screens slide in from the right (280 ms) and tab switches are
  instant. Predictive back is on (`enableOnBackInvokedCallback`), so the back gesture previews the
  screen underneath.
- **Scan** (`ui/ScanScreen.kt`, `ScanViewModel.kt`): not a tab. It opens full screen over whatever
  you were on, through `LocalScanner.current.open()`. That is the Collection's "Scan cards" button,
  its empty state and menu, and the camera button in Add cards. Back closes it. The scanner (ML Kit,
  OpenCV and the card index) starts the first time Scan opens, not at app start (`ScanViewModel.start()`).
- **Look** (`ui/Theme.kt`, `ui/Common.kt`): the web app's Lotus (dark) and Daylight (light) colours,
  picked in Account (Phone, Dark or Light; kept in the `ui` preferences). Screens are built from
  the shared pieces in `Common.kt`: `LotusScaffold` (large title that collapses on scroll, with
  optional card-art backdrop), `SearchField`, `LotusChip`/`ChipRow`, `Segmented`, `Panel`,
  `EmptyState`, `InlineError`, and shimmer skeletons (`SkeletonList`, `SkeletonGrid`,
  `SkeletonPage`) in place of spinners. Lists and thumbnails use Scryfall's small images
  (`smallImage`), which are about 13 KB each instead of 97 KB.
- **Stores** (`data/CardStore.kt`, `data/DeckStore.kt`): one copy of each card and deck, shared by
  every screen. A screen calls `observe(id)` and collects the flow.
- **Changes** (`data/Changes.kt`): whatever changes data on the server announces it there
  (`Change.Collection`, `Change.Deck`, `Change.Session`), and the stores and the collection list
  catch up. Add a copy on a card page and the collection grid, the deck pages and the deck list's
  ownership numbers all update.
- **Card page** (`ui/CardScreen.kt`): opened from anywhere with `nav.openCard(id, printingId)`.
  It merges double-faced cards' two printing rows into one. Related cards list spellbook cards
  (which open) and the tokens a card makes (which don't: tokens aren't cards on the server).
- **Your copies** (`ui/CopiesSheet.kt`, `data/Copies.kt`, `data/CopyStore.kt`): tap a copy on a card
  page to change how many there are, remove them, or switch finish. With condition and language,
  or storage locations, turned on (Account, or the sheet offers it) each stack of identical copies
  gets its condition, language and location, and "Changes apply to n of m" splits some copies off
  into their own stack (`PATCH /api/copies/stacks/:id`). A new location can be made from the
  picker. The copy rows on the card page say where each stack is.
- **Storage locations** (`ui/LocationsScreen.kt`): from the Collection menu. Binders, boxes and
  deck boxes (one level of nesting) with their copies and value, and "Not put away"; each opens to
  the copies in it (read from `GET /api/inventory/index`), with rename and delete. With locations
  on, the scan screen has "Put them in", the location scanned copies go in.
- **Decks** (`ui/DecksScreen.kt`, `ui/DeckScreen.kt`, `ui/DeckStatsView.kt`): the list searches,
  sorts and filters by format, with cubes kept apart. A deck shows as a list, as pictures, as stats
  (curve, colours, types, price, legality), and as what's missing: copies to buy and copies of
  yours to pull from the collection. The stats are worked out on the phone (`data/DeckMath.kt`).
- **Deck editing** (`ui/DeckFormScreen.kt`, `ui/AddCardsScreen.kt`, `ui/DeckCardSheet.kt`): make a
  deck (empty or from a pasted list), rename it or change its format, delete it (with Undo).
  Add cards by search, or from a card page with "Add to deck". Tapping a card in a deck opens a
  sheet to change its copies, board, commander, printing, proxies and which copies are yours.
  Card edits show at once and are saved in order per deck (`DeckStore`, `data/DeckEdits.kt`);
  removing one offers Undo. Every edit sends `Change.Deck` with the cards whose copies moved, so
  the deck list, the collection and card pages catch up.
- **Shop** (`ui/ShopScreen.kt`, `data/ShoppingStore.kt`, `data/Shopping.kt`): the third tab.
  Pick decks and cubes to shop for and see every card they still need, merged (one row per card,
  with how many each deck wants), priced, and sorted by price, name, set, or the fewest store
  binders that hold everything. Cards over a price cap can be left off. Tick cards off as you find
  them (hold the tick to count copies); ticks, decks picked and sort are kept on the phone per
  server and account, and drop off once no deck needs the card. "Add found cards" puts the ticked
  copies in the collection (`POST /api/inventory/bulk-add`) and, if asked, into the decks that
  wanted them. The list shares as text. A deck's Missing view has "Shop", which opens this tab
  for that deck alone (`LocalTabs` in `ui/Nav.kt` switches tabs).
- **Deck extras**: the Stats view lists the tokens the deck's cards make (`GET /api/decks/:id/tokens`).
  The deck menu has "Share link" (the web page's public link, `POST /api/decks/:id/share`) and
  "Sample hand" (`ui/SampleHandScreen.kt`, `data/SampleHand.kt`): seven cards from the main deck,
  London mulligans (tap cards to put on the bottom), and drawing on.
- **Account**: the theme, switches for condition and language and for storage locations
  (`/api/copies/settings`), and a link to the web app for what the phone doesn't do.
- **Collection** (`ui/CollectionScreen.kt`, `CollectionViewModel.kt`, `data/CollectionTools.kt`):
  search, sort (including Recent, newest copies first) and filter your cards. The menu has Sets and
  "Share collection as text", one line per printing and finish (`GET /api/inventory/index`).
- **Sets** (`ui/SetsScreen.kt`, `data/Sets.kt`): how much of each set you own, what your copies are
  worth, and a set's cards as a grid with the missing ones dimmed (`/api/exchange/sets`). The menu
  counts any printing of a card, or variants and promos too, and shares a set's missing cards.
- **Pull list** (`ui/PullListScreen.kt`, `data/PullList.kt`): from a deck's menu. The copies the
  deck holds and where each one is, by storage location, then set and number, ticked off as you
  pull them; "Put away" is the reverse. Ticks are kept on the phone per deck (`PullTicks`).
- **Offline** (`data/OfflineCache.kt`): the collection list, deck list, decks, card pages, pull
  lists and shopping list are saved as JSON in the app's files folder after each load, one folder
  per server and account, deleted on sign-out. The saved copy also shows straight away while the
  server's is fetched, so opening the app or a deck isn't a spinner. With no connection the app shows the saved copy
  with a note saying when it was saved; searching and filtering the collection then happens on the
  phone. Nothing is queued: a change made offline fails with "Can't reach the server" and goes
  back. Decks and cards are only saved once opened, and the oldest go past 40 decks and 80 cards.

Unit tests for the app's model code: `./gradlew :app:testDebugUnitTest`.

## How a scan works

1. Every camera frame (1080p) is searched for a card-shaped quadrilateral.
2. Once the card has been still for 3 frames, it's warped flat to 976×1362.
3. Two DCT fingerprints are taken (art box plus whole card, 192 bits) in
   both orientations and compared against every printing in the index. That's
   about 110k entries, brute force, in a couple of ms.
4. ML Kit reads only the name bar and the bottom-left collector line
   (`123/280 R`, `NEO • EN`). The collector line separates reprints that share
   art; the name is the fallback when the picture match is unsure.
5. The same card lying there isn't counted again. Once no card has been seen
   for a few frames, the scanner re-arms, so repeat copies count.

## Release builds

Every merge to `main` that touches `android/`, and a weekly run on Mondays for newly
released cards, builds a signed release APK (`.github/workflows/android.yml`). It's
published to the `android-latest` GitHub release, always at the same URL:

    https://github.com/madeofpendletonwool/deck-lotus/releases/download/android-latest/deck-lotus.apk

Each build has a higher `versionCode`, so it installs over the last one. The release key is
in the repo's Actions secrets (`ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`,
`ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`). Keep a backup of the keystore: a phone won't
update an app signed with a different key. Builds made without it (debug, or a local
release build) are signed with the debug key and won't install over a CI build without
uninstalling first.

Release builds are shrunk by R8 and debug builds aren't. Code that a library finds by name can be
removed without any error until it's used, so after adding or updating a library, try the release
build (`./gradlew :app:assembleRelease`) and scan a card with it. What must be kept is listed in
`app/proguard-rules.pro`.

The workflow reuses the last release's `card-index.bin` (`indexer build --reuse FILE`), so
only cards new since then are downloaded and fingerprinted. Run the workflow by hand with
**full_index** to fingerprint everything again, for example after changing `CardHasher`.

## Build the card index

The app needs `card-index.bin` (about 6 MB, holds every paper printing):

```sh
cd android
./gradlew :indexer:installDist
./indexer/build/install/indexer/bin/indexer build          # about 15 min the first time, then cached
```

That writes `app/src/main/assets/card-index.bin`, which gets bundled into the
APK. To try a new index without reinstalling, push it instead. The pushed copy
wins over the bundled one:

```sh
adb push app/src/main/assets/card-index.bin /sdcard/Android/data/com.collinpendleton.decklotus.debug/files/card-index.bin
```

Cached downloads live in `indexer-cache/` (gitignored). `--reuse app/src/main/assets/card-index.bin`
rebuilds from an existing index in seconds, fetching only printings it doesn't have.

## Measure accuracy

```sh
./indexer/build/install/indexer/bin/indexer eval --index app/src/main/assets/card-index.bin --samples 500
```

This takes Scryfall's larger images, roughs them up like a phone camera would
(corner error, blur, glare, lighting, noise), and reports how often the picture
match alone gets the right card and printing. Use it before and after touching
`CardHasher` or `Identifier.Thresholds`. Changing the hash means bumping
`CardHasher.VERSION` and rebuilding the index.

Real failures beat synthetic ones: on the scan screen, long-press the status line
(or, in debug builds, pick **Scanner diagnostics** from the tray's menu) and tap
**Save frame** after a miss. Release builds show no diagnostics unless you long-press. Frames land in
`/sdcard/Android/data/com.collinpendleton.decklotus.debug/files/captures/`.

## Run it

```sh
./gradlew :app:installDebug
```

Scanning tips: a plain mid-tone or coloured mat (not black, not white), even
light, and the phone 20–30 cm above the cards. The lightning button turns on
the torch. Sleeve glare is the main thing that hurts recognition.
