package com.collinpendleton.decklotus.data

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.Serializable

data class DeckListState(
    val decks: List<DeckListItem> = emptyList(),
    /** By deck id. Arrives after the list, since it takes longer to work out. */
    val ownership: Map<Int, DeckOwnership> = emptyMap(),
    val loaded: Boolean = false,
    val loading: Boolean = false,
    val refreshing: Boolean = false,
    val error: String? = null,
    /** Offline: this is the copy saved then (ms), not the server's. */
    val savedAt: Long? = null,
)

/** What's kept of the deck list for offline use. */
@Serializable
data class SavedDeckList(val decks: List<DeckListItem>, val ownership: Map<Int, DeckOwnership> = emptyMap())

/** What's kept of one deck for offline use. */
@Serializable
data class SavedDeck(
    val detail: DeckDetail,
    val report: DeckReport? = null,
    val price: DeckPrice? = null,
    val legality: List<FormatLegality>? = null,
)

/** One deck: its cards, and how they stand against your collection. */
data class DeckState(
    val id: Int,
    val detail: DeckDetail? = null,
    val report: DeckReport? = null,
    val price: DeckPrice? = null,
    /** Every format, as the server checks them. */
    val legality: List<FormatLegality>? = null,
    val loading: Boolean = true,
    val refreshing: Boolean = false,
    val error: String? = null,
    /** An edit didn't save; the deck is reloaded as the server has it. Cleared once shown. */
    val saveError: String? = null,
    /** Offline: this is the copy saved then (ms), not the server's. */
    val savedAt: Long? = null,
)

/**
 * Your decks, shared by every screen that shows them. Any change to your collection or to a deck
 * marks the numbers stale: decks on screen reload at once, the others when next opened.
 *
 * Edits to a deck's cards show at once and are saved one at a time per deck, in order. The
 * server's copy of the deck is only shown again once every edit has gone.
 */
class DeckStore(private val api: Api, private val changes: Changes, private val cache: OfflineCache, private val scope: CoroutineScope) {
    private val _list = MutableStateFlow(DeckListState())
    val list: StateFlow<DeckListState> = _list.asStateFlow()
    private var listJob: Job? = null

    private val decks = HashMap<Int, MutableStateFlow<DeckState>>()
    private val stale = HashSet<Int>()
    private val jobs = HashMap<Int, Job>()

    // Only touched on the main thread.
    private val locks = HashMap<Int, Mutex>()
    private val pending = HashMap<Int, Int>()
    /** Cards whose copies the unsaved edits may move, by deck. */
    private val touched = HashMap<Int, MutableMap<Int, String>>()

    /** Decks deleted but not yet sent, so the deletion can be undone; with where they were in the list. */
    private val deleting = HashMap<Int, Pair<Job, DeckListItem?>>()

    init {
        scope.launch {
            changes.events.collect { c ->
                when (c) {
                    Change.Session -> {
                        listJob?.cancel()
                        jobs.values.forEach { it.cancel() }
                        jobs.clear()
                        decks.clear()
                        stale.clear()
                        deleting.values.forEach { it.first.cancel() }
                        deleting.clear()
                        _list.value = DeckListState()
                    }
                    // Owning more or fewer copies changes what every deck is missing
                    is Change.Collection -> invalidate(null)
                    // Copies one deck takes or gives back change what the others can pull
                    is Change.Deck -> invalidate(c.deckId, othersStale = true)
                }
            }
        }
    }

    /**
     * Reloads the list if it was loaded, and [deckId] (or every deck) now if on screen, later if not.
     * [othersStale] also has every other deck reload when next opened.
     */
    private fun invalidate(deckId: Int?, othersStale: Boolean = false) {
        if (_list.value.loaded) refreshList()
        for ((id, f) in decks) {
            if (deckId != null && id != deckId) {
                if (othersStale) stale += id
                continue
            }
            if (f.subscriptionCount.value > 0) load(id) else stale += id
        }
    }

    fun loadListIfNeeded() {
        if (!_list.value.loaded && !_list.value.loading) refreshList()
    }

