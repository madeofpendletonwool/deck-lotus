package com.collinpendleton.decklotus.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class DeckEditsTest {
    private fun row(
        id: Int, cardId: Int, name: String, qty: Int, board: String = "mainboard", printing: Int = cardId * 10,
        owned: Int = 0, proxies: Int = 0, commander: Boolean = false,
    ) = DeckCard(
        deckCardId = id, quantity = qty, board = board, printingId = printing, cardId = cardId, name = name,
        ownedQuantity = owned, proxyQuantity = proxies, isCommander = if (commander) 1 else 0, setCode = "aaa",
    )

    private val deck = DeckDetail(
        id = 1, name = "Test", format = "modern",
        cards = listOf(
            row(1, 1, "Lightning Bolt", 3, owned = 2, proxies = 1),
            row(2, 1, "Lightning Bolt", 1, board = "sideboard"),
            row(3, 2, "Counterspell", 4),
            row(4, 3, "Blood Moon", 2, board = "sideboard"),
        ),
    )

    private fun DeckDetail.row(id: Int) = cards.firstOrNull { it.deckCardId == id }

    @Test
    fun quantityChangesOneRow() {
        val d = deck.withQuantity(3, 2)
        assertEquals(2, d.row(3)!!.quantity)
        assertEquals(3, d.row(1)!!.quantity)
    }

    @Test
    fun fewerCopiesHoldNoMoreOwnedOrProxiesThanFit() {
        val d = deck.withQuantity(1, 2)
        assertEquals(2, d.row(1)!!.ownedQuantity)
        assertEquals(0, d.row(1)!!.proxyQuantity)
        val one = deck.withQuantity(1, 1)
        assertEquals(1, one.row(1)!!.ownedQuantity)
    }

    @Test
    fun zeroCopiesRemovesTheRow() {
        assertNull(deck.withQuantity(3, 0).row(3))
        assertNull(deck.withoutRow(4).row(4))
        assertEquals(3, deck.withoutRow(4).cards.size)
    }

    @Test
    fun movingOntoABoardWithTheSamePrintingJoinsTheRows() {
        val d = deck.withBoard(1, "sideboard")
        assertNull(d.row(1))
        val side = d.row(2)!!
        assertEquals(4, side.quantity)
        assertEquals(2, side.ownedQuantity)
        assertEquals(1, side.proxyQuantity)
    }

    @Test
    fun movingToAnEmptyBoardKeepsTheRow() {
        val d = deck.withBoard(3, "maybeboard")
        assertEquals("maybeboard", d.row(3)!!.board)
        assertEquals(4, d.cards.size)
        // Already there: nothing changes
        assertEquals(deck, deck.withBoard(3, "mainboard"))
    }

    @Test
    fun changingPrintingTakesItsSetAndImage() {
        val p = Printing(id = 99, setCode = "m10", setName = "Magic 2010", collectorNumber = "146", imageUrl = "img")
        val r = deck.withPrinting(3, p).row(3)!!
        assertEquals(99, r.printingId)
        assertEquals("m10", r.setCode)
        assertEquals("146", r.collectorNumber)
        assertEquals("img", r.imageUrl)
    }

    @Test
    fun changingToAPrintingTheBoardHasJoinsTheRows() {
        val d = DeckDetail(1, "T", cards = listOf(row(1, 1, "Bolt", 2, printing = 10), row(2, 1, "Bolt", 1, printing = 11)))
        val merged = d.withPrinting(2, Printing(id = 10, setCode = "aaa"))
        assertEquals(1, merged.cards.size)
        assertEquals(3, merged.row(1)!!.quantity)
    }

    @Test
    fun commanderFlag() {
        val d = deck.withCommander(3, true)
        assertTrue(d.row(3)!!.commander)
        assertFalse(d.withCommander(3, false).row(3)!!.commander)
    }

    @Test
    fun rowsOfACardGoMainboardFirst() {
        val rows = deck.copy(cards = deck.cards.reversed()).rowsOf(1)
        assertEquals(listOf(1, 2), rows.map { it.deckCardId })
    }

    @Test
    fun listTextHasBoardsAndAddsUpPrintings() {
        val d = DeckDetail(
            1, "T", format = "commander",
            cards = listOf(
                row(1, 9, "Atraxa", 1, commander = true),
                row(2, 1, "Sol Ring", 1, printing = 10),
                row(3, 2, "Island", 3, printing = 20),
                row(4, 2, "Island", 2, printing = 21),
                row(5, 4, "Blood Moon", 1, board = "sideboard"),
                row(6, 5, "Emrakul", 1, board = "maybeboard"),
            ),
        )
        assertEquals(
            "Commander\n1 Atraxa\n\nDeck\n1 Sol Ring\n5 Island\n\nSideboard\n1 Blood Moon\n\nMaybeboard\n1 Emrakul",
            deckListText(d),
        )
        assertEquals("4 Counterspell", deckListText(DeckDetail(1, "T", cards = listOf(row(1, 2, "Counterspell", 4)))))
    }

    @Test
    fun formats() {
        assertTrue(hasCommander("commander"))
        assertTrue(hasCommander("Oathbreaker"))
        assertFalse(hasCommander("modern"))
        assertFalse(hasCommander(null))
        assertEquals("Pauper Commander", deckFormat("paupercommander")?.label)
        assertNull(deckFormat("nonsense"))
    }
}
