package com.collinpendleton.decklotus.data

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CopiesTest {
    private val json = Json { ignoreUnknownKeys = true; explicitNulls = false; coerceInputValues = true }

    private val stack = CardStack(id = 7, printingId = 40979, finish = "foil", quantity = 3, condition = "NM", language = "en", locationId = null)
    private val both = CopySettings(trackCondition = true, trackLocations = true)

    @Test
    fun readsTheServersStacks() {
        // As GET /api/copies/cards/7167/stacks sends it (trimmed)
        val body = """
            {"stacks":[{"id":64449,"printing_id":40979,"finish":"foil","quantity":2,"condition":"LP","language":"ja","location_id":3,
              "purchase_price":null,"card_id":7167,"set_code":"INR","collector_number":"60","image_url":null,"name":"Delver of Secrets",
              "set_name":"Innistrad Remastered","price":0.31,"value_each":0.26,"location":"Trade binder"}],
             "settings":{"trackCondition":true,"trackPurchasePrice":false,"trackLocations":false,"conditionMultipliers":{"NM":1},"bulkThreshold":2}}
        """.trimIndent()
        val r = json.decodeFromString<CardStacks>(body)
        val s = r.stacks.single()
        assertEquals(3, s.locationId)
        assertEquals("Trade binder", s.location)
        assertEquals(0.26, s.valueEach!!, 0.001)
        assertTrue(r.settings.trackCondition)
        assertTrue(r.settings.any)
    }

    @Test
    fun summaryLeavesOutWhatIsntTracked() {
        val lp = stack.copy(condition = "LP", language = "ja", locationId = 3, location = "Trade binder")
        assertEquals("LP · Japanese · Trade binder", CopyDetails.summary(lp, both))
        assertEquals("NM · Not put away", CopyDetails.summary(stack, both))
        assertEquals("LP · Japanese", CopyDetails.summary(lp, CopySettings(trackCondition = true)))
        assertEquals("Trade binder", CopyDetails.summary(lp, CopySettings(trackLocations = true)))
        assertEquals("", CopyDetails.summary(lp, CopySettings()))
    }

    @Test
    fun stacksLineCountsEachStackWhenThereAreSeveral() {
        assertNull(CopyDetails.stacksLine(listOf(stack), CopySettings()))
        assertEquals("NM · Not put away", CopyDetails.stacksLine(listOf(stack), both))
        val two = listOf(stack.copy(quantity = 2), stack.copy(id = 8, quantity = 1, condition = "LP", locationId = 3, location = "Box"))
        assertEquals("2× NM · Not put away, 1× LP · Box", CopyDetails.stacksLine(two, both))
    }

    @Test
    fun stackChangeSendsOnlyWhatChanged() {
        assertNull(CopyDetails.stackChange(stack, 3))
        assertNull(CopyDetails.stackChange(stack, 3, condition = "NM"))
        val c = CopyDetails.stackChange(stack, 1, condition = "LP")!!
        assertEquals(JsonPrimitive("LP"), c["condition"])
        assertEquals(JsonPrimitive(1), c["count"])
        assertEquals(setOf("condition", "count"), c.keys)
    }

    @Test
    fun stackChangeSendsAnExplicitNullToTakeCopiesOutOfALocation() {
        val inBox = stack.copy(locationId = 3)
        val c = CopyDetails.stackChange(inBox, 3, locationId = null)!!
        assertEquals(JsonNull, c["locationId"])
        assertTrue(json.encodeToString(kotlinx.serialization.json.JsonObject.serializer(), c).contains("\"locationId\":null"))
        assertEquals(JsonPrimitive(5), CopyDetails.stackChange(stack, 3, locationId = 5)!!["locationId"])
    }

    @Test
    fun stackChangeKeepsTheCountWithinTheStack() {
        assertEquals(JsonPrimitive(3), CopyDetails.stackChange(stack, 9, language = "de")!!["count"])
        assertEquals(JsonPrimitive(1), CopyDetails.stackChange(stack, 0, language = "de")!!["count"])
    }

    @Test
    fun pickerOrderPutsChildrenUnderTheirParent() {
        val locs = listOf(
            StorageLocation(1, "Binder"), StorageLocation(2, "Box"),
            StorageLocation(3, "Page 1", parentId = 1), StorageLocation(4, "Orphan", parentId = 99),
        )
        assertEquals(listOf(1, 3, 2, 4), CopyDetails.pickerOrder(locs).map { it.id })
    }

    @Test
    fun readsTheLocationsList() {
        val body = """
            {"locations":[{"id":1,"name":"Trade binder","kind":"binder","parent_id":null,"deck_id":null,"deck_name":null,"sort_order":0,
              "notes":null,"order":0,"label":"Trade binder","copies":1,"cards":1,"value":0.26,"cost":0,"total":{"copies":1,"value":0.26}}],
             "unsorted":{"copies":12,"cards":3,"value":12.53,"cost":0},
             "settings":{"trackCondition":true,"trackPurchasePrice":false,"trackLocations":true}}
        """.trimIndent()
        val r = json.decodeFromString<LocationsResponse>(body)
        assertEquals("Trade binder", r.locations.single().shownLabel)
        assertEquals(12, r.unsorted.copies)
        assertTrue(r.settings.trackLocations)
    }

    // GET /api/inventory/index with copy details on: each printing row ends with its stacks
    private val index = json.decodeFromString<InventoryIndex>(
        """
        {"cards":[
          {"card_id":7167,"name":"Delver of Secrets","printings":[
            [40979,"INR","60","common","foil",3,0.31,"img",[[11,2,"NM","en",null,null,null,null],[12,1,"LP","ja",4,null,null,null]]],
            [41957,"ISD","51","common","foil",1,2.1,"img2",[[13,1,"NM","en",99,null,null,null]]]]},
          {"card_id":17240,"name":"Lightning Bolt","printings":[[79229,"PLST","1","common","nonfoil",6,0.53,"img3",[[14,6,"NM","en",4,null,null,null]]]]}
        ]}
        """.trimIndent(),
    )

    @Test
    fun copiesInOneLocation() {
        val box = copiesIn(index, 4, known = setOf(4))
        assertEquals(listOf("Delver of Secrets" to 1, "Lightning Bolt" to 6), box.map { it.name to it.quantity })
        assertEquals("LP", box[0].condition)
        assertEquals("ja", box[0].language)
        assertEquals("INR", box[0].setCode)
    }

    @Test
    fun copiesNotPutAwayIncludeOnesInDeletedLocations() {
        val nowhere = copiesIn(index, null, known = setOf(4))
        assertEquals(listOf("INR" to 2, "ISD" to 1), nowhere.map { it.setCode to it.quantity })
    }

    @Test
    fun withoutCopyDetailsEveryCopyIsNowhere() {
        val plain = json.decodeFromString<InventoryIndex>("""{"cards":[{"card_id":1,"name":"Shock","printings":[[5,"M21","159","common","nonfoil",4,0.1,null]]}]}""")
        assertEquals(4, copiesIn(plain, null).single().quantity)
        assertTrue(copiesIn(plain, 4).isEmpty())
    }
}
