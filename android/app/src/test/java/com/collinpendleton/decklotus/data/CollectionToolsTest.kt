package com.collinpendleton.decklotus.data

import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Test

class CollectionToolsTest {
    private fun printing(set: String, finish: String = "nonfoil", qty: Int = 1, number: String = "1") =
        OwnedPrinting(printingId = set.hashCode(), quantity = qty, finish = finish, setCode = set, collectorNumber = number)

    private val cards = listOf(
        InventoryCard(1, "Lightning Bolt", typeLine = "Instant", colors = "R", totalOwned = 6, totalInDecks = 6, totalValue = 3.0, available = 0, printings = listOf(printing("PLST", qty = 6))),
        InventoryCard(2, "Delver of Secrets", colors = "U", typeLine = "Creature — Human Wizard", totalOwned = 4, totalInDecks = 0, totalValue = 9.0, available = 4, printings = listOf(printing("ISD", "foil"), printing("INR", "foil", 3))),
        InventoryCard(3, "Counterspell", typeLine = "Instant", colors = "U", totalOwned = 1, totalInDecks = 0, totalValue = 1.0, available = 1, printings = listOf(printing("MB2"))),
    )

    private fun names(q: InventoryQuery) = filterSavedCollection(cards, q).map { it.name }

    @Test
    fun colorlessCardsMatchC() {
        val ornithopter = InventoryCard(4, "Ornithopter", colors = "", typeLine = "Artifact Creature — Thopter")
        assertEquals(listOf("Ornithopter"), filterSavedCollection(cards + ornithopter, InventoryQuery(colors = setOf("C"))).map { it.name })
        assertEquals(listOf("Lightning Bolt", "Ornithopter"), filterSavedCollection(cards + ornithopter, InventoryQuery(colors = setOf("C", "R"))).map { it.name })
    }

    @Test
    fun narrowsTheSavedCollectionLikeTheServer() {
        assertEquals(listOf("Counterspell", "Delver of Secrets", "Lightning Bolt"), names(InventoryQuery()))
        assertEquals(listOf("Lightning Bolt"), names(InventoryQuery(name = "bolt")))
        assertEquals(listOf("Counterspell", "Lightning Bolt"), names(InventoryQuery(type = "Instant")))
        assertEquals(listOf("Delver of Secrets"), names(InventoryQuery(sets = setOf("inr"))))
        assertEquals(listOf("Delver of Secrets"), names(InventoryQuery(finish = "foil")))
        assertEquals(listOf("Counterspell", "Lightning Bolt"), names(InventoryQuery(finish = "nonfoil")))
        assertEquals(listOf("Counterspell", "Delver of Secrets"), names(InventoryQuery(availability = "available")))
        assertEquals(listOf("Lightning Bolt"), names(InventoryQuery(availability = "in_decks")))
        assertEquals(listOf("Lightning Bolt"), names(InventoryQuery(colors = setOf("R"))))
        assertEquals(emptyList<String>(), names(InventoryQuery(colors = setOf("U", "R"))))
        assertEquals(listOf("Counterspell", "Delver of Secrets"), names(InventoryQuery(colors = setOf("U"))))
    }

    @Test
    fun sortsTheSavedCollection() {
        assertEquals(listOf("Delver of Secrets", "Lightning Bolt", "Counterspell"), names(InventoryQuery(sort = "value")))
        assertEquals(listOf("Lightning Bolt", "Delver of Secrets", "Counterspell"), names(InventoryQuery(sort = "quantity")))
        // Sorts the phone can't redo keep the saved order
        assertEquals(listOf("Lightning Bolt", "Delver of Secrets", "Counterspell"), names(InventoryQuery(sort = "cmc")))
    }

    @Test
    fun exportsOneLinePerPrintingAndFinish() {
        val text = collectionText(
            listOf(
                ExportLine(6, "Lightning Bolt", "plst", "CLB-187", "nonfoil"),
                ExportLine(3, "Delver of Secrets // Insectile Aberration", "INR", "60", "foil"),
                ExportLine(1, "Delver of Secrets // Insectile Aberration", "ISD", "51", "etched"),
                ExportLine(2, "Counterspell", "MB2", null, "nonfoil"),
            ),
        )
        assertEquals(
            """
            2 Counterspell (MB2)
            3 Delver of Secrets // Insectile Aberration (INR) 60 *F*
            1 Delver of Secrets // Insectile Aberration (ISD) 51 *E*
            6 Lightning Bolt (PLST) CLB-187
            """.trimIndent(),
            text,
        )
    }

    @Test
    fun readsTheInventoryIndex() {
        val body = """{"cards":[{"card_id":17240,"added":"2026-12-04","printings":[[79229,"PLST","CLB-187","common","nonfoil",6,0.53,"https://x/1.jpg"]],"name":"Lightning Bolt","cmc":1},
            {"card_id":7167,"printings":[[40979,"INR","60","common","foil",3,0.31,null,[]],[1,"ISD","51","common","foil",0,null,null]],"name":"Delver"}],"sets":{}}"""
        val index = Json { ignoreUnknownKeys = true }.decodeFromString<InventoryIndex>(body)
        val lines = index.cards.flatMap { it.lines() }
        assertEquals(
            listOf(ExportLine(6, "Lightning Bolt", "PLST", "CLB-187", "nonfoil"), ExportLine(3, "Delver", "INR", "60", "foil")),
            lines,
        )
    }

    @Test
    fun setsFromTheSavedCards() {
        val sets = setsOf(cards)
        assertEquals(listOf("INR", "ISD", "MB2", "PLST"), sets.map { it.code }.sorted())
        assertEquals(1, sets.first { it.code == "INR" }.ownedCount)
    }
}
