package com.collinpendleton.decklotus.data

import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CardModelsTest {
    // Same settings as Api's
    private val json = Json { ignoreUnknownKeys = true; explicitNulls = false; coerceInputValues = true }

    /** Trimmed from a real `GET /api/cards/:id` answer for a double-faced card. */
    private val delver = """
        {"card":{"id":7167,"name":"Delver of Secrets // Insectile Aberration","mana_cost":"{U}","cmc":1,
         "type_line":"Creature — Human Wizard","oracle_text":"At the beginning of your upkeep, look at the top card.\n\n// Insectile Aberration\nFlying",
         "power":"1","toughness":"1","loyalty":null,"keywords":"Flying, Transform","layout":"transform",
         "legalities":"{\"standard\":null,\"modern\":\"Legal\",\"legacy\":\"Legal\",\"vintage\":\"Restricted\",\"pauper\":\"Banned\",\"unknownformat\":\"Legal\"}",
         "leadership_skills":null,"is_reserved":0,"edhrec_rank":16310,
         "printings":[
           {"id":40979,"card_id":7167,"uuid":"a","set_code":"INR","collector_number":"60","rarity":"common","finishes":"foil, nonfoil",
            "image_url":"https://cards.scryfall.io/normal/front/6/9/x.jpg","set_name":"Innistrad Remastered","set_release_date":"2025-01-24",
            "price_normal":0.28,"price_foil":0.31,"price_etched":null,"mtgo_id":135494},
           {"id":40980,"card_id":7167,"uuid":"b","set_code":"INR","collector_number":"60","rarity":"common","finishes":"foil, nonfoil",
            "image_url":"https://cards.scryfall.io/normal/front/6/9/x.jpg","set_name":"Innistrad Remastered","price_normal":0.28}
         ],
         "rulings":[{"date":"2011-09-22","text":"You may reveal the card."}],
         "relatedCards":[
           {"related_name":"27b9adf3-cfb3-5551-adad-757e7f00201c","relation_type":"tokens"},
           {"related_name":"27b9adf3-cfb3-5551-adad-757e7f00201c","relation_type":"tokens"},
           {"related_name":"Gate to Seatower","relation_type":"spellbook"},
           {"related_name":"Gate to Seatower","relation_type":"spellbook"}
         ],
         "foreignData":[]}}
    """.trimIndent()

    private fun card() = json.decodeFromString<CardResponse>(delver).card

    @Test
    fun decodesServerCard() {
        val c = card()
        assertEquals("Delver of Secrets // Insectile Aberration", c.name)
        assertEquals(2, c.printings.size)
        assertEquals(0.31, c.printings[0].priceFoil!!, 0.0)
        assertNull(c.printings[1].priceFoil)
        assertTrue(c.flippable)
    }

    @Test
    fun bothFaceRowsShareAPhysicalPrinting() {
        val (a, b) = card().printings
        assertEquals(a.physicalKey, b.physicalKey)
    }

    @Test
    fun finishesAreParsedAndOrdered() {
        val p = card().printings[0]
        assertEquals(listOf("nonfoil", "foil"), p.finishList)
        assertEquals(0.28, p.price("nonfoil")!!, 0.0)
        assertNull(p.price("etched"))
        assertEquals(listOf("nonfoil"), p.copy(finishes = null).finishList)
        assertEquals(listOf("etched"), p.copy(finishes = "etched").finishList)
        assertEquals(listOf("nonfoil"), p.copy(finishes = "glossy").finishList)
    }

    @Test
    fun legalityFollowsFormatOrderAndSkipsUnknownFormats() {
        val legal = card().legality()
        assertEquals(
            listOf("Standard" to "Not legal", "Modern" to "Legal", "Legacy" to "Legal", "Vintage" to "Restricted", "Pauper" to "Banned"),
            legal,
        )
    }

    @Test
    fun badLegalityJsonGivesNothing() {
        assertTrue(card().copy(legalities = "not json").legality().isEmpty())
        assertTrue(card().copy(legalities = null).legality().isEmpty())
    }

    @Test
    fun leadership() {
        assertNull(card().leadership())
        assertEquals(
            "Can be your commander or brawl",
            card().copy(leadershipSkills = "{\"brawl\":true,\"commander\":true,\"oathbreaker\":false}").leadership(),
        )
        assertNull(card().copy(leadershipSkills = "{\"brawl\":false,\"commander\":false}").leadership())
    }

    @Test
    fun relatedCardsDropUuidsAndRepeats() {
        assertEquals(listOf(RelatedCard("Gate to Seatower", "spellbook")), card().namedRelatedCards)
    }

    @Test
    fun tokensAreLabelledAndCantBeOpened() {
        val token = RelatedCard("Treasure", "tokens")
        assertTrue(token.isToken)
        assertEquals("Token", token.relationLabel)
        assertEquals("Spellbook", RelatedCard("Shock", "spellbook").relationLabel)
        assertEquals("Reverse related", RelatedCard("Shock", "reverseRelated").relationLabel)
        assertNull(RelatedCard("Shock").relationLabel)
    }

    @Test
    fun oracleSplitsIntoFaces() {
        val faces = oracleFaces(card().oracleText!!)
        assertEquals(
            listOf(OracleFace(null, "At the beginning of your upkeep, look at the top card."), OracleFace("Insectile Aberration", "Flying")),
            faces,
        )
    }

    @Test
    fun singleFacedOracleIsOneFace() {
        assertEquals(listOf(OracleFace(null, "Counter target spell.")), oracleFaces("Counter target spell."))
        // A face with no rules text, such as a vanilla back face
        assertEquals(OracleFace("Back", ""), oracleFaces("Front text\n// Back")[1])
    }

    @Test
    fun splitCardsAreNotFlippable() {
        assertFalse(card().copy(layout = "split").flippable)
        assertFalse(card().copy(layout = "adventure").flippable)
    }

    /** A null count reads as 0 instead of failing the response. */
    @Test
    fun decodesOwnershipUsage() {
        val o = json.decodeFromString<CardOwnership>(
            """{"ownedPrintings":[{"id":1,"user_id":7,"printing_id":40979,"quantity":3,"finish":"foil","set_code":"INR","collector_number":"60",
               "rarity":"common","image_url":null,"set_name":"Innistrad Remastered","created_at":"x"}],
               "deckUsage":[{"id":37,"name":"Izzet Tempo","format":"modern","total_quantity":4,"held_quantity":null,"proxy_quantity":0,
               "sideboard_quantities":"0","mainboard_quantities":"4"}],
               "totalOwned":3,"totalInDecks":0,"available":3}""",
        )
        assertEquals(3, o.ownedPrintings.single().quantity)
        assertEquals("foil", o.ownedPrintings.single().finish)
        assertEquals(0, o.deckUsage.single().held)
    }
}
