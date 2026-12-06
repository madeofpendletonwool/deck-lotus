package com.collinpendleton.decklotus

import android.app.Application
import android.content.Context
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.collinpendleton.decklotus.data.Change
import com.collinpendleton.decklotus.data.InventoryCard
import com.collinpendleton.decklotus.data.InventoryQuery
import com.collinpendleton.decklotus.data.InventoryStats
import com.collinpendleton.decklotus.data.OwnedSet
import com.collinpendleton.decklotus.data.OfflineCache
import com.collinpendleton.decklotus.data.ExportLine
import com.collinpendleton.decklotus.data.collectionText
import com.collinpendleton.decklotus.data.SAVED_COLLECTION_MAX
import com.collinpendleton.decklotus.data.SavedCollection
import com.collinpendleton.decklotus.data.filterSavedCollection
import com.collinpendleton.decklotus.data.setsOf
import com.collinpendleton.decklotus.data.isOffline
import com.collinpendleton.decklotus.data.userMessage
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

enum class CollectionSort(val api: String, val label: String) {
    NAME("name", "Name"),
    /** Copies added or changed most recently. Older servers sort these by name. */
    RECENT("recent", "Recent"),
    VALUE("value", "Value"),
    QUANTITY("quantity", "Most copies"),
    CMC("cmc", "Mana value"),
    COLOR("color", "Color"),
    TYPE("type", "Type"),
}

enum class FinishFilter(val api: String, val label: String) {
    ALL("all", "Any"), FOIL("foil", "Foil"), NONFOIL("nonfoil", "Nonfoil"),
}

enum class AvailabilityFilter(val api: String, val label: String) {
    ALL("all", "Any"), AVAILABLE("available", "Not in decks"), IN_DECKS("in_decks", "In decks"),
}

/** The filters picked in the filter sheet. The search box and sort live in [CollectionState]. */
data class CollectionFilters(
    val colors: Set<String> = emptySet(),
    val type: String? = null,
    val sets: Set<String> = emptySet(),
    val finish: FinishFilter = FinishFilter.ALL,
    val availability: AvailabilityFilter = AvailabilityFilter.ALL,
) {
    val activeCount get() = colors.size + sets.size + listOf(type != null, finish != FinishFilter.ALL, availability != AvailabilityFilter.ALL).count { it }
    val isEmpty get() = activeCount == 0
}

data class CollectionState(
    val cards: List<InventoryCard> = emptyList(),
    val stats: InventoryStats? = null,
    val query: String = "",
    val sort: CollectionSort = CollectionSort.NAME,
    val filters: CollectionFilters = CollectionFilters(),
    val grid: Boolean = true,
    val page: Int = 0,
    val totalPages: Int = 1,
    val totalCards: Int = 0,
    val loading: Boolean = false,
    val refreshing: Boolean = false,
    val error: String? = null,
    /** Offline: these are the cards saved then (ms), not the server's. */
    val savedAt: Long? = null,
) {
    val canLoadMore get() = page < totalPages
    val narrowed get() = query.isNotBlank() || !filters.isEmpty
}

class CollectionViewModel(app: Application) : AndroidViewModel(app) {
    private val deps = app as DeckLotusApp
    private val api = deps.api
    private val prefs = app.getSharedPreferences("collection", Context.MODE_PRIVATE)

    private val _state = MutableStateFlow(
        CollectionState(
            grid = prefs.getBoolean(KEY_GRID, true),
            sort = CollectionSort.entries.firstOrNull { it.name == prefs.getString(KEY_SORT, null) } ?: CollectionSort.NAME,
        ),
    )
    val state: StateFlow<CollectionState> = _state.asStateFlow()

    /** Sets you own cards from, for the filter sheet; null until first asked for. */
    private val _sets = MutableStateFlow<List<OwnedSet>?>(null)
    val sets: StateFlow<List<OwnedSet>?> = _sets.asStateFlow()

    private var loadJob: Job? = null
    private var searchJob: Job? = null

    init {
        reload()
        viewModelScope.launch {
            deps.changes.events.collect { c ->
                when (c) {
                    // Scans or a sign-in: anything may have changed
                    is Change.Collection -> if (c.cards == null) reload() else refreshCards(c.cards)
                    Change.Session -> {
                        _state.update { CollectionState(grid = it.grid, sort = it.sort) }
                        _sets.value = null
                        if (deps.auth.account != null) reload()
                    }
                    // Copies moving in or out of decks change what's free
                    is Change.Deck -> when {
                        c.cards == null -> reload()
                        // Cards not in the list aren't owned, so nothing there changes
                        c.cards.isNotEmpty() -> refreshCards(c.cards.filterKeys { id -> _state.value.cards.any { it.cardId == id } })
                    }
                }
            }
        }
    }

    fun setQuery(q: String) {
        _state.update { it.copy(query = q) }
        searchJob?.cancel()
        // Wait for a pause in typing before hitting the server.
        searchJob = viewModelScope.launch { delay(300); reload() }
    }

    fun setSort(s: CollectionSort) {
        if (s == _state.value.sort) return
        prefs.edit().putString(KEY_SORT, s.name).apply()
        _state.update { it.copy(sort = s) }
        reload()
    }

    fun setFilters(f: CollectionFilters) {
        if (f == _state.value.filters) return
        _state.update { it.copy(filters = f) }
        reload()
    }

    fun setGrid(grid: Boolean) {
        prefs.edit().putBoolean(KEY_GRID, grid).apply()
        _state.update { it.copy(grid = grid) }
    }

