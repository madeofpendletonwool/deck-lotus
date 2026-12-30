package com.collinpendleton.decklotus.data

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.FlowPreview
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.debounce
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.io.File
import java.io.IOException
import java.util.UUID
import kotlin.random.Random

/** Someone you've played against: the decks (commanders) they've brought, most recent first. */
@Serializable
data class KnownOpponent(
    val name: String,
    val decks: List<String> = emptyList(),
    /** Colors (WUBRG letters) and art for each of [decks], when known. */
    val colors: Map<String, String> = emptyMap(),
    val art: Map<String, String> = emptyMap(),
    val games: Int = 0,
    val last: Long = 0,
    /** The partner each of [decks] was played with, when it was a pair (its colors and art are in [colors] and [art]). */
    val partners: Map<String, String> = emptyMap(),
) {
    /** Their last commander (and partner), for when they sit down again. */
    val usual: CommanderPick? get() = decks.firstOrNull()?.let(::pick)

    fun pick(deck: String): CommanderPick {
        val partner = partners[deck]
        return CommanderPick(deck, colors[deck].orEmpty(), art[deck], partner?.let { CommanderPick(it, colors[it].orEmpty(), art[it]) })
    }
}

/** A commander chosen for a seat: its name, colors and art, and the partner played with it. */
data class CommanderPick(val name: String, val colors: String, val art: String?, val partner: CommanderPick? = null)

/** One of your decks, as the counter needs it. */
@Serializable
data class DeckRef(val id: Int, val name: String, val art: String? = null, val colors: String = "", val commander: Boolean = true)

/** Everything the life counter keeps on the phone. */
@Serializable
data class TableState(
    val table: Table? = null,
    /** The table as last set up: opening the counter deals it again. */
    val setup: Setup = Setup(),
    val open: Boolean = false,
    val known: List<KnownOpponent> = emptyList(),
    /** The deck you played last, for your seat when you open the counter without picking one. */
    val lastDeck: DeckRef? = null,
    /** Server ids of recently logged games, by client_ref, so details can be added or the log undone. */
    val sentIds: Map<String, Int> = emptyMap(),
)

/** What happened to the game that just ended, for the card on the end screen. */
sealed interface LogStatus {
    val ref: String
    val deckName: String

    /** Logging in a moment (time to undo a mis-tap first). */
    data class Soon(override val ref: String, override val deckName: String, val at: Long) : LogStatus
    data class Logged(override val ref: String, override val deckName: String) : LogStatus
    /** Saved on the phone; goes when there's a connection. */
    data class Queued(override val ref: String, override val deckName: String) : LogStatus
    data class Refused(override val ref: String, override val deckName: String, val message: String) : LogStatus
}

/** How long a finished game waits before it's logged, so an undo can catch a mis-tap. */
const val LOG_GRACE_MS = 2_500L

/**
 * The life counter's game, kept on disk after every change so it outlives the app being killed
 * or restarted; the table to deal next time; and the logging of finished games, which happens by
 * itself a moment after a game ends.
 */
