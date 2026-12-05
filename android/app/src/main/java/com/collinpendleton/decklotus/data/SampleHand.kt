package com.collinpendleton.decklotus.data

import kotlin.random.Random

/** One copy in a sample game: [copy] tells apart copies of the same card. */
data class HandCard(val card: DeckCard, val copy: Int) {
    val key get() = "${card.deckCardId}-$copy"
}

/**
 * Goldfishing a deck: an opening hand of seven, London mulligans (draw seven again, then put one
 * card on the bottom per mulligan), and drawing on. The library is the main deck, a copy per
 * card; a commander starts in the command zone, not the library.
 */
data class SampleGame(
    val hand: List<HandCard>,
    val library: List<HandCard>,
    val mulligans: Int = 0,
    /** Cards still to put on the bottom after the last mulligan. */
    val toBottom: Int = 0,
    /** Cards drawn after the opening hand. */
    val drawn: Int = 0,
) {
    val canDraw get() = toBottom == 0 && library.isNotEmpty()

    /** Draws the next card. */
    fun draw(): SampleGame = if (!canDraw) this else copy(hand = hand + library.first(), library = library.drop(1), drawn = drawn + 1)

    /** Shuffles everything back and draws seven; one more card to put on the bottom than last time. */
    fun mulligan(random: Random = Random): SampleGame {
        val all = (hand + library).shuffled(random)
        val n = mulligans + 1
        return SampleGame(all.take(HAND), all.drop(HAND), mulligans = n, toBottom = minOf(n, HAND))
    }

    /** Puts a card from the hand on the bottom, while a mulligan still asks for that. */
    fun bottom(key: String): SampleGame {
        if (toBottom == 0) return this
        val c = hand.firstOrNull { it.key == key } ?: return this
        return copy(hand = hand - c, library = library + c, toBottom = toBottom - 1)
    }

    companion object {
        const val HAND = 7

        /** The cards that start in the library: main deck, commanders left out. */
        fun library(cards: List<DeckCard>): List<HandCard> =
            cards.filter { it.board == "mainboard" && !it.commander }.flatMap { c -> (1..c.quantity.coerceAtLeast(0)).map { HandCard(c, it) } }

        fun deal(cards: List<DeckCard>, random: Random = Random): SampleGame {
            val all = library(cards).shuffled(random)
            return SampleGame(all.take(HAND), all.drop(HAND))
        }
    }
}
