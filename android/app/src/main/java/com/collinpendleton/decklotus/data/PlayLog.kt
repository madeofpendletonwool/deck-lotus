package com.collinpendleton.decklotus.data

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.buildJsonArray
import java.io.File
import java.io.IOException
import java.util.UUID

// ---- Wire models for the play log (src/routes/playLogs.js) ----

/**
 * A game's timeline as sent in `life_log`, the shape shared/lifeCounter.js `lifeLog()` makes:
 * `{ v: 1, start, players: [name], events: [[sec, playerIndex, kind, d, v, sourceIndex?, cmdIndex?]] }`.
 * Kinds use the web's names: "life", the counter names, and "cmd" for commander damage.
 */
@Serializable
data class LifeLog(
    /** Always 1 for now; no default, so it is always encoded. */
    val v: Int,
    val start: Int,
    val players: List<String>,
    val events: List<JsonArray>,
    /** Per-player starting life, when they differ (Archenemy). */
    val starts: List<Int>? = null,
)

/** [events] (the counter's log) in the web's compact form. */
fun lifeLog(start: Int, players: List<String>, events: List<LifeEvent>, starts: List<Int>? = null): LifeLog = LifeLog(
    v = 1,
    start = start,
    starts = starts,
    players = players,
    events = events.map { e ->
        buildJsonArray {
            add(JsonPrimitive((e.at + 500) / 1000))
            add(JsonPrimitive(e.player))
            add(JsonPrimitive(if (e.kind == "commander") "cmd" else e.kind))
            // Something that happened, rather than a number changing, says what in place of the change
            add(if (e.delta != 0) JsonPrimitive(e.delta) else e.note?.let(::JsonPrimitive) ?: JsonNull)
            add(if (e.delta != 0) JsonPrimitive(e.value) else if (e.kind == "blessing") JsonPrimitive(e.value == 1) else JsonNull)
            if (e.from != null) {
                add(JsonPrimitive(e.from))
                add(JsonPrimitive(e.which ?: 0))
            }
        }
    },
)

/**
 * The body of `POST /api/decks/:id/games`, the same as shared/lifeCounter.js `summarize()` sends.
 * source through client_ref are the life counter fields (migration 041); servers without it
 * ignore them. Field names live here and in [gameRequest] only.
 */
@Serializable
data class GameRequest(
    val result: String,
    val players: Int,
    val seat: Int? = null,
    val opponents: List<OpponentSummary> = emptyList(),
    val mulligans: Int? = null,
    val turns: Int? = null,
    val how: String? = null,
    val tags: List<String> = emptyList(),
    @SerialName("mvp_cards") val mvpCards: List<String> = emptyList(),
    val notes: String? = null,
    /** ISO time the game started, so a game sent late keeps its time. */
    @SerialName("played_at") val playedAt: String? = null,
    val format: String? = null,
    /** No default, so it's always sent (defaults aren't encoded). */
    val source: String,
    @SerialName("duration_seconds") val durationSeconds: Long? = null,
    @SerialName("life_log") val lifeLog: LifeLog? = null,
    @SerialName("match_id") val matchId: String? = null,
    @SerialName("game_number") val gameNumber: Int? = null,
    /** The counter's id for the game: sending it again returns the game already logged, so a retry can't double up. */
    @SerialName("client_ref") val clientRef: String? = null,
)

/** How a game was won or lost; the server keeps only these (shared/playStats.js GAME_TAGS). */
val GAME_TAGS = listOf(
    "combat" to "Combat",
    "combo" to "Combo",
    "commander-damage" to "Commander damage",
    "alt-win" to "Alt win",
    "drain" to "Burn / drain",
    "poison" to "Poison",
    "mill" to "Mill",
    "concede" to "Concede",
    "screw" to "Mana screw",
    "flood" to "Flood",
    "time" to "Time",
)

/** What the end-of-game sheet adds to (or changes in) the counter's summary. */
data class LogExtras(
    val result: String,
    val tags: List<String>,
    val how: String,
    val mulligans: Int? = null,
    val mvp: List<String> = emptyList(),
    val notes: String = "",
)

/** The request for [summary] with the sheet's [extras]. */
fun gameRequest(summary: GameSummary, extras: LogExtras): GameRequest = GameRequest(
    result = extras.result,
    players = summary.players,
    seat = summary.seat,
    opponents = summary.opponents.map { it.copy(name = it.name.trim(), deck = it.deck.trim()) },
    mulligans = extras.mulligans,
    turns = summary.turns,
    how = extras.how.trim().ifEmpty { null },
    tags = extras.tags,
    mvpCards = extras.mvp.map { it.trim() }.filter { it.isNotEmpty() },
    notes = extras.notes.trim().ifEmpty { null },
    playedAt = java.time.Instant.ofEpochMilli(summary.startedAt).toString(),
    format = summary.format,
    source = "counter",
    durationSeconds = summary.durationSeconds,
    lifeLog = summary.lifeLog,
    matchId = summary.matchId,
    gameNumber = summary.gameNumber,
    clientRef = summary.clientRef,
)

