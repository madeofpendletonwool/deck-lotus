package com.collinpendleton.decklotus.data

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.Serializable

/** A card as the card page shows it: the card itself, and your copies and decks. */
data class CardState(
    val card: CardInfo? = null,
    val ownership: CardOwnership? = null,
    val loading: Boolean = true,
    val error: String? = null,
    /** A change to your copies didn't save. */
    val saveError: String? = null,
    /** Offline: this is the copy saved then (ms), not the server's. */
    val savedAt: Long? = null,
)

/** What's kept of a card page for offline use. */
@Serializable
data class SavedCard(val card: CardInfo, val ownership: CardOwnership)

/**
 * Cards you've opened, kept so going back to one is instant. Your copies are refetched each time a
 * card is opened, and after every change, since scans and other screens change them too.
 */
class CardStore(private val api: Api, private val changes: Changes, private val cache: OfflineCache, private val scope: CoroutineScope) {
    private val cards = object : LinkedHashMap<Int, MutableStateFlow<CardState>>(16, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<Int, MutableStateFlow<CardState>>) =
            size > 40 && eldest.value.subscriptionCount.value == 0
    }
    private val jobs = HashMap<Int, Job>()

    /** Quantity changes go out one at a time, so a fast double tap can't arrive out of order. */
    private val saving = Mutex()

    /**
     * Changes not yet saved. The server's numbers are only shown once this is back to 0, or a
     * refetch between two quick taps would briefly undo the second. Only touched on the main thread.
     */
    private var pendingSaves = 0

    init {
        scope.launch {
            changes.events.collect { c ->
                when (c) {
                    Change.Session -> synchronized(cards) { cards.clear() }
                    // Something else changed copies (a scan, say): refresh what's on screen
                    is Change.Collection -> if (c.cards == null) {
                        synchronized(cards) { cards.filterValues { it.subscriptionCount.value > 0 }.keys.toList() }.forEach(::refreshOwnership)
                    }
                    // The card pages on screen list your decks and the copies they hold
                    is Change.Deck -> synchronized(cards) {
                        cards.filter { (id, f) -> f.subscriptionCount.value > 0 && (c.cards == null || c.cards.isEmpty() || id in c.cards) }.keys.toList()
                    }.forEach(::refreshOwnership)
                }
            }
        }
    }

    private fun flow(id: Int) = synchronized(cards) { cards.getOrPut(id) { MutableStateFlow(CardState()) } }

    /** The card with this id, loading it (or refreshing your copies of it) as needed. */
    fun observe(id: Int): StateFlow<CardState> {
        val f = flow(id)
        if (f.value.card == null) load(id) else refreshOwnership(id)
        return f
    }

    fun clearSaveError(id: Int) = flow(id).update { it.copy(saveError = null) }

    /** Looks up a card that's only known by name, such as a related token. */
    suspend fun idForName(name: String): Int = api.cardIdByName(name)

    fun load(id: Int) {
        val f = flow(id)
        jobs[id]?.cancel()
        f.update { it.copy(loading = true, error = null) }
        jobs[id] = scope.launch {
            try {
                val (card, own) = coroutineScope {
                    val c = async { api.card(id) }
                    val o = async { api.ownership(id) }
                    c.await() to o.await()
                }
                f.update { it.copy(card = card, ownership = own, loading = false, savedAt = null) }
                cache.save(OfflineCache.card(id), SavedCard.serializer(), SavedCard(card, own))
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                val saved = if (e.isOffline && pendingSaves == 0) cache.load(OfflineCache.card(id), SavedCard.serializer()) else null
                f.update {
                    if (saved != null) it.copy(card = saved.value.card, ownership = saved.value.ownership, loading = false, error = null, savedAt = saved.at)
                    else it.copy(loading = false, error = e.userMessage("Couldn't load that card"))
                }
            }
        }
    }

    /** Refetches your copies of a card, after something changed them behind this store's back. */
    fun refresh(id: Int) = refreshOwnership(id)

    private fun refreshOwnership(id: Int) {
        val f = flow(id)
        scope.launch {
            runCatching { api.ownership(id) }.onSuccess { o ->
                if (pendingSaves == 0) {
                    f.update { it.copy(ownership = o, savedAt = null) }
                    persist(id)
                }
            }
        }
    }

    /** Keeps the offline copy of a card page up to date with your copies. */
    private suspend fun persist(id: Int) {
        val s = flow(id).value
        if (s.card != null && s.ownership != null && s.savedAt == null) cache.save(OfflineCache.card(id), SavedCard.serializer(), SavedCard(s.card, s.ownership))
    }

    /**
     * Sets how many copies of [printingId] you own in [finish]. Shows the new number straight
     * away, then the server's numbers once it has saved.
     */
    fun setQuantity(cardId: Int, printingId: Int, finish: String, quantity: Int) {
        val f = flow(cardId)
        val q = quantity.coerceAtLeast(0)
        f.update { s -> s.copy(ownership = s.ownership?.withQuantity(printingId, finish, q, s.card), saveError = null) }
        save(cardId) { api.setQuantity(printingId, q, finish) }
    }

    /** Moves your copies of [printingId] from one finish to another, merging with any already there. */
    fun changeFinish(cardId: Int, printingId: Int, from: String, to: String) {
        val f = flow(cardId)
        val own = f.value.ownership ?: return
        val moving = own.ownedPrintings.firstOrNull { it.printingId == printingId && it.finish == from }?.quantity ?: return
        val already = own.ownedPrintings.firstOrNull { it.printingId == printingId && it.finish == to }?.quantity ?: 0
        f.update { s ->
            s.copy(ownership = s.ownership?.withQuantity(printingId, from, 0, s.card)?.withQuantity(printingId, to, already + moving, s.card), saveError = null)
        }
        save(cardId) {
            // Add first: if the second call fails, you have too many rather than lost copies.
            api.setQuantity(printingId, already + moving, to)
            api.setQuantity(printingId, 0, from)
        }
    }

    /**
     * Sends [request] after any earlier change has gone, then, once nothing is left to send,
     * shows the server's numbers and tells the rest of the app this card's copies changed.
     */
    private fun save(cardId: Int, request: suspend () -> Unit) {
        val f = flow(cardId)
        pendingSaves++
        scope.launch {
            try {
                saving.withLock { request() }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                f.update { it.copy(saveError = e.userMessage("Couldn't save that change")) }
            } finally {
                pendingSaves--
            }
            if (pendingSaves == 0) {
                runCatching { api.ownership(cardId) }
                    .onSuccess { o -> if (pendingSaves == 0) { f.update { it.copy(ownership = o, savedAt = null) }; persist(cardId) } }
                    // Not sent: show what was saved before the change, not the change
                    .onFailure { e -> if (e.isOffline) cache.load(OfflineCache.card(cardId), SavedCard.serializer())?.let { sv -> f.update { it.copy(ownership = sv.value.ownership, savedAt = sv.at) } } }
                val name = f.value.card?.name
                changes.emit(Change.Collection(if (name != null) mapOf(cardId to name) else null))
            }
        }
    }
}

/** These ownership numbers with one printing and finish set to [quantity], until the server confirms. */
private fun CardOwnership.withQuantity(printingId: Int, finish: String, quantity: Int, card: CardInfo?): CardOwnership {
    val existing = ownedPrintings.firstOrNull { it.printingId == printingId && it.finish == finish }
    val rows = when {
        existing != null -> ownedPrintings.map { if (it === existing) it.copy(quantity = quantity) else it }
        quantity > 0 -> {
            val p = card?.printings?.firstOrNull { it.id == printingId } ?: return this
            ownedPrintings + OwnedCopy(printingId, quantity, finish, p.setCode, p.collectorNumber, p.imageUrl, p.setName)
        }
        else -> ownedPrintings
    }.filter { it.quantity > 0 }
    val total = rows.sumOf { it.quantity }
    return copy(ownedPrintings = rows, totalOwned = total, available = total - totalInDecks)
}
