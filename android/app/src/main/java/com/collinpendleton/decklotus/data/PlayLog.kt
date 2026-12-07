package com.collinpendleton.decklotus.data

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import java.io.File
import java.io.IOException
import java.util.UUID

// ---- Wire models for the play log (src/routes/playLogs.js) ----

/** One entry of a game's life history, as sent in `life_log`. [t] is seconds into the game. */
@Serializable
data class LifeLogEntry(
    val t: Long,
    val player: Int,
    val kind: String,
    val delta: Int,
    val value: Int,
    val from: Int? = null,
    val which: Int? = null,
)

/**
 * The body of `POST /api/decks/:id/games`. The server reads result through notes and ignores
 * the rest; source, duration_seconds, life_log, match_id and game_number are for servers that
 * know them (migration 041). Field names live here and in [gameRequest] only.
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
    /** ISO time the game ended, so a game sent late keeps its time. */
    @SerialName("played_at") val playedAt: String? = null,
    val format: String? = null,
    /** No default, so it's always sent (defaults aren't encoded). */
    val source: String,
    @SerialName("duration_seconds") val durationSeconds: Long? = null,
    @SerialName("life_log") val lifeLog: List<LifeLogEntry>? = null,
    @SerialName("match_id") val matchId: String? = null,
    @SerialName("game_number") val gameNumber: Int? = null,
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

/** The request for [summary] with the sheet's [extras], played (ended) at [endedAt] ms. */
fun gameRequest(summary: GameSummary, extras: LogExtras, endedAt: Long, format: String? = null): GameRequest = GameRequest(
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
    playedAt = java.time.Instant.ofEpochMilli(endedAt).toString(),
    format = format,
    source = "counter",
    durationSeconds = summary.durationSeconds,
    lifeLog = summary.lifeLog.map { LifeLogEntry(it.at / 1000, it.player, it.kind, it.delta, it.value, it.from, it.which) },
    matchId = summary.matchId,
    gameNumber = summary.gameNumber,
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

// ---- Games waiting to be sent ----

/** A logged game not sent yet. [owner] is the server and account it belongs to ([cacheDirName]). */
@Serializable
data class PendingGame(val id: String, val deckId: Int, val deckName: String, val request: GameRequest, val createdAt: Long, val owner: String = "")

sealed interface GameSend {
    /** Every game went; [sent] of them (by deck id). [dropped] ones the server refused for good. */
    data class Done(val sent: List<PendingGame>, val dropped: List<Pair<PendingGame, String>>) : GameSend
    data class Waiting(val message: String, val sent: List<PendingGame> = emptyList()) : GameSend
}

/**
 * Logged games on their way to the server. Each is written to disk before it's sent, so a game
 * logged offline (or with the app killed mid-send) goes later. A game the server refuses outright
 * (its deck was deleted, say) is dropped rather than retried forever.
 */
class GameLogQueue(private val file: File, private val send: suspend (deckId: Int, GameRequest) -> Unit) {
    private val json = Json { ignoreUnknownKeys = true; explicitNulls = false; coerceInputValues = true }
    private val lock = Mutex()
    private val _pending = MutableStateFlow(read())
    val pending: StateFlow<List<PendingGame>> = _pending.asStateFlow()

    private fun read(): List<PendingGame> = try {
        if (file.exists()) json.decodeFromString<List<PendingGame>>(file.readText()) else emptyList()
    } catch (_: Exception) {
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
        val g = PendingGame(UUID.randomUUID().toString(), deckId, deckName, request, now, owner)
        write(read() + g)
        g
    }

    /** Sends every waiting game, oldest first; stops at the first one that can't go yet. */
    suspend fun flush(owner: String): GameSend = lock.withLock {
        val sent = mutableListOf<PendingGame>()
        val dropped = mutableListOf<Pair<PendingGame, String>>()
        for (g in read().filter { it.owner == owner }) {
            try {
                send(g.deckId, g.request)
                sent += g
            } catch (e: ApiException) {
                // Signed out, or the server is busy or broken: try later
                if (e.code == 401 || e.code == 408 || e.code == 429 || e.code >= 500 || e.code == 0) {
                    return GameSend.Waiting(e.message ?: "Server error", sent)
                }
                dropped += g to (e.message ?: "Refused")
            } catch (e: IOException) {
                return GameSend.Waiting(OFFLINE_MESSAGE, sent)
            }
            write(read().filterNot { it.id == g.id })
        }
        GameSend.Done(sent, dropped)
    }
}