@Serializable
data class LoggedGame(
    val id: Int,
    @SerialName("deck_id") val deckId: Int = 0,
    @SerialName("played_at") val playedAt: String? = null,
    val format: String? = null,
    val result: String = "",
    val players: Int = 2,
    val seat: Int? = null,
    val opponents: List<OpponentSummary> = emptyList(),
    val mulligans: Int? = null,
    val turns: Int? = null,
    val how: String? = null,
    val tags: List<String> = emptyList(),
    val notes: String? = null,
    /** Life counter games (migration 041); older servers leave these out. */
    val source: String? = null,
    @SerialName("duration_seconds") val durationSeconds: Long? = null,
    @SerialName("match_id") val matchId: String? = null,
    @SerialName("game_number") val gameNumber: Int? = null,
)

@Serializable
data class DeckGames(val games: List<LoggedGame> = emptyList())

@Serializable
internal data class LoggedGameResponse(val game: LoggedGame)

@Serializable
data class PlaySuggestion(val value: String, val colors: String = "", val count: Int = 0, val logged: Boolean = false)

@Serializable
internal data class PlaySuggestions(val suggestions: List<PlaySuggestion> = emptyList())

/** Wins, losses and draws, and the win rate (draws count as games, not wins). */
data class Record(val wins: Int, val losses: Int, val draws: Int) {
    val games get() = wins + losses + draws
    val winRate: Double? get() = if (games == 0) null else wins.toDouble() / games
}

fun record(games: List<LoggedGame>) = Record(games.count { it.result == "win" }, games.count { it.result == "loss" }, games.count { it.result == "draw" })

/** GET /api/play/games: every game logged, and the decks they were logged to. */
@Serializable
data class PlayHistory(val decks: List<PlayDeck> = emptyList(), val games: List<LoggedGame> = emptyList())

@Serializable
data class PlayDeck(val id: Int, val name: String, val format: String? = null, @SerialName("image_url") val imageUrl: String? = null)

/** A plane, phenomenon or scheme from /api/cards/variant/:kind. [event]: an Unknown Event or joke plane, left out of the deck. */
@Serializable
data class VariantCard(
    val id: Int,
    val name: String,
    @SerialName("type_line") val typeLine: String? = null,
    @SerialName("oracle_text") val oracleText: String? = null,
    val phenomenon: Boolean = false,
    val ongoing: Boolean = false,
    val event: Boolean = false,
    @SerialName("image_url") val imageUrl: String? = null,
    @SerialName("large_image_url") val largeImageUrl: String? = null,
    @SerialName("art_crop_url") val artCropUrl: String? = null,
) {
    fun toTableCard() = TableCard(id, name, typeLine.orEmpty(), oracleText.orEmpty(), largeImageUrl ?: imageUrl, artCropUrl)
}

@Serializable
internal data class VariantCards(val cards: List<VariantCard> = emptyList())

/** One of the most played commanders: its name, color identity (WUBRG letters) and art. */
@Serializable
data class PopularCommander(val name: String, val colors: String = "", @SerialName("art_crop_url") val art: String? = null)

@Serializable
internal data class PopularCommanders(val cards: List<PopularCommander> = emptyList())

/** Your record against one opponent (by name), from your logged games. */
data class VersusRecord(val name: String, val wins: Int, val losses: Int, val draws: Int)

/** Records against each of [names] in [games], matched without regard to case. */
fun versus(games: List<LoggedGame>, names: List<String>): List<VersusRecord> = names.filter { it.isNotBlank() }.distinct().map { n ->
    val met = games.filter { g -> g.opponents.any { it.name.equals(n, ignoreCase = true) } }
    VersusRecord(n, met.count { it.result == "win" }, met.count { it.result == "loss" }, met.count { it.result == "draw" })
}

// ---- Games waiting to be sent ----

/**
 * A logged game not sent yet. [owner] is the server and account it belongs to ([cacheDirName]).
 * [request] is the exact body to POST, kept as JSON so a game queued by an older version of the
 * app still reads (and goes) after the request model changes.
 */