@OptIn(FlowPreview::class)
class TableStore(
    private val root: File,
    private val queue: GameLogQueue,
    private val api: Api,
    private val auth: AuthStore,
    private val changes: Changes,
    private val scope: CoroutineScope,
) {
    private val json = Json { ignoreUnknownKeys = true; explicitNulls = false; coerceInputValues = true }
    /** Whose game this is; each account has its own. */
    private var whose = auth.owner
    private val _state = MutableStateFlow(read(whose))
    val state: StateFlow<TableState> = _state.asStateFlow()
    val pending get() = queue.pending
    private val _status = MutableStateFlow<LogStatus?>(null)
    val status: StateFlow<LogStatus?> = _status.asStateFlow()
    /** Your logged games, loaded when the counter opens: records against opponents. */
    private val _history = MutableStateFlow<List<LoggedGame>>(emptyList())
    val history: StateFlow<List<LoggedGame>> = _history.asStateFlow()

    private var autoLog: Job? = null
    /** Games whose logging was undone before the server's id came back: deleted when it does. */
    private val unlogged = mutableSetOf<String>()

    init {
        // Written shortly after each change; a burst of taps is one write
        scope.launch { _state.drop(1).debounce(250).collect { if (it === _state.value) save(whose, it) } }
        scope.launch { changes.events.collect { if (it == Change.Session) switchAccount() } }
        // A game that ended just before the app was killed still gets logged
        afterChange()
    }

    /** Someone signed in or out: their table, not the last person's. */
    private fun switchAccount() {
        val next = auth.owner
        if (next == whose) return
        val before = _state.value
        val last = whose
        scope.launch { save(last, before) }
        autoLog?.cancel()
        autoLog = null
        _status.value = null
        _history.value = emptyList()
        unlogged.clear()
        whose = next
        _state.value = read(next)
    }

    private fun read(owner: String?): TableState = try {
        val file = accountFile(root, owner, "table.json")
        if (file?.exists() == true) json.decodeFromString<TableState>(file.readText()).let { s -> s.copy(table = s.table?.withoutTurns()) } else TableState()
    } catch (_: Exception) {
        TableState()
    }

    private suspend fun save(owner: String?, s: TableState) = withContext(Dispatchers.IO) {
        try {
            val file = accountFile(root, owner, "table.json") ?: return@withContext
            val tmp = File(file.path + ".tmp")
            tmp.writeText(json.encodeToString(TableState.serializer(), s))
            tmp.renameTo(file)
        } catch (_: IOException) {
            // The game goes on; it just won't survive a restart
        }
    }

    /** Writes now, for when the app is going to the background. */
    fun saveNow() {
        val s = _state.value
        val owner = whose
        scope.launch { save(owner, s) }
    }

    private fun now() = System.currentTimeMillis()

    // ---- Opening and dealing ----

    /** The setup with your seat holding your last deck, when it has none. */
    private fun withMyDeck(s: TableState): Setup {
        val setup = s.setup
        val last = s.lastDeck
        return if (setup.me != null && setup.deckId == null && last != null) setup.myDeck(last) else setup
    }

    /** Opens the counter straight onto a table: the game in progress, or the last table dealt fresh. */
    fun open(myName: String?) {
        _state.update { s ->
            val setup = withMyDeck(s)
            s.copy(open = true, setup = setup, table = s.table ?: Table(newGame(setup, now(), myName)))
        }
        afterChange()
        retryArt()
        loadPopular()
    }

    fun close() {
        _state.update { s ->
            val t = s.table
            // A finished game that's been dealt with goes; the next open deals the table fresh
            s.copy(open = false, table = if (t != null && t.game.over && t.logHandled) null else t?.pause(now()))
        }
    }

    /**
     * Opens the counter with [deck] at your seat ("Play" on a deck). A game that hasn't started
     * is dealt again; one in progress keeps going with the deck swapped in at your seat.
     */
    fun playDeck(deck: DeckRef, myName: String?) {
        _state.update { s ->
            // A 60-card deck isn't played at a Commander table, and the other way round
            val setup = s.setup.myDeck(deck).let {
                when {
                    !deck.commander && it.format == TableFormat.COMMANDER -> it.withFormat(TableFormat.CONSTRUCTED)
                    deck.commander && it.format == TableFormat.CONSTRUCTED -> it.withFormat(TableFormat.COMMANDER)
                    else -> it
                }
            }
            val t = s.table
            val fresh = t == null || t.game.over || t.game.untouched
            val table = if (fresh) Table(newGame(setup, now(), myName)) else t!!.edit { g ->
                val me = g.me ?: return@edit g
                g.editPlayer(me) { it.copy(deck = deck.name, deckId = deck.id, art = deck.art, deckColors = deck.colors) }
            }
            s.copy(open = true, setup = setup, lastDeck = deck, table = table)
        }
    }

    /** Your seat plays [deck] from now on (picked from your panel). */
    fun setMyDeck(deck: DeckRef) {
        _state.update { s ->
            val t = s.table
            val me = t?.game?.me ?: s.setup.me
            val table = t?.edit { g -> if (me == null) g else g.editPlayer(me) { it.copy(deck = deck.name, deckId = deck.id, art = deck.art, deckColors = deck.colors) } }
            s.copy(setup = s.setup.myDeck(deck), lastDeck = deck, table = table)
        }
    }

    /**
     * Your seat plays deck [id]: straight away with what's known, then with its commander's art
     * and colors once the deck loads. [open]: also opens the counter ("Play" on a deck).
     */
    fun pickMyDeck(id: Int, name: String, commander: Boolean, open: Boolean, myName: String?) {
        val known = _state.value.lastDeck?.takeIf { it.id == id }
        val quick = known ?: DeckRef(id, name, null, "", commander)
        if (open) playDeck(quick, myName) else setMyDeck(quick)
        scope.launch {
            val d = try {
                withContext(Dispatchers.IO) { api.deck(id) }
            } catch (_: Exception) {
                return@launch
            }
            setMyDeck(deckRefOf(d))
        }
    }

    /** Deals a fresh game from [setup] (a new table size, format or clock). */
    fun deal(setup: Setup, myName: String?) {
        _state.update { s -> s.copy(setup = setup.normalized(), table = Table(newGame(setup, now(), myName))) }
        afterChange()
    }

    fun updateSetup(setup: Setup) = _state.update { it.copy(setup = setup) }

    // ---- Playing ----

    fun dispatch(action: CounterAction) {
        _state.update { s -> s.table?.let { s.copy(table = it.apply(action, now())) } ?: s }
        if (action is CounterAction.Swap) syncSetup()
        afterChange()
    }

    fun undo() {
        table { it.undo() }
        afterChange()
    }

    fun pause() = table { it.pause(now()) }
    fun resume() = table { it.resume(now()) }

    /** The next game: of the match, or the same table again. */
    fun nextGame() {
        table { it.next(now()) }
        afterChange()
    }

    /** Changes a player's name, deck, art or partner: not an undo step, and kept for next time. */
    fun edit(i: Int, f: (Player) -> Player) {
        table { t -> t.edit { it.editPlayer(i, f) } }
        syncSetup()
    }

    private fun table(f: (Table) -> Table) = _state.update { s -> s.table?.let { s.copy(table = f(it)) } ?: s }

    private fun syncSetup() = _state.update { s -> s.table?.let { s.copy(setup = setupFrom(it.game, s.setup)) } ?: s }

    // ---- Logging ----

    private fun owner(): String? = auth.owner

    /**
     * Logging happens by itself: a moment after a game with your deck ends it goes to the deck's
     * play log. A game that's reopened (undone) after being logged is taken back out.
     */
    private fun afterChange() {
        val t = _state.value.table ?: return
        val g = t.game
        val ref = gameRef(g)
        if (!g.over) {
            autoLog?.cancel()
            autoLog = null
            if (_status.value?.ref == ref) _status.value = null
            if (t.logged) unlog(ref, g.myDeckId)
            return
        }
        if (t.logHandled || g.myDeckId == null || g.me == null || owner() == null) return
        if (autoLog?.isActive == true && _status.value?.ref == ref) return
        val deckName = g.players[g.me].deck.ifBlank { "your deck" }
        _status.value = LogStatus.Soon(ref, deckName, now() + LOG_GRACE_MS)
        autoLog?.cancel()
        autoLog = scope.launch {
            delay(LOG_GRACE_MS)
            logNow(null)
        }
    }

    /** Logs the finished game now, with [extras] from the details form if any. */
    fun logNow(extras: LogExtras?) {
        autoLog?.cancel()
        autoLog = null
        val t = _state.value.table ?: return
        val g = t.game
        val summary = summarize(g) ?: return
        val deckId = g.myDeckId ?: return
        val owner = owner() ?: return
        // Logged once already; "Log it" after a skip or undo still logs
        if (t.logged) return
        val deckName = g.me?.let { g.players[it].deck }?.ifBlank { null } ?: "your deck"
        val request = gameRequest(summary, extras ?: LogExtras(summary.result, summary.tags, summary.how))
        table { it.copy(logHandled = true, logged = true) }
        remember(g)
        _status.value = LogStatus.Queued(summary.clientRef, deckName)
        unlogged -= summary.clientRef
        scope.launch {
            withContext(Dispatchers.IO) { queue.enqueue(owner, deckId, deckName, request) }
            flush()
        }
    }

    /** Leaves this game out of the log (and stops it being logged). */
    fun skipLog() {
        autoLog?.cancel()
        autoLog = null
        table { it.copy(logHandled = true) }
        _status.value = null
    }

    /** "Undo" on the logged card: the game stays over, but out of the play log. */
    fun undoLog() {
        val t = _state.value.table ?: return
        autoLog?.cancel()
        autoLog = null
        if (t.logged) unlog(gameRef(t.game), t.game.myDeckId)
        table { it.copy(logHandled = true, logged = false) }
        _status.value = null
    }

    /** Takes a logged game back out of the play log: still queued, it's dropped; sent, it's deleted. */
    private fun unlog(ref: String, deckId: Int?) {
        table { it.copy(logged = false, logHandled = false) }
        scope.launch {
            if (withContext(Dispatchers.IO) { queue.remove(ref) }) return@launch
            val id = _state.value.sentIds[ref]
            if (id == null || deckId == null) {
                // Still on its way: deleted once the server says what it's called
                unlogged += ref
                return@launch
            }
            try {
                api.deleteGame(deckId, id)
                _state.update { it.copy(sentIds = it.sentIds - ref) }
                changes.emit(Change.Deck(deckId, emptyMap()))
                loadHistory()
            } catch (_: IOException) {
                unlogged += ref
            }
        }
    }

    /** Adds the details form's [extras] to the game just logged (or about to be). */
    fun addDetails(extras: LogExtras) {
        val t = _state.value.table ?: return
        val g = t.game
        val ref = gameRef(g)
        if (!t.logged) {
            logNow(extras)
            return
        }
        val fields = JsonObject(
            buildMap {
                put("result", JsonPrimitive(extras.result))
                put("tags", JsonArray(extras.tags.map(::JsonPrimitive)))
                put("how", JsonPrimitive(extras.how.trim()))
                extras.mulligans?.let { put("mulligans", JsonPrimitive(it)) }
                put("mvp_cards", JsonArray(extras.mvp.map { JsonPrimitive(it.trim()) }.filter { it.content.isNotEmpty() }))
                put("notes", JsonPrimitive(extras.notes.trim()))
            },
        )
        val deckId = g.myDeckId ?: return
        scope.launch {
            if (withContext(Dispatchers.IO) { queue.update(ref, fields) }) return@launch
            val id = _state.value.sentIds[ref] ?: return@launch
            try {
                api.updateGame(deckId, id, fields)
                changes.emit(Change.Deck(deckId, emptyMap()))
            } catch (_: IOException) {
                // Kept on the end screen; the game itself is logged
            }
        }
    }

    /** Sends any games waiting. Safe to call often. */
    fun flush() {
        val owner = owner() ?: return
        if (queue.pending.value.none { it.owner == owner }) return
        scope.launch {
            val before = _state.value.sentIds
            val r = withContext(Dispatchers.IO) { queue.flush(owner) }
            // A game logged again after an undo whose delete never reached the server: the server
            // answers with the game it already has (same client_ref), so bring that one up to date
            r.sent.forEach { p ->
                val ref = p.clientRef ?: return@forEach
                val id = r.ids[ref] ?: return@forEach
                if (before[ref] == id && ref !in unlogged) {
                    try {
                        api.updateGame(p.deckId, id, p.request)
                    } catch (_: IOException) {
                    }
                }
            }
            if (r.ids.isNotEmpty()) _state.update { s -> s.copy(sentIds = (s.sentIds + r.ids).entries.toList().takeLast(30).associate { it.toPair() }) }
            r.sent.map { it.deckId }.distinct().forEach { changes.emit(Change.Deck(it, emptyMap())) }
            // Undone while it was on its way
            r.sent.forEach { p ->
                val ref = p.clientRef ?: return@forEach
                val id = r.ids[ref]
                if (ref in unlogged && id != null) {
                    unlogged -= ref
                    try {
                        api.deleteGame(p.deckId, id)
                    } catch (_: IOException) {
                    }
                }
            }
            val current = _status.value
            if (current != null) {
                val sentNow = r.sent.any { it.clientRef == current.ref }
                _status.value = when {
                    sentNow -> LogStatus.Logged(current.ref, current.deckName)
                    r is GameSend.Done && r.dropped.any { it.first.clientRef == current.ref } ->
                        LogStatus.Refused(current.ref, current.deckName, r.dropped.first { it.first.clientRef == current.ref }.second)
                    else -> current
                }
            }
            if (r.sent.isNotEmpty()) loadHistory()
        }
    }

    /** Games waiting for [deckId] on this account. */
    fun pendingFor(list: List<PendingGame>, deckId: Int): List<PendingGame> {
        val owner = owner() ?: return emptyList()
        return list.filter { it.deckId == deckId && it.owner == owner }
    }

    // ---- What the counter remembers ----

    /** Remembers the opponents of a logged game: their names and what they played. */
    private fun remember(g: GameState) {
        val me = g.me ?: return
        _state.update { s ->
            var known = s.known
            g.players.forEachIndexed { i, p ->
                if (i == me || p.name.isBlank() || p.name == "Player ${i + 1}") return@forEachIndexed
                known = known.learn(
                    p.name, p.deck, p.deckColors, p.art?.takeIf { it.startsWith("http") }, now(),
                    partner = if (p.partner) p.commanderName(1)?.let { CommanderPick(it, p.partnerColors, p.partnerArt?.takeIf { a -> a.startsWith("http") }) } else null,
                )
            }
            val mine = g.players[me]
            val last = mine.deckId?.let { DeckRef(it, mine.deck, mine.art?.takeIf { a -> a.startsWith("http") } ?: s.lastDeck?.art, mine.deckColors, g.commander) }
            s.copy(known = known, lastDeck = last ?: s.lastDeck)
        }
    }

    /** Loads your logged games: who you've played (and with what), and your records against them. */
    fun loadHistory() {
        scope.launch {
            val h = try {
                withContext(Dispatchers.IO) { api.playHistory() }
            } catch (_: IOException) {
                return@launch
            } catch (_: Exception) {
                return@launch
            }
            _history.value = h.games
            _state.update { s ->
                var known = s.known
                h.games.sortedBy { it.playedAt.orEmpty() }.forEach { game ->
                    game.opponents.forEach { o -> if (o.name.isNotBlank()) known = known.learn(o.name, o.deck, o.colors, null, 0, count = false) }
                }
                // Games counted from the server rather than this phone
                known = known.map { k -> k.copy(games = maxOf(k.games, h.games.count { g -> g.opponents.any { it.name.equals(k.name, true) } })) }
                val latest = h.games.maxByOrNull { it.playedAt.orEmpty() }
                val lastDeck = s.lastDeck ?: latest?.let { game ->
                    h.decks.firstOrNull { it.id == game.deckId }?.let { d ->
                        DeckRef(d.id, d.name, d.imageUrl?.replace("/normal/", "/art_crop/"), "", d.format?.contains("commander", true) != false)
                    }
                }
                s.copy(known = known, lastDeck = lastDeck)
            }
        }
    }

    // ---- Planechase and Archenemy decks ----

    private val cardPools = mutableMapOf<String, List<TableCard>>()
    private val decks = mutableMapOf<String, ArrayDeque<TableCard>>()
    private val cardDir = File(root, "table-cards")

    // ---- Commanders ----

    /** Commanders still waiting for their art: (seat, name, partner?). */
    private val artWanted = java.util.Collections.synchronizedSet(mutableSetOf<Triple<Int, String, Boolean>>())

    /**
     * Looks up art for every commander at the table that has none (unless "No art" was chosen):
     * ones picked offline, typed in, or remembered without art.
     */
    fun retryArt() {
        val g = _state.value.table?.game ?: return
        val wanted = artWanted.toSet() + g.players.flatMapIndexed { i, p ->
            if (i == g.me || p.artOff) emptyList()
            else listOfNotNull(
                Triple(i, p.deck, false).takeIf { p.deck.isNotBlank() && p.art == null },
                Triple(i, p.partnerDeck, true).takeIf { p.partner && p.partnerDeck.isNotBlank() && p.partnerArt == null },
            )
        }
        wanted.forEach { (i, name, second) -> findArt(i, name, second) }
    }

    private val _popular = MutableStateFlow<List<CommanderPick>>(emptyList())
    /** The most played commanders, with art: from the server, kept on the phone for offline. Empty until known. */
    val popular: StateFlow<List<CommanderPick>> = _popular.asStateFlow()

    /** Loads [popular]: the copy on the phone first, then the server's. */
    fun loadPopular() {
        if (_popular.value.isNotEmpty()) return
        scope.launch {
            val cache = File(cardDir, "popular-commanders.json")
            val serializer = ListSerializer(PopularCommander.serializer())
            withContext(Dispatchers.IO) { runCatching { json.decodeFromString(serializer, cache.readText()) }.getOrNull() }
                ?.let { list -> _popular.value = list.map { CommanderPick(it.name, it.colors, it.art) } }
            try {
                val fresh = withContext(Dispatchers.IO) { api.popularCommanders(24) }
                if (fresh.isNotEmpty()) {
                    _popular.value = fresh.map { CommanderPick(it.name, it.colors, it.art) }
                    withContext(Dispatchers.IO) {
                        cardDir.mkdirs()
                        cache.writeText(json.encodeToString(serializer, fresh))
                    }
                }
            } catch (_: Exception) {
                // Offline, or a server without the list: the copy on the phone (or the picker's own) does
            }
        }
    }

    /**
     * Seat [i] plays [pick] (and its partner, if it came as a pair). However it was picked (a
     * search, a typed name, someone's usual, a suggestion), a commander without art gets its art
     * from the card data as soon as there's a connection.
     */
    fun setCommander(i: Int, pick: CommanderPick) {
        val commanderFormat = _state.value.table?.game?.commander == true
        edit(i) {
            val pair = pick.partner
            // A photo of their own stays; another card's art goes with the old commander
            it.copy(deck = pick.name, deckColors = pick.colors, art = pick.art ?: it.art?.takeIf { a -> !a.startsWith("http") }, artOff = false).let { q ->
                if (pair == null) q else q.copy(partner = commanderFormat, partnerDeck = pair.name, partnerColors = pair.colors, partnerArt = pair.art)
            }
        }
        if (pick.art == null || pick.colors.isEmpty()) findArt(i, pick.name, second = false)
        pick.partner?.let { if (it.art == null || it.colors.isEmpty()) findArt(i, it.name, second = true) }
    }

    /** The second of seat [i]'s partner commanders; null takes it away. */
    fun setPartner(i: Int, pick: CommanderPick?) {
        edit(i) { it.copy(partnerDeck = pick?.name.orEmpty(), partnerColors = pick?.colors.orEmpty(), partnerArt = pick?.art) }
        if (pick != null && (pick.art == null || pick.colors.isEmpty())) findArt(i, pick.name, second = true)
    }

    /** Looks [name] up in the card data and fills in seat [i]'s art and colors, if it still plays it. */
    private fun findArt(i: Int, name: String, second: Boolean) {
        val want = Triple(i, name, second)
        artWanted += want
        scope.launch {
            val hit = try {
                withContext(Dispatchers.IO) { commanderCard(name) }
            } catch (_: Exception) {
                // No connection: tried again when the counter opens or games are sent
                return@launch
            }
            artWanted -= want
            if (hit == null) return@launch
            val art = hit.imageUrl?.let { u -> if ("/normal/" in u) u.replace("/normal/", "/art_crop/") else u }
            val colors = costColors(hit.colors ?: hit.manaCost)
            // "atraxa" typed and entered becomes Atraxa, Praetors' Voice
            val full = if (hit.name.contains(name.trim(), ignoreCase = true)) hit.name else name
            edit(i) { p ->
                when {
                    !second && p.deck.equals(name, true) -> p.copy(deck = full, art = p.art ?: art, deckColors = p.deckColors.ifEmpty { colors })
                    second && p.partnerDeck.equals(name, true) -> p.copy(partnerDeck = full, partnerArt = p.partnerArt ?: art, partnerColors = p.partnerColors.ifEmpty { colors })
                    else -> p
                }
            }
        }
    }

    /** The card called [name] (exactly, if there is one; otherwise the best legendary match), with an image. */
    suspend fun commanderCard(name: String): CardSearchHit? {
        val legendary = api.searchCards(name, 8, type = "Legendary").filter { it.imageUrl != null }
        legendary.firstOrNull { it.name.equals(name, true) }?.let { return it }
        val any = api.searchCards(name, 8).filter { it.imageUrl != null }
        return any.firstOrNull { it.name.equals(name, true) } ?: legendary.firstOrNull() ?: any.firstOrNull()
    }

    /** Planes and phenomena (Planechase) or schemes (Archenemy), from the card data; cached on the phone. */
    private suspend fun pool(kind: String): List<TableCard> {
        cardPools[kind]?.let { return it }
        val cache = File(cardDir, "$kind.json")
        val serializer = ListSerializer(TableCard.serializer())
        val fetched = try {
            withContext(Dispatchers.IO) {
                api.variantCards(kind).filterNot { it.event }.map { it.toTableCard() }
            }.also { list ->
                withContext(Dispatchers.IO) {
                    cardDir.mkdirs()
                    cache.writeText(json.encodeToString(serializer, list))
                }
            }
        } catch (_: Exception) {
            withContext(Dispatchers.IO) { runCatching { json.decodeFromString(serializer, cache.readText()) }.getOrDefault(emptyList()) }
        }
        if (fetched.isNotEmpty()) cardPools[kind] = fetched
        return fetched
    }

    private suspend fun draw(kind: String): TableCard? {
        val deck = decks.getOrPut(kind) { ArrayDeque() }
        if (deck.isEmpty()) deck.addAll(pool(kind).shuffled(Random(now())))
        return deck.removeFirstOrNull()
    }

    /** Planeswalks to the next plane of a shuffled planar deck. */
    fun planeswalk(onEmpty: () -> Unit = {}) {
        scope.launch {
            val card = draw("planes")
            if (card == null) onEmpty() else dispatch(CounterAction.Planeswalk(card))
        }
    }

    /** Sets the next scheme of a shuffled scheme deck in motion. */
    fun nextScheme(onEmpty: () -> Unit = {}) {
        scope.launch {
            val card = draw("schemes")
            if (card == null) onEmpty() else dispatch(CounterAction.SetScheme(card))
        }
    }

    // ---- Art from the phone ----

    /** Copies a photo picked from the gallery into the app (scaled down), returning a file:// URI for a panel. */
    suspend fun savePhoto(context: Context, uri: Uri): String? = withContext(Dispatchers.IO) {
        try {
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            context.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
            var sample = 1
            while (bounds.outWidth / (sample * 2) >= 1400 && bounds.outHeight / (sample * 2) >= 900) sample *= 2
            val bitmap = context.contentResolver.openInputStream(uri)?.use {
                BitmapFactory.decodeStream(it, null, BitmapFactory.Options().apply { inSampleSize = sample })
            } ?: return@withContext null
            val dir = File(root, "table-art").apply { mkdirs() }
            val out = File(dir, UUID.randomUUID().toString() + ".jpg")
            out.outputStream().use { bitmap.compress(Bitmap.CompressFormat.JPEG, 85, it) }
            bitmap.recycle()
            out.toURI().toString()
        } catch (_: Exception) {
            null
        }
    }
}

