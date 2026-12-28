package com.collinpendleton.decklotus.data

import org.junit.Assert.assertEquals
import org.junit.Test

class DeckSourcesTest {
    private val precons = listOf(
        Precon("A_CMR", "Arm for Battle", "CMR", "Commander Legends", "2020-11-20"),
        Precon("B_C21", "Lorehold Legacies", "C21", "Commander 2021", "2021-04-23"),
    )

    @Test
    fun searchesPreconsByNameSetAndYear() {
        assertEquals(2, filterPrecons(precons, " ").size)
        assertEquals(listOf("Arm for Battle"), filterPrecons(precons, "legends 2020").map { it.name })
        assertEquals(listOf("Lorehold Legacies"), filterPrecons(precons, "c21").map { it.name })
    }

    @Test
    fun saysTheYearOnce() {
        assertEquals("Commander Legends · 2020", precons[0].subtitle)
        assertEquals("Commander 2021", precons[1].subtitle)
        assertEquals("CMR", Precon("x", "X", code = "CMR").subtitle)
    }

    @Test
    fun namesWhatWasNotFound() {
        val deck = DeckDetail(id = 1, name = "D")
        assertEquals("Added 1 card", importMessage(ImportResult(deck, 1)))
        assertEquals("Added 9 cards. Not found: A, B, C, D, E and 2 more", importMessage(ImportResult(deck, 9, 7, listOf("A", "B", "C", "D", "E", "F", "G"))))
    }
}
