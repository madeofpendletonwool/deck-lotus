package com.collinpendleton.decklotus.data

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class DeckListState(
    val decks: List<DeckListItem> = emptyList(),
    /** By deck id. Arrives after the list, since it takes longer to work out. */
    val ownership: Map<Int, DeckOwnership> = emptyMap(),
    val loaded: Boolean = false,
    val loading: Boolean = false,
    val refreshing: Boolean = false,
    val error: String? = null,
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
)

/**
 * Your decks, shared by every screen that shows them. Any change to your collection or to a deck
 * marks the numbers stale: decks on screen reload at once, the others when next opened.
 */
class DeckStore(private val api: Api, changes: Changes, private val scope: CoroutineScope) {
    private val _list = MutableStateFlow(DeckListState())
    val list: StateFlow<DeckListState> = _list.asStateFlow()
    private var listJob: Job? = null

    private val decks = HashMap<Int, MutableStateFlow<DeckState>>()
    private val stale = HashSet<Int>()
    private val jobs = HashMap<Int, Job>()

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
                        _list.value = DeckListState()
                    }
                    // Owning more or fewer copies changes what every deck is missing
                    is Change.Collection -> invalidate(null)
                    is Change.Deck -> invalidate(c.deckId)
                }
            }
        }
    }

    /** Reloads the list if it was loaded, and [deckId] (or every deck) now if on screen, later if not. */
    private fun invalidate(deckId: Int?) {
        if (_list.value.loaded) refreshList()
        val ids = if (deckId == null) decks.keys.toList() else listOf(deckId)
        for (id in ids) {
            val f = decks[id] ?: continue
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
            try {
                val list = api.decks()
                _list.update { it.copy(decks = list, loaded = true, loading = false, refreshing = false) }
                runCatching { api.deckSummaries() }.onSuccess { o -> _list.update { it.copy(ownership = o) } }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _list.update { it.copy(loading = false, refreshing = false, error = e.message ?: "Couldn't load your decks") }
            }
        }
    }

    /** One deck, loading it the first time and whenever it went stale while off screen. */
    fun observe(id: Int): StateFlow<DeckState> {
        val f = decks.getOrPut(id) { MutableStateFlow(DeckState(id)) }
        if (f.value.detail == null && jobs[id]?.isActive != true || stale.remove(id)) load(id)
        return f
    }

    fun load(id: Int, pullToRefresh: Boolean = false) {
        val f = decks.getOrPut(id) { MutableStateFlow(DeckState(id)) }
        stale -= id
        jobs[id]?.cancel()
        f.update { it.copy(loading = true, refreshing = pullToRefresh, error = null) }
        jobs[id] = scope.launch {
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
                            detail = detail, report = report ?: it.report, price = price ?: it.price,
                            legality = legality ?: it.legality, loading = false, refreshing = false,
                        )
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                f.update { it.copy(loading = false, refreshing = false, error = e.message ?: "Couldn't load that deck") }
            }
        }
    }
}