    fun refreshList(pullToRefresh: Boolean = false) {
        listJob?.cancel()
        _list.update { it.copy(loading = true, refreshing = pullToRefresh, error = null) }
        listJob = scope.launch {
            // The saved copy straight away while the server's comes, so a cold start isn't a spinner
            val primed = if (!_list.value.loaded) cache.load(OfflineCache.DECKS, SavedDeckList.serializer()) else null
            primed?.let { sv ->
                _list.update { if (it.loaded) it else it.copy(decks = sv.value.decks.filterNot { d -> d.id in deleting }, ownership = sv.value.ownership, loaded = true) }
            }
            try {
                val list = api.decks().filterNot { it.id in deleting }
                _list.update { it.copy(decks = list, loaded = true, loading = false, refreshing = false, savedAt = null) }
                runCatching { api.deckSummaries() }.onSuccess { o -> _list.update { it.copy(ownership = o) } }
                _list.value.let { cache.save(OfflineCache.DECKS, SavedDeckList.serializer(), SavedDeckList(it.decks, it.ownership)) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                // Offline: the copy saved last time, unless the server's is already showing
                val saved = if (e.isOffline && (primed != null || !_list.value.loaded || _list.value.savedAt != null)) primed ?: cache.load(OfflineCache.DECKS, SavedDeckList.serializer()) else null
                _list.update {
                    if (saved != null) {
                        it.copy(
                            decks = saved.value.decks.filterNot { d -> d.id in deleting }, ownership = saved.value.ownership,
                            loaded = true, loading = false, refreshing = false, savedAt = saved.at,
                        )
                    } else {
                        it.copy(loading = false, refreshing = false, error = e.userMessage("Couldn't load your decks"))
                    }
                }
            }
        }
    }

    /** One deck, loading it the first time and whenever it went stale while off screen. */
    fun observe(id: Int): StateFlow<DeckState> {
        val f = flow(id)
        if (f.value.detail == null && jobs[id]?.isActive != true || stale.remove(id)) load(id)
        return f
    }

    private fun flow(id: Int) = decks.getOrPut(id) { MutableStateFlow(DeckState(id)) }

    fun load(id: Int, pullToRefresh: Boolean = false) {
        val f = flow(id)
        stale -= id
        jobs[id]?.cancel()
        f.update { it.copy(loading = true, refreshing = pullToRefresh, error = null) }
        jobs[id] = scope.launch {
            // The saved copy first, if nothing is showing yet; the server's replaces it
            val primed = if (f.value.detail == null && (pending[id] ?: 0) == 0) cache.load(OfflineCache.deck(id), SavedDeck.serializer()) else null
            primed?.let { sv ->
                val d = sv.value
                f.update { if (it.detail != null) it else it.copy(detail = d.detail, report = d.report, price = d.price, legality = d.legality) }
            }
            try {
                // The deck itself has to arrive; the rest only adds to it, so a failure there keeps
                // what was shown before.
                coroutineScope {
                    val d = async { api.deck(id) }
                    val r = async { runCatching { api.deckReport(id) }.getOrNull() }
                    val p = async { runCatching { api.deckPrice(id) }.getOrNull() }
                    val l = async { runCatching { api.deckLegality(id) }.getOrNull() }
                    val detail = d.await()
                    val report = r.await()
                    val price = p.await()
                    val legality = l.await()
                    f.update {
                        it.copy(
                            // An edit made while this loaded is newer than what came back
                            detail = if ((pending[id] ?: 0) > 0) it.detail else detail,
                            report = report ?: it.report, price = price ?: it.price,
                            legality = legality ?: it.legality, loading = false, refreshing = false, savedAt = null,
                        )
                    }
                    f.value.let { cache.save(OfflineCache.deck(id), SavedDeck.serializer(), SavedDeck(detail, it.report, it.price, it.legality)) }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                // Offline: the copy saved last time. It also undoes an edit that couldn't be sent.
                val saved = if (e.isOffline && (pending[id] ?: 0) == 0) primed ?: cache.load(OfflineCache.deck(id), SavedDeck.serializer()) else null
                f.update {
                    if (saved != null) {
                        val d = saved.value
                        it.copy(
                            detail = d.detail, report = d.report, price = d.price, legality = d.legality,
                            loading = false, refreshing = false, error = null, savedAt = saved.at,
                        )
                    } else {
                        it.copy(loading = false, refreshing = false, error = e.userMessage("Couldn't load that deck"))
                    }
                }
            }
        }
    }

    fun clearSaveError(id: Int) = decks[id]?.update { it.copy(saveError = null) }

    // ---- Editing a deck's cards ----

    /**
     * Shows [preview] at once, then sends [request] after the deck's earlier edits. Once none are
     * left, tells the app (which reloads this deck as the server has it).
     */
    private fun edit(deckId: Int, card: DeckCard?, preview: (DeckDetail) -> DeckDetail, request: suspend () -> Unit) {
        val f = flow(deckId)
        f.update { s -> s.copy(detail = s.detail?.let(preview), saveError = null) }
        card?.let { touched.getOrPut(deckId) { mutableMapOf() }[it.cardId] = it.name }
        pending[deckId] = (pending[deckId] ?: 0) + 1
        scope.launch {
            try {
                locks.getOrPut(deckId) { Mutex() }.withLock { request() }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                f.update { it.copy(saveError = e.userMessage("Couldn't save that change")) }
            } finally {
                pending[deckId] = (pending[deckId] ?: 1) - 1
            }
            if (pending[deckId] == 0) {
                val cards = touched.remove(deckId).orEmpty()
                changes.emit(Change.Deck(deckId, cards))
            }
        }
    }

    fun setQuantity(deckId: Int, row: DeckCard, quantity: Int) =
        edit(deckId, row, { it.withQuantity(row.deckCardId, quantity) }) { api.editDeckCard(deckId, row.deckCardId, quantity = quantity) }

    fun moveBoard(deckId: Int, row: DeckCard, board: String) =
        edit(deckId, row, { it.withBoard(row.deckCardId, board) }) { api.editDeckCard(deckId, row.deckCardId, board = board) }

    fun setCommander(deckId: Int, row: DeckCard, commander: Boolean) =
        edit(deckId, null, { it.withCommander(row.deckCardId, commander) }) { api.editDeckCard(deckId, row.deckCardId, commander = commander) }

    fun changePrinting(deckId: Int, row: DeckCard, printing: Printing) =
        edit(deckId, null, { it.withPrinting(row.deckCardId, printing) }) { api.editDeckCard(deckId, row.deckCardId, printingId = printing.id) }

    fun remove(deckId: Int, row: DeckCard) =
        edit(deckId, row, { it.withoutRow(row.deckCardId) }) { api.removeDeckCard(deckId, row.deckCardId) }

    /** Puts a removed row back: its copies, board, commander and proxies. */
    fun restore(deckId: Int, row: DeckCard) =
        edit(deckId, row, { d -> if (d.cards.any { it.deckCardId == row.deckCardId }) d else d.copy(cards = d.cards + row) }) {
            val deck = api.addDeckCard(deckId, row.printingId, row.quantity, row.board, row.commander)
            if (row.proxyQuantity > 0) {
                deck.cards.firstOrNull { it.printingId == row.printingId && it.board == row.board }?.let {
                    api.setDeckCardProxies(deckId, it.deckCardId, row.proxyQuantity)
                }
            }
        }

    /** Adds copies of a printing, waiting for the server (the new row needs its id). */
    suspend fun addCard(deckId: Int, cardId: Int, name: String, printingId: Int, quantity: Int, board: String, commander: Boolean = false) {
        val deck = locks.getOrPut(deckId) { Mutex() }.withLock { api.addDeckCard(deckId, printingId, quantity, board, commander) }
        decks[deckId]?.update { if ((pending[deckId] ?: 0) == 0) it.copy(detail = deck) else it }
        changes.emit(Change.Deck(deckId, mapOf(cardId to name)))
    }

    /** These wait for the server: what they do depends on copies the phone doesn't know about. */
    private suspend fun <T> saved(deckId: Int, card: DeckCard, request: suspend () -> T): T {
        val r = locks.getOrPut(deckId) { Mutex() }.withLock { request() }
        changes.emit(Change.Deck(deckId, mapOf(card.cardId to card.name)))
        return r
    }

    suspend fun copiesOf(deckId: Int, row: DeckCard): DeckCardCopies = api.deckCardCopies(deckId, row.deckCardId)

    suspend fun setOwned(deckId: Int, row: DeckCard, owned: Int, takeFrom: List<Int> = emptyList(), addToCollection: Boolean = false): DeckCardCopies =
        saved(deckId, row) { api.setDeckCardOwned(deckId, row.deckCardId, owned, takeFrom, addToCollection) }.also {
            // Taking copies changes the decks they came from too; buying them, the collection
            takeFrom.forEach { id -> changes.emit(Change.Deck(id, mapOf(row.cardId to row.name))) }
            if (it.added > 0) changes.emit(Change.Collection(mapOf(row.cardId to row.name)))
        }

    suspend fun setProxies(deckId: Int, row: DeckCard, proxied: Int): DeckCardCopies =
        saved(deckId, row) { api.setDeckCardProxies(deckId, row.deckCardId, proxied) }

    // ---- Whole decks ----

    /** Copies no deck is using put in wherever the deck is short; how many. */
    suspend fun claimFree(deckId: Int): Int {
        val n = api.claimFree(deckId)
        if (n > 0) changes.emit(Change.Deck(deckId, null))
        return n
    }

    suspend fun proxies(deckId: Int, missing: Boolean): ProxiesResult {
        val r = api.deckProxies(deckId, if (missing) "missing" else "clear")
        if (r.changed > 0) changes.emit(Change.Deck(deckId))
        return r
    }

    /** A new deck's id. */
    suspend fun create(name: String, format: String, description: String): Int =
        api.createDeck(name, format, description).also { changes.emit(Change.Deck(it)) }

    /** A new deck from a list or a link. */
    suspend fun import(source: String, name: String?, format: String?, ownership: ImportOwnership, exact: Boolean): ImportResult =
        api.importDeck(source, name, format, ownership, exact).also { imported(it) }

    suspend fun precons(): List<Precon> = api.precons()

    suspend fun importPrecon(file: String, name: String?, format: String?, ownership: ImportOwnership, exact: Boolean): ImportResult =
        api.importPrecon(file, name, format, ownership, exact).also { imported(it) }

    /** Adds a list to a deck, once any edits still on their way have been saved. */
    suspend fun addList(deckId: Int, source: String, board: String?, ownership: ImportOwnership): ImportResult {
        val r = locks.getOrPut(deckId) { Mutex() }.withLock { api.addList(deckId, source, board, ownership) }
        decks[deckId]?.update { if ((pending[deckId] ?: 0) == 0) it.copy(detail = r.deck) else it }
        imported(r)
        return r
    }

    private suspend fun imported(r: ImportResult) {
        if (r.addedToInventory > 0) changes.emit(Change.Collection(null))
        changes.emit(Change.Deck(r.deck.id, null))
    }

    suspend fun update(id: Int, name: String, format: String, description: String) {
        val d = api.updateDeck(id, name, format, description)
        decks[id]?.update { it.copy(detail = it.detail?.copy(name = d.name, format = d.format, description = d.description) ?: d) }
        changes.emit(Change.Deck(id))
    }

    /** Takes the deck off the list now and deletes it a little later, unless [undoDelete] comes first. */
    fun deleteLater(id: Int) {
        if (id in deleting) return
        val item = _list.value.decks.firstOrNull { it.id == id }
        _list.update { s -> s.copy(decks = s.decks.filterNot { it.id == id }) }
        val job = scope.launch {
            delay(UNDO_WINDOW_MS)
            // From here on it can't be undone
            deleting.remove(id)
            try {
                api.deleteDeck(id)
                cache.remove(OfflineCache.deck(id))
                cache.remove(OfflineCache.pull(id))
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                // Still there: show it again
            }
            decks.remove(id)
            // Its copies are free again
            changes.emit(Change.Deck(null, null))
        }
        deleting[id] = job to item
    }

    /** False when it's too late: the deck is gone. */
    fun undoDelete(id: Int): Boolean {
        val (job, item) = deleting[id] ?: return false
        job.cancel()
        deleting.remove(id)
        if (item != null) _list.update { s -> s.copy(decks = s.decks + item) }
        return true
    }

    companion object {
        /** A little longer than a short snackbar is shown. */
        const val UNDO_WINDOW_MS = 5_500L
    }
}
