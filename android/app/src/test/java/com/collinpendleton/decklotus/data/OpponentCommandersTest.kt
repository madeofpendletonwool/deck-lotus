package com.collinpendleton.decklotus.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** Opponents' commanders: partners on the table and in the log, and remembering them. */
class OpponentCommandersTest {
    private val t0 = 1_000_000L

    private fun pairTable(): GameState {
        val seats = List(MAX_SEATS) { SeatSetup() }.toMutableList()
        seats[1] = SeatSetup(
            "Bob", deck = "Tymna the Weaver", deckColors = "WB", partner = true,
            partnerDeck = "Thrasios, Triton Hero", partnerColors = "UG", partnerArt = "https://x/thrasios.jpg",
        )
        return newGame(Setup(count = 2, me = 0, seats = seats), t0, "Collin")
    }

    @Test
    fun partnersPlayTogether() {
        val bob = pairTable().players[1]
        assertEquals("WUBG", bob.identity)
        assertEquals("Tymna the Weaver & Thrasios, Triton Hero", bob.deckLabel)
        assertEquals("Thrasios, Triton Hero", bob.commanderName(1))
    }

    @Test
    fun partnersCarryIntoTheNextGameAndTheSetup() {
        val g = pairTable()
        assertEquals("Thrasios, Triton Hero", nextGame(g, t0 + 1).players[1].partnerDeck)
        assertEquals("UG", setupFrom(g, Setup()).seats[1].partnerColors)
    }

    @Test
    fun theLogNamesBothAndTheirColors() {
        val s = summarize(reduce(pairTable(), CounterAction.End(0), t0 + 5_000))!!
        assertEquals("Tymna the Weaver & Thrasios, Triton Hero", s.opponents.single().deck)
        assertEquals("WUBG", s.opponents.single().colors)
    }

    @Test
    fun rememberedOpponentsSitDownWithTheirLastCommanders() {
        val known = emptyList<KnownOpponent>()
            .learn("Bob", "Atraxa, Praetors' Voice", "WUBG", "https://x/atraxa.jpg", 1)
            .learn("Bob", "Tymna the Weaver", "WB", null, 2, partner = CommanderPick("Thrasios, Triton Hero", "UG", "https://x/t.jpg"))
        val usual = known.single().usual!!
        assertEquals("Tymna the Weaver", usual.name)
        assertEquals("Thrasios, Triton Hero", usual.partner?.name)
        assertEquals("https://x/t.jpg", usual.partner?.art)
        // The single commander they played before keeps its art and no partner
        val atraxa = known.single().pick("Atraxa, Praetors' Voice")
        assertEquals("https://x/atraxa.jpg", atraxa.art)
        assertNull(atraxa.partner)
    }

    @Test
    fun aLoggedPairIsReadBackAsTwo() {
        val known = emptyList<KnownOpponent>().learn("Bob", "Tymna the Weaver & Thrasios, Triton Hero", "WUBG", null, 0, count = false)
        val usual = known.single().usual!!
        assertEquals("Tymna the Weaver", usual.name)
        assertEquals("Thrasios, Triton Hero", usual.partner?.name)
    }
}
