package com.collinpendleton.decklotus.data

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull

// Copy details and storage locations (`/api/copies`, shared/copies.js). Copies of a card are kept
// in "stacks": identical copies (printing, finish, condition, language, location) kept together.
// Condition and language, and locations, are each switched on per account; off, the server keeps
// every copy NM, English and not put away anywhere.

/** Which copy details this account keeps track of. */
@Serializable
data class CopySettings(
    val trackCondition: Boolean = false,
    val trackPurchasePrice: Boolean = false,
    val trackLocations: Boolean = false,
) {
    val any get() = trackCondition || trackLocations
}

/** A binder, box or deck box. Locations nest one level: [label] is "Parent › Name". */
@Serializable
data class StorageLocation(
    val id: Int,
    val name: String = "",
    val kind: String = "binder",
    @SerialName("parent_id") val parentId: Int? = null,
    @SerialName("deck_id") val deckId: Int? = null,
    @SerialName("deck_name") val deckName: String? = null,
    val label: String = "",
    val copies: Int = 0,
    val cards: Int = 0,
    val value: Double = 0.0,
) {
    val shownLabel get() = label.ifEmpty { name }
}

@Serializable
data class LocationTotals(val copies: Int = 0, val cards: Int = 0, val value: Double = 0.0)

@Serializable
data class LocationsResponse(
    val locations: List<StorageLocation> = emptyList(),
    /** Copies not put away anywhere. */
    val unsorted: LocationTotals = LocationTotals(),
    val settings: CopySettings = CopySettings(),
)

/** One stack of a card's copies. */
@Serializable
data class CardStack(
    val id: Int,
    @SerialName("printing_id") val printingId: Int,
    val finish: String = "nonfoil",
    val quantity: Int = 0,
    val condition: String = "NM",
    val language: String = "en",
    @SerialName("location_id") val locationId: Int? = null,
    /** The location's label, or null for nowhere. */
    val location: String? = null,
    val notes: String? = null,
    @SerialName("set_code") val setCode: String = "",
    @SerialName("collector_number") val number: String? = null,
    @SerialName("set_name") val setName: String? = null,
    @SerialName("image_url") val imageUrl: String? = null,
    /** Worth of one copy, condition taken into account. */
    @SerialName("value_each") val valueEach: Double? = null,
)

@Serializable
data class CardStacks(val stacks: List<CardStack> = emptyList(), val settings: CopySettings = CopySettings())

object CopyDetails {
    val CONDITIONS = listOf("NM", "LP", "MP", "HP", "DMG")
    val CONDITION_NAMES = mapOf("NM" to "Near Mint", "LP" to "Lightly Played", "MP" to "Moderately Played", "HP" to "Heavily Played", "DMG" to "Damaged")

    /** Same list and order as shared/copies.js. */
    val LANGUAGES = listOf(
        "en" to "English", "es" to "Spanish", "fr" to "French", "de" to "German", "it" to "Italian",
        "pt" to "Portuguese (Brazil)", "ja" to "Japanese", "ko" to "Korean", "ru" to "Russian",
        "zhs" to "Chinese Simplified", "zht" to "Chinese Traditional", "ph" to "Phyrexian",
    )

    val KINDS = listOf("binder" to "Binder", "box" to "Box", "deck_box" to "Deck box", "other" to "Other")

    fun languageName(code: String) = LANGUAGES.firstOrNull { it.first == code }?.second ?: code.uppercase()
    fun kindName(kind: String) = KINDS.firstOrNull { it.first == kind }?.second ?: "Other"

    /**
     * A stack's details as a short line, leaving out what isn't tracked and the defaults
     * ("LP · Japanese · Binder 2", or "Not put away").
     */
    fun summary(s: CardStack, settings: CopySettings): String = listOfNotNull(
        s.condition.takeIf { settings.trackCondition },
        s.language.takeIf { settings.trackCondition && it != "en" }?.let(::languageName),
        if (settings.trackLocations) s.location ?: "Not put away" else null,
    ).joinToString(" · ")

