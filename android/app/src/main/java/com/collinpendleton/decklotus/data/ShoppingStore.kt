package com.collinpendleton.decklotus.data

import android.content.SharedPreferences
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/** What the shopping list remembers on the phone, per account. */
@Serializable
data class ShopPrefs(
    /** Decks shopped for; null for every deck but cubes. */
    val decks: List<Int>? = null,
    val sort: ShopSort = ShopSort.SET,
    val options: ShopOptions = ShopOptions(),
    /** Copies found so far, by card id. */
    val ticks: Map<Int, Int> = emptyMap(),
)

data class ShopState(
    val data: ShoppingData? = null,
    val prefs: ShopPrefs = ShopPrefs(),
    val loading: Boolean = false,
    val refreshing: Boolean = false,
    val error: String? = null,
    /** Offline: this is the list saved then (ms), not the server's. */
    val savedAt: Long? = null,
) {
    /** The decks shopped for, leaving out any that are gone. */
    val selected: Set<Int>
        get() {
            val decks = data?.decks.orEmpty()
            val ids = decks.map { it.id }.toSet()
            return prefs.decks?.filter { it in ids }?.toSet() ?: decks.filterNot { it.format?.contains("cube", true) == true }.map { it.id }.toSet()
        }
}

data class AddFoundResult(val added: Int, val failed: Int, val putIn: Int)

/**
 * The shopping list: every deck's cards still to buy, from one request, so picking decks and
 * sorting never waits on the server. Ticks (cards found) live on the phone and survive restarts;
 * they're kept per server and account, and drop off once no deck needs the card.
 */
