package com.collinpendleton.decklotus.data

import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Test

class SetsTest {
    private fun set(code: String, owned: Int, total: Int, date: String, value: Double = 0.0, copies: Int = owned, online: Boolean = false) =
        SetProgress(code, "Set $code", releaseDate = date, total = total, owned = owned, value = value, copies = copies, onlineOnly = online)

    private val sets = listOf(
        set("ISD", 1, 264, "2011-09-30", value = 2.1),
        set("INR", 3, 280, "2025-01-24", value = 0.9),
        set("MB2", 1, 10, "2024-08-02", value = 6.6),
        set("TRK", 0, 579, "2026-11-13"),
        set("PRM", 0, 100, "2019-01-01", online = true),
        // Copies of a variant only: owned 0 in the main run, but you have cards from it
        set("PLST", 0, 0, "2022-01-01", copies = 6),
    )

    @Test
    fun listsSetsYouOwnFrom() {
        assertEquals(listOf("INR", "MB2", "ISD"), filterSets(sets, "", SetSort.NEWEST, all = false).map { it.code })
        assertEquals(listOf("TRK", "INR", "MB2", "ISD"), filterSets(sets, "", SetSort.NEWEST, all = true).map { it.code })
    }

    @Test
    fun sortsAndSearches() {
        assertEquals(listOf("MB2", "INR", "ISD"), filterSets(sets, "", SetSort.COMPLETE, false).map { it.code })
        assertEquals(listOf("MB2", "ISD", "INR"), filterSets(sets, "", SetSort.VALUE, false).map { it.code })
        assertEquals(listOf("ISD"), filterSets(sets, "isd", SetSort.NAME, false).map { it.code })
        assertEquals(listOf("INR", "ISD", "MB2"), filterSets(sets, "set", SetSort.NAME, false).map { it.code })
    }

    @Test
    fun optionsBecomeTheQuery() {
        assertEquals("scope=main&match=printing", SetOptions().query())
        assertEquals("scope=all&match=card", SetOptions(variants = true, anyPrinting = true).query())
    }

    @Test
    fun readsASetAndListsWhatsMissing() {
        val body = """{"set":{"code":"ISD","name":"Innistrad","release_date":"2011-09-30","keyrune_code":"ISD"},"options":{},
            "slots":[{"printing_id":1,"card_id":56,"name":"Abbey Griffin","collector_number":"1","rarity":"common","owned":false,"copies":0,"card_copies":0,"price":0.15},
                     {"printing_id":2,"card_id":7167,"name":"Delver of Secrets // Insectile Aberration","collector_number":"51","owned":true,"copies":1,"card_copies":4,"price":null}],
            "summary":{"total":2,"owned":1,"percent":50,"byRarity":{},"missing":1,"costToComplete":0.15,"unpriced":0,"mostValuableMissing":null,"value":2.1}}"""
        val s = Json { ignoreUnknownKeys = true; coerceInputValues = true }.decodeFromString<SetCompletion>(body)
        assertEquals(1, s.summary.owned)
        assertEquals(2.1, s.summary.value, 0.001)
        assertEquals("1 Abbey Griffin (ISD) 1", missingText(s))
    }
}