    /**
     * The body of `PATCH /api/copies/stacks/:id` to change [count] of a stack's copies (all of
     * them when [count] is the stack's size). Only fields that differ are sent; null when nothing
     * does. A location of null means "not put away", which has to go as an explicit null.
     */
    fun stackChange(
        stack: CardStack,
        count: Int,
        condition: String = stack.condition,
        language: String = stack.language,
        locationId: Int? = stack.locationId,
    ): JsonObject? {
        val fields = buildMap {
            if (condition != stack.condition) put("condition", JsonPrimitive(condition))
            if (language != stack.language) put("language", JsonPrimitive(language))
            if (locationId != stack.locationId) put("locationId", locationId?.let(::JsonPrimitive) ?: JsonNull)
        }
        if (fields.isEmpty()) return null
        val n = count.coerceIn(1, stack.quantity.coerceAtLeast(1))
        return JsonObject(fields + ("count" to JsonPrimitive(n)))
    }

    /** Line under a copy on the card page: each stack's details ("2× LP · Binder 1, 1× NM · Not put away"). */
    fun stacksLine(stacks: List<CardStack>, settings: CopySettings): String? {
        if (!settings.any || stacks.isEmpty()) return null
        val parts = stacks.map { it to summary(it, settings) }
        return if (parts.size == 1) parts[0].second else parts.joinToString(", ") { (st, sum) -> "${st.quantity}× $sum" }
    }

    /** Locations with each child after its parent, as the server orders them, for a picker. */
    fun pickerOrder(locations: List<StorageLocation>): List<StorageLocation> {
        val ids = locations.map { it.id }.toSet()
        val top = locations.filter { it.parentId == null || it.parentId !in ids }
        return top.flatMap { p -> listOf(p) + locations.filter { it.parentId == p.id } }
    }
}

/** A copy in one location, read from `GET /api/inventory/index`. */
data class LocatedCopy(
    val cardId: Int,
    val name: String,
    val printingId: Int,
    val setCode: String,
    val number: String?,
    val finish: String,
    val imageUrl: String?,
    val price: Double?,
    val quantity: Int,
    val condition: String,
    val language: String,
)

/**
 * The copies in location [locationId] (null: not put away anywhere), by name then set. With copy
 * details on, each index printing row carries its stacks at [8]:
 * [stack_id, quantity, condition, language, location_id, ...]. Without them every copy is nowhere.
 * Copies pointing at a location not in [known] count as nowhere, as the server counts them.
 */
fun copiesIn(index: InventoryIndex, locationId: Int?, known: Set<Int>? = null): List<LocatedCopy> {
    val out = ArrayList<LocatedCopy>()
    for (c in index.cards) for (p in c.printings) {
        fun str(i: Int) = (p.getOrNull(i) as? JsonPrimitive)?.contentOrNull
        fun int(i: Int) = (p.getOrNull(i) as? JsonPrimitive)?.intOrNull
        val printingId = int(0) ?: continue
        val setCode = str(1) ?: continue
        val stacks = p.getOrNull(8) as? JsonArray
        val base = LocatedCopy(
            c.cardId, c.name, printingId, setCode, str(2), str(4) ?: "nonfoil", str(7),
            str(6)?.toDoubleOrNull(), 0, "NM", "en",
        )
        if (stacks == null) {
            val q = int(5) ?: 0
            if (locationId == null && q > 0) out += base.copy(quantity = q)
            continue
        }
        for (s in stacks) {
            val a = s as? JsonArray ?: continue
            fun sStr(i: Int) = (a.getOrNull(i) as? JsonPrimitive)?.contentOrNull
            val q = (a.getOrNull(1) as? JsonPrimitive)?.intOrNull ?: 0
            val loc = (a.getOrNull(4) as? JsonPrimitive)?.intOrNull?.takeIf { known == null || it in known }
            if (q > 0 && loc == locationId) out += base.copy(quantity = q, condition = sStr(2) ?: "NM", language = sStr(3) ?: "en")
        }
    }
    return out.sortedWith(compareBy({ it.name.lowercase() }, { it.setCode.lowercase() }, { it.number.orEmpty() }))
}