/** [d] as your seat plays it: the commander's art and the deck's color identity. */
fun deckRefOf(d: DeckDetail): DeckRef {
    val commanders = d.cards.filter { it.commander }
    val main = d.cards.filter { it.board == "mainboard" }
    val identity = (commanders.ifEmpty { main }).flatMap { (it.colorIdentity ?: it.colors).orEmpty().toList() }.filter { it in "WUBRG" }.toSet()
    val art = (commanders.firstOrNull() ?: main.maxByOrNull { it.cmc ?: 0.0 })?.imageUrl?.replace("/normal/", "/art_crop/")
    val commander = d.format?.let { deckFormat(it)?.commander } ?: commanders.isNotEmpty()
    return DeckRef(d.id, d.name, art, "WUBRG".filter { it in identity }, commander)
}

/** WUBRG letters in a mana cost ("{2}{U}{R}" → "UR"): a card's colors, near enough for its tones. */
fun costColors(cost: String?): String = "WUBRG".filter { c -> cost.orEmpty().contains(c) }

/** [this] setup with your seat playing [deck]. */
fun Setup.myDeck(deck: DeckRef): Setup =
    copy(deckId = deck.id, deckName = deck.name, deckArt = deck.art, deckColors = deck.colors, seats = normalized().seats.let { s -> me?.let { m -> s.toMutableList().also { it[m] = it[m].copy(art = null) } } ?: s })