    fun loadSets(force: Boolean = false) {
        if (_sets.value != null && !force) return
        viewModelScope.launch {
            runCatching { api.ownedSets() }
                .onSuccess { _sets.value = it }
                // Offline: the sets of the cards on show
                .onFailure { if (_sets.value == null) _sets.value = setsOf(_state.value.cards) }
        }
    }

    fun reload(pullToRefresh: Boolean = false) {
        loadJob?.cancel()
        _state.update { it.copy(page = 0, totalPages = 1, error = null, refreshing = pullToRefresh) }
        // New cards can bring new sets.
        if (_sets.value != null) loadSets(force = true)
        loadJob = viewModelScope.launch {
            launch { refreshStats() }
            fetch(page = 1, replace = true)
            _state.update { it.copy(refreshing = false) }
        }
    }

    fun loadMore() {
        val s = _state.value
        if (s.loading || !s.canLoadMore || loadJob?.isActive == true) return
        loadJob = viewModelScope.launch { fetch(page = s.page + 1, replace = false) }
    }

    private fun CollectionState.toQuery() = InventoryQuery(
        name = query,
        sort = sort.api,
        colors = filters.colors,
        type = filters.type,
        sets = filters.sets,
        finish = filters.finish.api,
        availability = filters.availability.api,
    )

    private suspend fun fetch(page: Int, replace: Boolean) {
        val s = _state.value
        _state.update { it.copy(loading = true) }
        // First load: the saved cards while the server's come
        if (replace && page == 1 && s.cards.isEmpty() && !s.narrowed) {
            deps.cache.load(OfflineCache.COLLECTION, SavedCollection.serializer())?.let { sv ->
                val cards = filterSavedCollection(sv.value.cards, s.toQuery())
                _state.update { if (it.cards.isNotEmpty()) it else it.copy(cards = cards, stats = it.stats ?: sv.value.stats, totalCards = cards.size) }
            }
        }
        try {
            val res = api.inventory(s.toQuery(), page)
            _state.update {
                it.copy(
                    cards = if (replace) res.cards else it.cards + res.cards.filter { c -> it.cards.none { o -> o.cardId == c.cardId } },
                    page = res.pagination.page,
                    totalPages = res.pagination.totalPages,
                    totalCards = res.pagination.totalCards,
                    loading = false,
                    savedAt = null,
                )
            }
            saveForOffline()
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Exception) {
            if (replace && e.isOffline && showSaved()) return
            _state.update { it.copy(loading = false, error = e.userMessage("Couldn't load your collection")) }
        }
    }

    /** The unfiltered list is kept for offline use, as far as it has been scrolled. */
    private suspend fun saveForOffline() {
        val s = _state.value
        if (s.narrowed) return
        deps.cache.save(OfflineCache.COLLECTION, SavedCollection.serializer(), SavedCollection(s.cards.take(SAVED_COLLECTION_MAX), s.stats))
    }

    /** Offline: the saved cards, narrowed on the phone. False when nothing was saved. */
    private suspend fun showSaved(): Boolean {
        val saved = deps.cache.load(OfflineCache.COLLECTION, SavedCollection.serializer()) ?: return false
        val cards = filterSavedCollection(saved.value.cards, _state.value.toQuery())
        _state.update {
            it.copy(
                cards = cards, stats = it.stats ?: saved.value.stats, page = 1, totalPages = 1, totalCards = cards.size,
                loading = false, error = null, savedAt = saved.at,
            )
        }
        return true
    }

    private suspend fun refreshStats() {
        runCatching { api.stats() }.onSuccess { st ->
            _state.update { it.copy(stats = st) }
            // Mid-load the list is the old one, so it waits for the cards to save both
            if (!_state.value.loading) saveForOffline()
        }
    }

    /**
     * Brings these cards up to date in place, without losing your scroll position. A card that
     * isn't in the list yet (just added) needs the whole list reloaded to find its place.
     */
    private fun refreshCards(cards: Map<Int, String>) {
        val shown = _state.value.cards.associateBy { it.cardId }
        if (cards.keys.any { it !in shown }) {
            reload()
            return
        }
        viewModelScope.launch {
            for (id in cards.keys) {
                val card = shown.getValue(id)
                // Skipped when offline: no answer isn't the same as no copies left
                val res = runCatching { api.inventory(InventoryQuery(name = card.name), page = 1, limit = 20) }.getOrNull() ?: continue
                replaceCard(id, res.cards.firstOrNull { it.cardId == id })
            }
            refreshStats()
        }
    }

    /**
     * The whole collection as text, one line per printing and finish, and when it was saved: null
     * from the server, a time when offline (the saved copy, as far as it had been scrolled).
     */
    suspend fun exportText(): Pair<String, Long?> = try {
        collectionText(api.inventoryIndex().cards.flatMap { it.lines() }) to null
    } catch (e: Exception) {
        if (e is kotlinx.coroutines.CancellationException || !e.isOffline) throw e
        val saved = deps.cache.load(OfflineCache.COLLECTION, SavedCollection.serializer()) ?: throw e
        val lines = saved.value.cards.flatMap { c -> c.printings.map { p -> ExportLine(p.quantity, c.name, p.setCode, p.collectorNumber, p.finish) } }
        collectionText(lines) to saved.at
    }

    /** Swap a card in the list, or drop it when [with] is null (no copies left). */
    private fun replaceCard(cardId: Int, with: InventoryCard?) {
        _state.update { s ->
            s.copy(cards = if (with == null) s.cards.filterNot { it.cardId == cardId } else s.cards.map { if (it.cardId == cardId) with else it })
        }
    }

    private companion object {
        const val KEY_GRID = "grid"
        const val KEY_SORT = "sort"
    }
}