@Serializable
data class PendingGame(val id: String, val deckId: Int, val deckName: String, val request: JsonObject, val createdAt: Long, val owner: String = "") {
    val result: String get() = (request["result"] as? JsonPrimitive)?.contentOrNull.orEmpty()
    val turns: Int? get() = (request["turns"] as? JsonPrimitive)?.intOrNull
    val opponents: List<OpponentSummary>
        get() = (request["opponents"] as? JsonArray).orEmpty().mapNotNull { o ->
            (o as? JsonObject)?.let { OpponentSummary(it.text("name"), it.text("deck"), it.text("colors")) }
        }
    /** The counter's id for the game (client_ref), when it came from the counter. */
    val clientRef: String? get() = request.text("client_ref").ifEmpty { null }
}

private fun JsonObject.text(key: String) = (this[key] as? JsonPrimitive)?.contentOrNull.orEmpty()

sealed interface GameSend {
    /** The games that went. [ids] maps each one's client_ref to the server's game id. */
    val sent: List<PendingGame>
    val ids: Map<String, Int>

    /** Every game went; [dropped] ones the server refused for good. */
    data class Done(override val sent: List<PendingGame>, val dropped: List<Pair<PendingGame, String>>, override val ids: Map<String, Int> = emptyMap()) : GameSend
    data class Waiting(val message: String, override val sent: List<PendingGame> = emptyList(), override val ids: Map<String, Int> = emptyMap()) : GameSend
}

/**
 * Logged games on their way to the server. Each is written to disk before it's sent, so a game
 * logged offline (or with the app killed mid-send) goes later. A game the server refuses outright
 * (its deck was deleted, say) is dropped rather than retried forever.
 */
class GameLogQueue(private val file: File, private val send: suspend (deckId: Int, JsonObject) -> Int?) {
    private val json = Json { ignoreUnknownKeys = true; explicitNulls = false; coerceInputValues = true }
    private val lock = Mutex()
    private val _pending = MutableStateFlow(read())
    val pending: StateFlow<List<PendingGame>> = _pending.asStateFlow()

    private fun read(): List<PendingGame> = try {
        if (file.exists()) json.decodeFromString<List<PendingGame>>(file.readText()) else emptyList()
    } catch (_: Exception) {
        // Unreadable: set it aside rather than write over someone's games
        file.renameTo(File(file.path + ".unreadable-" + System.currentTimeMillis()))
        emptyList()
    }

    private fun write(games: List<PendingGame>) {
        try {
            file.parentFile?.mkdirs()
            val tmp = File(file.path + ".tmp")
            tmp.writeText(json.encodeToString(games))
            tmp.renameTo(file)
        } catch (_: IOException) {
            // Kept in memory until the app closes
        }
        _pending.value = games
    }

    suspend fun enqueue(owner: String, deckId: Int, deckName: String, request: GameRequest, now: Long = System.currentTimeMillis()): PendingGame = lock.withLock {
        val body = json.encodeToJsonElement(GameRequest.serializer(), request).jsonObject
        val g = PendingGame(UUID.randomUUID().toString(), deckId, deckName, body, now, owner)
        write(read() + g)
        g
    }

    /** Takes a game that hasn't gone yet back out of the queue (logging undone). True if it was there. */
    suspend fun remove(clientRef: String): Boolean = lock.withLock {
        val all = read()
        val left = all.filterNot { it.clientRef == clientRef }
        if (left.size != all.size) write(left)
        left.size != all.size
    }

    /** Adds [fields] (details added after the game) to a game still waiting. True if it was there. */
    suspend fun update(clientRef: String, fields: JsonObject): Boolean = lock.withLock {
        val all = read()
        if (all.none { it.clientRef == clientRef }) return false
        write(all.map { if (it.clientRef == clientRef) it.copy(request = JsonObject(it.request + fields)) else it })
        true
    }

    /** Sends every waiting game, oldest first; stops at the first one that can't go yet. */
    suspend fun flush(owner: String): GameSend = lock.withLock {
        val sent = mutableListOf<PendingGame>()
        val ids = mutableMapOf<String, Int>()
        val dropped = mutableListOf<Pair<PendingGame, String>>()
        for (g in read().filter { it.owner == owner }) {
            try {
                val id = send(g.deckId, g.request)
                sent += g
                if (id != null) g.clientRef?.let { ids[it] = id }
            } catch (e: ApiException) {
                // Signed out, or the server is busy or broken: try later
                if (e.code == 401 || e.code == 408 || e.code == 429 || e.code >= 500 || e.code == 0) {
                    return GameSend.Waiting(e.message ?: "Server error", sent, ids)
                }
                dropped += g to (e.message ?: "Refused")
            } catch (e: IOException) {
                return GameSend.Waiting(OFFLINE_MESSAGE, sent, ids)
            }
            write(read().filterNot { it.id == g.id })
        }
        GameSend.Done(sent, dropped, ids)
    }
}
