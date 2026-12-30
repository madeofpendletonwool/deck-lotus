package com.collinpendleton.decklotus.data

import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import java.io.File
import java.io.IOException
import java.util.UUID

/**
 * Where scanned cards go besides (or instead of) the collection: a deck's board.
 * [collection] false is for cards pulled out of a binder, which are already counted.
 */
@Serializable
data class DeckTarget(val deckId: Int, val deckName: String, val board: String = "mainboard", val collection: Boolean = false)

/** Scanned cards on their way to the server, with the id that makes retries safe. */
@Serializable
data class PendingBatch(
    val batchId: String,
    val cards: List<ScannedCard>,
    val createdAt: Long,
    /** Null: the collection only. Batches saved before decks existed have none. */
    val target: DeckTarget? = null,
    /** The storage location the collection's copies go in; null for none. */
    val locationId: Int? = null,
    /** Whose scans these are ([AuthStore.owner]). Batches saved before this existed have none and go to whoever is signed in. */
    val owner: String? = null,
)

/** Copies that went into one deck's board during a flush. */
data class DeckDelivery(val deckName: String, val board: String, val count: Int)

sealed interface UploadOutcome {
    /**
     * [added] copies went into the collection, [decks] into decks. [returned] are cards the
     * server couldn't take (card data older than the phone's, or the deck was deleted).
     */
    data class Done(val added: Int, val decks: List<DeckDelivery>, val returned: List<ScannedCard>, val reasons: List<String>) : UploadOutcome
    data class Offline(val message: String) : UploadOutcome
    data object SignedOut : UploadOutcome
}

/**
 * Moving scans into the collection. A batch is written to disk with its id
 * before the first attempt and only deleted once the server answers, so a
 * dropped connection, a killed app or a reboot never loses cards, and a
 * retry after a lost response can't add them twice (the server remembers
 * batch ids).
 */
class UploadQueue(
    private val file: File,
    private val owner: () -> String?,
    private val send: suspend (ScanBatchRequest) -> ScanBatchResult,
) {
    private val json = Json { ignoreUnknownKeys = true }
    private val lock = Mutex()

    /** What waits for the signed-in account. Another account's scans stay until it's back. */
    fun pending(): List<PendingBatch> = owner().let { me -> read().filter { it.owner == null || it.owner == me } }

    private fun read(): List<PendingBatch> = try {
        if (file.exists()) json.decodeFromString<List<PendingBatch>>(file.readText()) else emptyList()
    } catch (_: Exception) {
        emptyList()
    }

    private fun write(batches: List<PendingBatch>) {
        val tmp = File(file.path + ".tmp")
        tmp.writeText(json.encodeToString(batches))
        tmp.renameTo(file)
    }

    suspend fun enqueue(cards: List<ScannedCard>, target: DeckTarget? = null, locationId: Int? = null) = lock.withLock {
        // The server takes a limited number of different cards at once
        write(read() + cards.chunked(MAX_CARDS).map { PendingBatch(UUID.randomUUID().toString(), it, System.currentTimeMillis(), target, locationId, owner()) })
    }

    /**
     * Sends every waiting batch, oldest first. Stops at the first network failure. Cards in a batch
     * the server refuses for good come back, so it doesn't hold up the ones after it.
     */
    suspend fun flush(): UploadOutcome = lock.withLock {
        var added = 0
        val decks = mutableListOf<DeckDelivery>()
        val returned = mutableListOf<ScannedCard>()
        val reasons = mutableListOf<String>()
        for (b in pending()) {
            val items = b.cards.groupBy { it.scryfallId to finishOf(it) }
                .map { (k, v) -> ScanItem(k.first, k.second, v.size) }
            val result = try {
                val t = b.target
                send(
                    if (t == null) ScanBatchRequest(b.batchId, items, locationId = b.locationId)
                    else ScanBatchRequest(b.batchId, items, deckId = t.deckId, board = t.board, collection = t.collection, locationId = b.locationId),
                )
            } catch (e: ApiException) {
                if (e.code == 401 && owner() == null) return UploadOutcome.SignedOut
                if (e.code in REFUSED) {
                    returned += b.cards
                    reasons += e.message ?: "The server refused them"
                    write(read().filterNot { it.batchId == b.batchId })
                    continue
                }
                // 503 while the server refreshes card data, 5xx, etc.: try later.
                return UploadOutcome.Offline(e.message ?: "Server error")
            } catch (e: IOException) {
                return UploadOutcome.Offline("Can't reach the server")
            }
            added += result.added
            if (result.deckAdded > 0) {
                decks += DeckDelivery(result.deck?.name ?: b.target?.deckName.orEmpty(), result.deck?.board ?: b.target?.board ?: "mainboard", result.deckAdded)
            }
            val failedIds = result.failed.mapNotNull { it.scryfallId }.toSet()
            returned += b.cards.filter { it.scryfallId in failedIds }
            reasons += result.failed.map { it.error }.distinct()
            write(read().filterNot { it.batchId == b.batchId })
        }
        UploadOutcome.Done(added, decks, returned, reasons.distinct())
    }

    private companion object {
        const val MAX_CARDS = 500
        val REFUSED = setOf(400, 413, 422)
    }

    private fun finishOf(c: ScannedCard) = if (c.foil) "foil" else "nonfoil"
}
