package com.collinpendleton.decklotus.data

import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ShoppingTest {
    private fun printing(id: Int, set: String, price: Double?, number: String = "1", date: String = "2020-01-01") =
        ShopPrinting(printingId = id, setCode = set, setName = "Set $set", releaseDate = date, collectorNumber = number, price = price)

    private fun card(
        id: Int, name: String, owned: Int = 0, decks: List<ShopDeckWant>, price: Double? = 1.0, cheapest: Double? = price,
        set: String = "AAA", type: String = "Instant", number: String = "1",
    ) = ShopCard(
        cardId = id, name = name, typeLine = type, owned = owned, cheapest = cheapest,
        printings = listOf(printing(id * 10, set, price, number)), decks = decks,
    )

    private fun want(deck: Int, main: Int = 0, side: Int = 0, maybe: Int = 0) = ShopDeckWant(deck, main, side, maybe)

    private val data = ShoppingData(
        decks = listOf(ShopDeck(1, "Tempo", "modern"), ShopDeck(2, "Burn", "modern"), ShopDeck(3, "Cube", "cube")),
        cards = listOf(
            card(1, "Lightning Bolt", owned = 2, decks = listOf(want(1, main = 4), want(2, main = 4)), price = 1.5, set = "M10", number = "146"),
            card(2, "Counterspell", decks = listOf(want(1, main = 2, side = 1)), price = 2.0, cheapest = 0.5, set = "MB2", number = "12"),
            card(3, "Ragavan", decks = listOf(want(1, main = 4)), price = 50.0, cheapest = 40.0, set = "MH2", number = "138"),
            card(4, "Mountain", decks = listOf(want(2, main = 12)), price = 0.1, type = "Basic Land — Mountain", set = "M10", number = "240"),
            card(5, "Opt", decks = listOf(want(1, maybe = 2)), price = 0.2),
            card(6, "Ornithopter", decks = listOf(want(3, main = 1)), price = null, cheapest = null),
        ),
    )

    @Test
    fun mergesDecksAndTakesOffOwnedCopies() {
        val items = buildShopList(data, setOf(1, 2))
        val bolt = items.first { it.name == "Lightning Bolt" }
        assertEquals(6, bolt.need)
        assertEquals(8, bolt.demand)
        assertEquals(listOf("Burn" to 4, "Tempo" to 4), bolt.decks.map { it.name to it.quantity })
        assertEquals(9.0, bolt.cost, 1e-9)
        // Basics and maybeboard-only cards are left out unless asked for
        assertEquals(listOf("Lightning Bolt", "Counterspell", "Ragavan"), items.map { it.name })
        val all = buildShopList(data, setOf(1, 2), ShopOptions(maybe = true, basics = true))
        assertEquals(5, all.size)
        assertTrue(all.first { it.name == "Opt" }.decks.single().maybeOnly)
    }

    @Test
    fun ownedCopiesCanCoverOneDeck() {
        // The two owned copies count against one deck's four
        assertEquals(2, buildShopList(data, setOf(2)).first { it.name == "Lightning Bolt" }.need)
        assertTrue(buildShopList(data, emptySet()).isEmpty())
    }

    @Test
    fun priceCapUsesTheCheapestPrinting() {
        val items = buildShopList(data, setOf(1, 2, 3))
        val (kept, skipped) = underCap(items, 1.0)
        assertEquals(listOf("Counterspell", "Ornithopter"), kept.map { it.name }.sorted())
        assertEquals(listOf("Lightning Bolt", "Ragavan"), skipped.map { it.name }.sorted())
        assertEquals(items, underCap(items, null).first)
    }

    @Test
    fun sorts() {
        val items = buildShopList(data, setOf(1, 2, 3))
        val price = groupShopList(items, ShopSort.PRICE, emptyMap()).single().items.map { it.name }
        assertEquals(listOf("Ragavan", "Counterspell", "Lightning Bolt", "Ornithopter"), price)
        val name = groupShopList(items, ShopSort.NAME, emptyMap()).single().items.map { it.name }
        assertEquals(listOf("Counterspell", "Lightning Bolt", "Ornithopter", "Ragavan"), name)
        val sets = groupShopList(items, ShopSort.SET, emptyMap())
        assertEquals(listOf("Set AAA · AAA", "Set M10 · M10", "Set MB2 · MB2", "Set MH2 · MH2"), sets.map { it.label })
    }

    @Test
    fun planBindersPicksTheFewestBinders() {
        // A is in X and Y, B in Y and Z, C only in Z, D in nothing: Y and Z hold everything
        val items = listOf("A", "B", "C", "D")
        val sets = mapOf("A" to listOf("X", "Y"), "B" to listOf("Y", "Z"), "C" to listOf("Z"), "D" to emptyList())
        val plan = planBinders(items, setsOf = { sets.getValue(it) })
        assertEquals(listOf("D"), plan.unplaced)
        assertEquals(setOf("Y", "Z"), plan.binders.map { it.code }.toSet())
        assertEquals(3, plan.binders.sumOf { it.items.size })
        // Listed in X: a binder it's listed in wins a tie
        val liked = planBinders(listOf("A"), setsOf = { listOf("Y", "X") }, preferred = { "X" })
        assertEquals("X", liked.binders.single().code)
    }

    @Test
    fun binderGroupsDressItemsAsTheBinderPrinting() {
        val json = Json { ignoreUnknownKeys = true }
        val raw = """{"decks":[{"id":1,"name":"Tempo"}],"cards":[
            {"card_id":1,"name":"Bolt","owned":0,"cheapest":0.5,"decks":[{"deck_id":1,"main":2}],
             "printings":[{"printing_id":10,"set_code":"PLST","price":3.0}],
             "binders":[["M10",11,"146",1.25,"img"],["A25",12,"141",null,null]]},
            {"card_id":2,"name":"Brainstorm","owned":0,"decks":[{"deck_id":1,"main":1}],
             "printings":[{"printing_id":20,"set_code":"A25","price":1.0}],
             "binders":[["A25",20,"40",1.0,null]]}],
          "sets":{"M10":{"name":"Magic 2010","release_date":"2009-07-17","type":"core"},
                  "A25":{"name":"Masters 25","release_date":"2018-03-16","type":"masters"}}}"""
        val d = json.decodeFromString<ShoppingData>(raw)
        val groups = binderGroups(buildShopList(d, setOf(1)), d.sets)
        // One binder holds both
        val g = groups.single()
        assertEquals("binder:A25", g.key)
        val bolt = g.items.first { it.name == "Bolt" }
        assertEquals(12, bolt.printingId)
        assertEquals("PLST", bolt.listedSet)
        // No binder price: keeps the listed one
        assertEquals(3.0, bolt.price!!, 1e-9)
        assertNull(g.items.first { it.name == "Brainstorm" }.listedSet)
    }

    @Test
    fun ticksAndProgress() {
        val items = buildShopList(data, setOf(1, 2))
        val ticks = mapOf(1 to 6, 2 to 1, 99 to 2)
        val p = shopProgress(items, ticks)
        assertEquals(1, p.foundCards)
        assertEquals(3, p.cards)
        assertEquals(7, p.foundCopies)
        assertEquals(6 * 1.5 + 2.0, p.foundCost, 1e-9)
        assertEquals(9.0 + 6.0 + 200.0, p.cost, 1e-9)

        assertEquals(mapOf(1 to 6, 2 to 1), reconcileTicks(ticks, mapOf(1 to 6, 2 to 3)))
        // Fewer needed now: clamp; not needed: gone
        assertEquals(mapOf(1 to 2), reconcileTicks(ticks, mapOf(1 to 2)))
    }

    @Test
    fun shareTextLeavesOutFoundCopies() {
        val items = groupShopList(buildShopList(data, setOf(1, 2)), ShopSort.NAME, emptyMap()).single().items
        val ticks = mapOf(1 to 6, 2 to 1)
        assertEquals("2 Counterspell\n4 Ragavan", shopListText(items, ticks))
        assertEquals("2 Counterspell (MB2) 12\n4 Ragavan (MH2) 138", shopListText(items, ticks, sets = true))
    }

    @Test
    fun foundRequestsAndDecks() {
        val items = buildShopList(data, setOf(1, 2))
        val ticks = mapOf(1 to 6, 3 to 2)
        assertEquals(
            listOf(BulkAddItem(10, "Lightning Bolt", 6), BulkAddItem(30, "Ragavan", 2)),
            foundRequests(items, ticks),
        )
        assertEquals(listOf(1, 2), decksWantingFound(items, ticks))
        assertEquals(mapOf(1 to 6, 2 to 3, 3 to 4, 4 to 12, 5 to 2, 6 to 1), allNeeds(data))
    }
}
