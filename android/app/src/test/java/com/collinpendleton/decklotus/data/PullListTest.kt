package com.collinpendleton.decklotus.data

import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PullListTest {
    private val json = Json { ignoreUnknownKeys = true; explicitNulls = false; coerceInputValues = true }

    // As GET /api/copies/decks/37/pull-list sends it (trimmed)
    private val body = """
        {"deck":{"id":37,"name":"Izzet Tempo","format":"modern"},
         "groups":[
          {"location":{"id":4,"name":"Tempo box","label":"Tempo box","kind":"deck_box","deck_id":37},
           "lines":[{"stack_id":11,"card_id":5933,"name":"Counterspell","quantity":2,"set_code":"MB2","set_name":"Mystery Booster 2","collector_number":"158",
             "finish":"nonfoil","condition":"NM","language":"en","image_url":null,"board":"mainboard","listed":null,"location_id":4,"location_order":0,"in_deck_box":true}]},
          {"location":null,
           "lines":[{"stack_id":12,"card_id":7167,"name":"Delver of Secrets","quantity":3,"set_code":"INR","collector_number":"60","finish":"foil","condition":"LP",
             "language":"ja","board":"sideboard","listed":{"set_code":"ISD","collector_number":"51"},"location_id":null}]}],
         "missing":[{"name":"Blood Moon","card_id":3061,"set_code":"A25","collector_number":"122","board":"sideboard","proxies":1,"short":2}],
         "totals":{"copies":5,"listed":54,"proxies":1,"short":2}}
    """.trimIndent()

    private val list = json.decodeFromString<PullList>(body)

    @Test
    fun readsTheServersList() {
        assertEquals("Izzet Tempo", list.deck.name)
        assertEquals(2, list.groups.size)
        assertEquals(37, list.groups[0].location?.deckId)
        assertNull(list.groups[1].location)
        assertEquals("ISD", list.groups[1].lines[0].listed?.setCode)
        assertEquals(5, list.totals.copies)
        assertEquals(2, list.missing[0].short)
        assertFalse(list.unsorted)
        assertEquals("11:5933:mainboard", list.lines[0].key)
    }

    @Test
    fun countsCopiesTicked() {
        assertEquals(0 to 5, pullProgress(list, emptySet()))
        assertEquals(3 to 5, pullProgress(list, setOf("12:7167:sideboard")))
        assertEquals(5 to 5, pullProgress(list, list.lines.map { it.key }.toSet()))
    }

    @Test
    fun dropsTicksForLinesNoLongerListed() {
        assertEquals(setOf("11:5933:mainboard"), reconcilePullTicks(setOf("11:5933:mainboard", "99:1:mainboard"), list))
    }

    @Test
    fun saysWhatSetsACopyApart() {
        assertEquals(listOf("foil", "LP", "Japanese", "sideboard"), pullDetails(list.groups[1].lines[0]))
        assertEquals(emptyList<String>(), pullDetails(list.groups[0].lines[0]))
    }

    @Test
    fun noLocationsMeansUnsorted() {
        val flat = list.copy(groups = listOf(PullGroup(null, list.lines)))
        assertTrue(flat.unsorted)
        assertTrue(list.copy(groups = emptyList()).unsorted)
    }
}
