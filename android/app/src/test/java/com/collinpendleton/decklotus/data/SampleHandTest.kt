package com.collinpendleton.decklotus.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.random.Random

class SampleHandTest {
    private fun card(id: Int, qty: Int, board: String = "mainboard", commander: Boolean = false) =
        DeckCard(deckCardId = id, quantity = qty, board = board, isCommander = if (commander) 1 else 0, cardId = id, name = "Card $id")

    private val deck = listOf(
        card(1, 4), card(2, 4), card(3, 20), card(4, 32),
        card(5, 3, board = "sideboard"), card(6, 2, board = "maybeboard"), card(7, 1, commander = true),
    )

    @Test
    fun libraryIsTheMainDeckWithoutCommanders() {
        val lib = SampleGame.library(deck)
        assertEquals(60, lib.size)
        assertEquals(60, lib.map { it.key }.toSet().size)
        assertTrue(lib.none { it.card.deckCardId in setOf(5, 6, 7) })
    }

    @Test
    fun dealsSevenAndDraws() {
        val g = SampleGame.deal(deck, Random(1))
        assertEquals(7, g.hand.size)
        assertEquals(53, g.library.size)
        val next = g.draw()
        assertEquals(8, next.hand.size)
        assertEquals(g.library.first(), next.hand.last())
        assertEquals(1, next.drawn)
    }

    @Test
    fun londonMulliganPutsCardsOnTheBottom() {
        val g = SampleGame.deal(deck, Random(2)).mulligan(Random(3)).mulligan(Random(4))
        assertEquals(2, g.mulligans)
        assertEquals(7, g.hand.size)
        assertEquals(2, g.toBottom)
        assertFalse(g.canDraw)
        val first = g.hand[0]
        val one = g.bottom(first.key)
        assertEquals(6, one.hand.size)
        assertEquals(first, one.library.last())
        val done = one.bottom(one.hand[0].key)
        assertEquals(5, done.hand.size)
        assertEquals(0, done.toBottom)
        assertEquals(60, done.hand.size + done.library.size)
        // Nothing more to put back
        assertSame(done, done.bottom(done.hand[0].key))
    }

    @Test
    fun aSmallDeckRunsOut() {
        var g = SampleGame.deal(listOf(card(1, 8)), Random(5))
        assertEquals(1, g.library.size)
        g = g.draw()
        assertFalse(g.canDraw)
        assertSame(g, g.draw())
    }
}
