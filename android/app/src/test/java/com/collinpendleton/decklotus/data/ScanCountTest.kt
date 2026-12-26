package com.collinpendleton.decklotus.data

import org.junit.Assert.assertEquals
import org.junit.Test

class ScanCountTest {
    private fun card(key: Long, name: String, count: Int) = ScannedCard(
        key = key, scryfallId = "id-$name", face = 0, cardName = name, setCode = "TST", collectorNumber = "1",
        finishes = 1, foil = false, confidence = "HIGH", printingCertain = true, distance = 0,
        hash = emptyList(), scannedAt = 0, count = count,
    )

    @Test
    fun `each copy is uploaded once`() {
        val copies = listOf(card(1, "Sol Ring", 3), card(2, "Opt", 1)).asCopies()
        assertEquals(listOf("Sol Ring", "Sol Ring", "Sol Ring", "Opt"), copies.map { it.cardName })
        assertEquals(4, copies.sumOf { it.count })
    }

    @Test
    fun `rejected cards come back with the count they left with, however often they are retried`() {
        val rows = listOf(card(1, "Sol Ring", 3), card(2, "Opt", 1))
        assertEquals(rows, rows.asCopies().asRows())
        assertEquals(rows, rows.asCopies().asRows().asCopies().asRows())
    }

    @Test
    fun `separate scans of the same card stay separate rows`() {
        val rows = listOf(card(1, "Sol Ring", 2), card(2, "Sol Ring", 1))
        assertEquals(rows, rows.asCopies().asRows())
    }
}
