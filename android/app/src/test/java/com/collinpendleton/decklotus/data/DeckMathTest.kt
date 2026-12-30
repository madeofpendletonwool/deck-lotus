package com.collinpendleton.decklotus.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class DeckMathTest {
    private var nextId = 1

    private fun card(
        name: String, type: String, cost: String = "", cmc: Double = 0.0, colors: String? = null,
        qty: Int = 1, board: String = "mainboard", commander: Boolean = false, cardId: Int = nextId,
    ) = DeckCard(
        deckCardId = nextId++, quantity = qty, board = board, isCommander = if (commander) 1 else 0,
        cardId = cardId, name = name, manaCost = cost, cmc = cmc, typeLine = type, colors = colors,
    )

    private val deck = listOf(
        card("Island", "Basic Land — Island", qty = 10),
        card("Delver of Secrets // Insectile Aberration", "Creature — Human Wizard // Creature — Human Insect", "{U}", 1.0, "U", qty = 4),
        card("Lightning Bolt", "Instant", "{R}", 1.0, "R", qty = 4),
        card("Izzet Charm", "Instant", "{U}{R}", 2.0, "R, U", qty = 2),
        card("Boros Charm", "Instant", "{R}{W}", 2.0, "R, W", qty = 2, board = "sideboard"),
        card("Kitchen Finks", "Creature — Ouphe", "{1}{G/W}{G/W}", 3.0, "G, W"),
        card("Ornithopter", "Artifact Creature — Thopter", "{0}", 0.0, null),
        card("Emrakul, the Aeons Torn", "Legendary Creature — Eldrazi", "{15}", 15.0, null, board = "maybeboard"),
        card("Valakut Awakening // Valakut Stoneforge", "Instant // Land", "{2}{R}", 3.0, "R"),
    )

    @Test
    fun countsBoardsSeparately() {
        val s = deckStats(deck)
        assertEquals(10 + 4 + 4 + 2 + 1 + 1 + 1, s.main)
        assertEquals(2, s.sideboard)
        assertEquals(1, s.maybeboard)
        assertEquals(10, s.lands)
        assertEquals(13, s.spells)
    }

    @Test
    fun curveIsBySpellCopiesWithSevenPlusLast() {
        val s = deckStats(deck + card("Big", "Creature", "{9}", 9.0))
        // 0: Ornithopter; 1: Delver x4, Bolt x4; 2: Izzet Charm x2; 3: Finks, Valakut; 7+: Big
        assertEquals(listOf(1, 8, 2, 2, 0, 0, 0, 1), s.curve)
    }

    @Test
    fun modalDoubleFacedSpellLandIsASpell() {
        // "Instant // Land" is cast as an instant
        assertEquals(listOf("Creature" to 6, "Instant" to 7, "Artifact" to 1, "Land" to 10), deckStats(deck).types)
    }

    @Test
    fun pipsCountHybridForEachColourAndFrontFaceOnly() {
        val s = deckStats(deck)
        assertEquals(4 + 2, s.pips["U"])
        assertEquals(4 + 2 + 1, s.pips["R"])
        // {G/W}{G/W} on one copy
        assertEquals(2, s.pips["G"])
        assertEquals(2, s.pips["W"])
        assertNull(s.pips["B"])
        // Ornithopter is colourless
        assertEquals(1, s.colorSpells["C"])
        assertEquals(4 + 2 + 1, s.colorSpells["R"])
    }

    @Test
    fun averageManaValueIgnoresLands() {
        val s = deckStats(deck)
        assertEquals((0 + 4 + 4 + 4 + 3 + 3).toDouble() / 13, s.averageManaValue!!, 1e-9)
        assertNull(deckStats(listOf(card("Island", "Basic Land — Island"))).averageManaValue)
    }

    @Test
    fun sectionsMergePrintingsOfOneCard() {
        val two = listOf(
            card("Lightning Bolt", "Instant", "{R}", 1.0, qty = 2, cardId = 500),
            card("Lightning Bolt", "Instant", "{R}", 1.0, qty = 1, cardId = 500),
            card("Ragavan", "Legendary Creature", "{R}", 1.0, commander = true, cardId = 501),
            card("Bolt", "Instant", "{R}", 1.0, board = "sideboard", cardId = 500),
        )
        val sections = deckSections(two)
        assertEquals(listOf("Commander", "Instants", "Sideboard"), sections.map { it.first })
        assertEquals(3, sections[1].second.single().quantity)
    }

    @Test
    fun eachBoardHasItsOwnSections() {
        val cards = listOf(
            card("Ragavan", "Legendary Creature", "{R}", 1.0, commander = true, cardId = 1),
            card("Bolt", "Instant", "{R}", 1.0, cardId = 2),
            card("Negate", "Instant", "{1}{U}", 2.0, qty = 2, board = "sideboard", cardId = 3),
            card("Elf", "Creature", "{G}", 1.0, board = "sideboard", cardId = 4),
            card("Ponder", "Sorcery", "{U}", 1.0, board = "maybeboard", cardId = 5),
        )
        assertEquals(listOf("Commander", "Instants"), boardSections(cards, "mainboard").map { it.first })
        assertEquals(listOf("Creatures", "Instants"), boardSections(cards, "sideboard").map { it.first })
        assertEquals(listOf("Sorceries"), boardSections(cards, "maybeboard").map { it.first })
        assertEquals(emptyList<Any>(), boardSections(cards.take(2), "maybeboard"))
    }

    // ---- Deck list ----

    private fun item(id: Int, name: String, format: String? = "modern", updated: String = "2026-01-01 00:00:00", price: Double? = null) =
        DeckListItem(id = id, name = name, format = format, updatedAt = updated, totalPrice = price)

    private val decks = listOf(
        item(1, "Izzet Tempo", updated = "2026-12-04 10:00:00", price = 200.0),
        item(2, "Atraxa", format = "commander", updated = "2026-12-05 09:00:00", price = 900.0),
        item(3, "burn", updated = "2026-11-01 00:00:00", price = 80.0),
        item(4, "Vintage Cube", format = "cube"),
    )
    private val own = mapOf(
        1 to DeckOwnership(cards = 10, copies = 40, missingCards = 2, missingCopies = 4),
        2 to DeckOwnership(cards = 99, copies = 99, missingCards = 0, missingCopies = 0),
        // An older server, without copies
        3 to DeckOwnership(cards = 10, missingCards = 5, missingCopies = 12),
    )

    @Test
    fun cubesAreKeptApart() {
        assertEquals(listOf(4), filterDecks(decks, own, DeckListQuery(cubes = true)).map { it.id })
        assertEquals(setOf(1, 2, 3), filterDecks(decks, own, DeckListQuery()).map { it.id }.toSet())
    }

    @Test
    fun sortsAndFilters() {
        assertEquals(listOf(2, 1, 3), filterDecks(decks, own, DeckListQuery(sort = DeckSort.RECENT)).map { it.id })
        assertEquals(listOf(2, 3, 1), filterDecks(decks, own, DeckListQuery(sort = DeckSort.NAME)).map { it.id })
        assertEquals(listOf(2, 1, 3), filterDecks(decks, own, DeckListQuery(sort = DeckSort.COMPLETE)).map { it.id })
        assertEquals(listOf(2, 1, 3), filterDecks(decks, own, DeckListQuery(sort = DeckSort.PRICE)).map { it.id })
        assertEquals(listOf(1, 3), filterDecks(decks, own, DeckListQuery(format = "modern", sort = DeckSort.NAME)).map { it.id }.sorted())
        assertEquals(listOf(1), filterDecks(decks, own, DeckListQuery(text = "izz")).map { it.id })
    }

    @Test
    fun completionPrefersCopies() {
        assertEquals(0.9, own.getValue(1).completion()!!, 1e-9)
        assertEquals(0.5, own.getValue(3).completion()!!, 1e-9)
        assertNull(DeckOwnership().completion())
    }

    @Test
    fun formatsMostUsedFirst() {
        assertEquals(listOf("modern", "commander"), deckFormats(decks, cubes = false))
        assertEquals(listOf("cube"), deckFormats(decks, cubes = true))
    }
}