private val PLACEHOLDER_NAME = Regex("Player \\d+")

/** [this] list knowing [name] played [deck], most recently met first. */
fun List<KnownOpponent>.learn(
    name: String, deck: String, colors: String, art: String?, at: Long, count: Boolean = true, partner: CommanderPick? = null,
): List<KnownOpponent> {
    val n = name.trim()
    // "Player 3" is a seat nobody named, not someone to remember
    if (n.isEmpty() || PLACEHOLDER_NAME.matches(n)) return this
    val old = firstOrNull { it.name.equals(n, ignoreCase = true) } ?: KnownOpponent(n)
    // A logged pair reads "Tymna the Weaver & Thrasios, Triton Hero"
    val split = deck.split(" & ").map { it.trim() }.filter { it.isNotEmpty() }
    val d = if (partner == null && split.size == 2) split[0] else deck.trim()
    val second = partner ?: if (split.size == 2 && d == split[0]) CommanderPick(split[1], "", null) else null
    // A pair's logged colors are both partners' together: no good for the first alone, unless nothing better is known
    val ownColors = partner != null || split.size != 2 || old.colors[d] == null
    var colorMap = if (d.isNotEmpty() && colors.isNotBlank() && ownColors) old.colors + (d to colors) else old.colors
    var artMap = if (d.isNotEmpty() && art != null) old.art + (d to art) else old.art
    second?.let { s ->
        if (s.colors.isNotBlank()) colorMap = colorMap + (s.name to s.colors)
        s.art?.let { artMap = artMap + (s.name to it) }
    }
    val updated = old.copy(
        decks = if (d.isEmpty()) old.decks else (listOf(d) + old.decks.filterNot { it.equals(d, true) }).take(6),
        colors = colorMap,
        art = artMap,
        partners = if (d.isEmpty()) old.partners else if (second != null) old.partners + (d to second.name) else old.partners - d,
        games = old.games + if (count) 1 else 0,
        last = maxOf(old.last, at),
    )
    return (listOf(updated) + filterNot { it.name.equals(n, ignoreCase = true) || PLACEHOLDER_NAME.matches(it.name) }).sortedByDescending { it.last }.take(40)
}
