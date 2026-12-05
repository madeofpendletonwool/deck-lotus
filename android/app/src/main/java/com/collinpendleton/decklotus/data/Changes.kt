package com.collinpendleton.decklotus.data

import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow

/** Something changed on the server, so screens showing it should catch up. */
sealed interface Change {
    /**
     * Owned copies changed. [cards] maps card id to name for the cards affected, or is null when
     * any card may have changed (a scan upload, say).
     */
    data class Collection(val cards: Map<Int, String>?) : Change

    /**
     * A deck changed; null for any deck. [cards] are the cards (id to name) whose copies may have
     * moved between the collection and decks, or null for any card.
     */
    data class Deck(val deckId: Int?, val cards: Map<Int, String>? = emptyMap()) : Change

    /** Signed in or out: drop everything that belonged to the last account. */
    data object Session : Change
}

/**
 * App-wide bus for [Change]s. Whatever made a change announces it here, and the stores and view
 * models that hold copies of the data listen, so an edit on one screen shows on every other.
 */
class Changes {
    private val flow = MutableSharedFlow<Change>(extraBufferCapacity = 32)
    val events: SharedFlow<Change> = flow

    fun emit(change: Change) {
        flow.tryEmit(change)
    }
}
