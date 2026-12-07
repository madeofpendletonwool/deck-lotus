package com.collinpendleton.decklotus.data

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.FlowPreview
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.debounce
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import java.io.File
import java.io.IOException

/** Everything the life counter keeps on the phone: the game in progress, the last setup, and whether it's showing. */
@Serializable
data class TableState(
    val table: Table? = null,
    val setup: Setup = Setup(),
    val open: Boolean = false,
)

/** How the last attempt to send logged games went. */
sealed interface SendNote {
    data class Sent(val count: Int) : SendNote
    data class Queued(val message: String) : SendNote
    data class Refused(val message: String) : SendNote
}

/**
 * The life counter's game, kept on disk after every change so it outlives the app being killed
 * or restarted, and the logged games waiting to be sent.
 */
@OptIn(FlowPreview::class)
class TableStore(
    private val file: File,
    private val queue: GameLogQueue,
    private val auth: AuthStore,
    private val changes: Changes,
    private val scope: CoroutineScope,
) {
    private val json = Json { ignoreUnknownKeys = true; explicitNulls = false; coerceInputValues = true }
    private val _state = MutableStateFlow(read())
    val state: StateFlow<TableState> = _state.asStateFlow()
    val pending get() = queue.pending
    private val _note = MutableStateFlow<SendNote?>(null)
    val note: StateFlow<SendNote?> = _note.asStateFlow()

    init {
        // Written shortly after each change; a burst of taps is one write
        scope.launch { _state.drop(1).debounce(250).collect { save(it) } }
    }

    private fun read(): TableState = try {
        if (file.exists()) json.decodeFromString<TableState>(file.readText()) else TableState()
    } catch (_: Exception) {
        TableState()
    }

    private suspend fun save(s: TableState) = withContext(Dispatchers.IO) {
        try {
            file.parentFile?.mkdirs()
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
        scope.launch { save(s) }
    }

    private fun now() = System.currentTimeMillis()

    fun show(open: Boolean = true) = _state.update { it.copy(open = open) }

    /** Opens the counter set up for one of your decks (from a deck's menu). */
    fun playDeck(deckId: Int, deckName: String, art: String?, commander: Boolean) = _state.update { s ->
        val setup = s.setup.copy(
            deckId = deckId, deckName = deckName, deckArt = art, me = s.setup.me ?: 0,
            commander = commander, life = if (commander) 40 else if (s.setup.life == 40) 20 else s.setup.life,
        )
        // A game in progress stays; the deck applies to the next one
        s.copy(setup = setup, open = true)
    }

    fun updateSetup(setup: Setup) = _state.update { it.copy(setup = setup) }

    fun start(setup: Setup, myName: String?) = _state.update {
        val s = setup.normalized()
        it.copy(setup = s, table = Table(newGame(s, now(), myName)))
    }

    fun dispatch(action: CounterAction) = _state.update { s -> s.table?.let { s.copy(table = it.apply(action, now())) } ?: s }

    fun undo() = table { it.undo() }
    fun pause() = table { it.pause(now()) }
    fun resume() = table { it.resume(now()) }
    fun nextGame() = table { it.next(now()) }

    /** Back to setup, the game thrown away. */
    fun discard() = _state.update { it.copy(table = null) }

    /** Leaves the counter; the game stays for later unless it's over and dealt with. */
    fun close() = _state.update { s ->
        val t = s.table
        s.copy(open = false, table = if (t != null && t.game.over && t.logHandled) null else t?.pause(now()))
    }

    fun skipLog() = table { it.copy(logHandled = true) }

    /** Turns the chess clock on or off; not something to undo. */
    fun setClock(on: Boolean) = table { it.copy(game = it.game.copy(clock = on)) }

    private fun table(f: (Table) -> Table) = _state.update { s -> s.table?.let { s.copy(table = f(it)) } ?: s }

    private fun owner(): String? = auth.account?.let { cacheDirName(it.serverUrl, it.username) }

    /** Saves the game to the deck's play log: queued on the phone first, then sent. */
    fun log(deckId: Int, deckName: String, request: GameRequest) {
        val owner = owner() ?: return
        table { it.copy(logHandled = true, logged = true) }
        scope.launch {
            withContext(Dispatchers.IO) { queue.enqueue(owner, deckId, deckName, request) }
            flush()
        }
    }

    /** Sends any games waiting. Safe to call often. */
    fun flush() {
        val owner = owner() ?: return
        if (queue.pending.value.none { it.owner == owner }) return
        scope.launch {
            val r = withContext(Dispatchers.IO) { queue.flush(owner) }
            val sent = when (r) {
                is GameSend.Done -> r.sent
                is GameSend.Waiting -> r.sent
            }
            sent.map { it.deckId }.distinct().forEach { changes.emit(Change.Deck(it, emptyMap())) }
            _note.value = when {
                r is GameSend.Waiting -> SendNote.Queued(r.message)
                r is GameSend.Done && r.dropped.isNotEmpty() -> SendNote.Refused(r.dropped.first().second)
                else -> SendNote.Sent(sent.size)
            }
        }
    }

    fun clearNote() {
        _note.value = null
    }

    /** Games waiting for [deckId] on this account. */
    fun pendingFor(list: List<PendingGame>, deckId: Int): List<PendingGame> {
        val owner = owner() ?: return emptyList()
        return list.filter { it.deckId == deckId && it.owner == owner }
    }
}