class ShoppingStore(
    private val api: Api,
    private val auth: AuthStore,
    private val storage: SharedPreferences,
    private val changes: Changes,
    private val decks: DeckStore,
    private val cache: OfflineCache,
    private val scope: CoroutineScope,
) {
    private val json = Json { ignoreUnknownKeys = true }
    private val _state = MutableStateFlow(ShopState())
    val state: StateFlow<ShopState> = _state.asStateFlow()
    private var job: Job? = null
    private var stale = false
    /** The account [ShopState.prefs] belong to. */
    private var account: String? = null

    init {
        scope.launch {
            changes.events.collect { c ->
                when (c) {
                    Change.Session -> {
                        job?.cancel()
                        account = null
                        stale = false
                        _state.value = ShopState()
                    }
                    // Copies bought or moved change what's left to buy
                    is Change.Collection, is Change.Deck -> if (_state.value.data != null) {
                        if (_state.subscriptionCount.value > 0) refresh() else stale = true
                    }
                }
            }
        }
    }

    private fun accountKey() = auth.account?.let { "${it.serverUrl}|${it.username}" }

    /** Reads the signed-in account's prefs, once per account. */
    private fun ensureAccount() {
        val key = accountKey()
        if (key == account) return
        account = key
        val prefs = key?.let { storage.getString(it, null) }?.let { runCatching { json.decodeFromString<ShopPrefs>(it) }.getOrNull() }
        _state.update { it.copy(prefs = prefs ?: ShopPrefs()) }
    }

    private fun editPrefs(change: (ShopPrefs) -> ShopPrefs) {
        ensureAccount()
        _state.update { it.copy(prefs = change(it.prefs)) }
        account?.let { storage.edit().putString(it, json.encodeToString(_state.value.prefs)).apply() }
    }

    /** The list, loading it the first time and when it went stale off screen. */
    fun observe(): StateFlow<ShopState> {
        ensureAccount()
        val s = _state.value
        if ((s.data == null && job?.isActive != true) || stale) refresh()
        return state
    }

    fun refresh(pullToRefresh: Boolean = false) {
        ensureAccount()
        stale = false
        job?.cancel()
        _state.update { it.copy(loading = true, refreshing = pullToRefresh, error = null) }
        job = scope.launch {
            val primed = if (_state.value.data == null) cache.load(OfflineCache.SHOPPING, ShoppingData.serializer()) else null
            primed?.let { sv -> _state.update { if (it.data != null) it else it.copy(data = sv.value) } }
            try {
                val data = api.shopping()
                _state.update { it.copy(data = data, loading = false, refreshing = false, savedAt = null) }
                val needs = allNeeds(data)
                editPrefs { it.copy(ticks = reconcileTicks(it.ticks, needs)) }
                cache.save(OfflineCache.SHOPPING, ShoppingData.serializer(), data)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                // Offline in a shop: the list saved last time, ticks and all
                val s = _state.value
                val saved = if (e.isOffline && (primed != null || s.data == null || s.savedAt != null)) primed ?: cache.load(OfflineCache.SHOPPING, ShoppingData.serializer()) else null
                _state.update {
                    if (saved != null) it.copy(data = saved.value, loading = false, refreshing = false, savedAt = saved.at)
                    else it.copy(loading = false, refreshing = false, error = e.userMessage("Couldn't load your shopping list"))
                }
            }
        }
    }

    /** Ticks [item] off as found, or back on the list. */
    fun toggle(item: ShopItem) = setFound(item.cardId, if (foundOf(item, _state.value.prefs.ticks) >= item.need) 0 else item.need)

    fun setFound(cardId: Int, copies: Int) = editPrefs { p ->
        p.copy(ticks = if (copies <= 0) p.ticks - cardId else p.ticks + (cardId to copies))
    }

    fun clearTicks() = editPrefs { it.copy(ticks = emptyMap()) }

    fun select(deckIds: Set<Int>) = editPrefs { it.copy(decks = deckIds.sorted()) }

    /** Shop for one deck only. */
    fun only(deckId: Int) = select(setOf(deckId))

    fun setSort(sort: ShopSort) = editPrefs { it.copy(sort = sort) }

    fun setOptions(change: (ShopOptions) -> ShopOptions) = editPrefs { it.copy(options = change(it.options)) }

    /**
     * Adds the ticked copies of [items] to the collection, each in the printing shown, and clears
     * their ticks. With [putInDecks], they then go into the decks that wanted them, oldest first.
     */
    suspend fun addFound(items: List<ShopItem>, putInDecks: Boolean): AddFoundResult =
        // In the app's scope, so leaving the screen doesn't stop it halfway
        scope.async { send(items, putInDecks) }.await()

    private suspend fun send(items: List<ShopItem>, putInDecks: Boolean): AddFoundResult {
        val ticks = _state.value.prefs.ticks
        val requests = foundRequests(items, ticks)
        if (requests.isEmpty()) return AddFoundResult(0, 0, 0)
        val found = items.filter { foundOf(it, ticks) > 0 }
        val result = api.bulkAdd(requests)
        editPrefs { p -> p.copy(ticks = p.ticks - found.map { it.cardId }.toSet()) }
        changes.emit(Change.Collection(found.associate { it.cardId to it.name }))
        val putIn = if (putInDecks) putIn(found.associate { it.cardId to foundOf(it, ticks) }, decksWantingFound(items, ticks)) else 0
        return AddFoundResult(result.added, result.failed, putIn)
    }

    /**
     * Puts up to [copies] (card id to copies) of your free copies into the rows of [deckIds] that
     * are short of them, in that order; how many went in. Only these cards move.
     */
    private suspend fun putIn(copies: Map<Int, Int>, deckIds: List<Int>): Int {
        val left = copies.toMutableMap()
        var put = 0
        for (id in deckIds) {
            if (left.values.all { it <= 0 }) break
            val deck = try {
                api.deck(id)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                continue
            }
            for (row in deck.cards) {
                val n = left[row.cardId] ?: continue
                if (row.board == "maybeboard") continue
                val take = minOf(n, (row.quantity - row.proxyQuantity - row.ownedQuantity).coerceAtLeast(0))
                if (take <= 0) continue
                val got = try {
                    (decks.setOwned(id, row, row.ownedQuantity + take).owned - row.ownedQuantity).coerceAtLeast(0)
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    0
                }
                left[row.cardId] = n - got
                put += got
            }
        }
        return put
    }
}
