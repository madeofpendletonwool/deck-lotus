package com.collinpendleton.decklotus.data

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

// Set completion: `GET /api/exchange/sets` and `/api/exchange/sets/:code`.

/**
 * How a set is counted. [variants] counts every version in the set (showcase, borderless, promos)
 * rather than the main run; [anyPrinting] counts a card you own in any printing as owned.
 */
@Serializable
data class SetOptions(val variants: Boolean = false, val anyPrinting: Boolean = false) {
    fun query() = "scope=${if (variants) "all" else "main"}&match=${if (anyPrinting) "card" else "printing"}"
}

@Serializable
data class RarityCount(val total: Int = 0, val owned: Int = 0)

@Serializable
data class SetProgress(
    val code: String,
    val name: String,
    val type: String? = null,
    @SerialName("release_date") val releaseDate: String? = null,
    @SerialName("online_only") val onlineOnly: Boolean = false,
    val total: Int = 0,
    val owned: Int = 0,
    val percent: Double = 0.0,
    val byRarity: Map<String, RarityCount> = emptyMap(),
    /** What your copies from the set are worth. */
    val value: Double = 0.0,
    /** Your copies from the set. */
    val copies: Int = 0,
)

@Serializable
data class SetsCompletion(val sets: List<SetProgress> = emptyList())

@Serializable
data class SetInfo(
    val code: String,
    val name: String,
    val type: String? = null,
    @SerialName("release_date") val releaseDate: String? = null,
)

/** One collector number in a set. */
@Serializable
data class SetSlot(
    @SerialName("printing_id") val printingId: Int,
    @SerialName("card_id") val cardId: Int,
    val name: String? = null,
    @SerialName("type_line") val typeLine: String? = null,
    @SerialName("collector_number") val number: String? = null,
    val rarity: String? = null,
    @SerialName("image_url") val imageUrl: String? = null,
    val owned: Boolean = false,
    /** Your copies of this printing. */
    val copies: Int = 0,
    /** Your copies of the card in any printing. */
    @SerialName("card_copies") val cardCopies: Int = 0,
    /** Cheapest price to buy it. */
    val price: Double? = null,
)

@Serializable
data class SetSummary(
    val total: Int = 0,
    val owned: Int = 0,
    val percent: Double = 0.0,
    val missing: Int = 0,
    val costToComplete: Double = 0.0,
    val unpriced: Int = 0,
    val value: Double = 0.0,
)

@Serializable
data class SetCompletion(val set: SetInfo, val slots: List<SetSlot> = emptyList(), val summary: SetSummary = SetSummary())

enum class SetSort(val label: String) { NEWEST("Newest"), COMPLETE("Most complete"), VALUE("Value"), NAME("Name") }

/**
 * The sets to list: ones you own a card from (or every paper set with [all]), matching [query]
 * by name or code, in [sort] order.
 */
fun filterSets(sets: List<SetProgress>, query: String, sort: SetSort, all: Boolean): List<SetProgress> {
    val q = query.trim()
    val shown = sets.filter { s ->
        (all || s.owned > 0 || s.copies > 0) && !s.onlineOnly && s.total > 0 &&
            (q.isEmpty() || s.name.contains(q, ignoreCase = true) || s.code.equals(q, ignoreCase = true))
    }
    return when (sort) {
        SetSort.NEWEST -> shown.sortedByDescending { it.releaseDate.orEmpty() }
        SetSort.COMPLETE -> shown.sortedWith(compareByDescending<SetProgress> { it.owned.toDouble() / it.total }.thenByDescending { it.owned })
        SetSort.VALUE -> shown.sortedByDescending { it.value }
        SetSort.NAME -> shown.sortedBy { it.name.lowercase() }
    }
}

enum class SlotFilter(val label: String) { ALL("All"), OWNED("Owned"), MISSING("Missing") }

/** The cards still missing from a set as "1 Lightning Bolt (M10) 146" lines. */
fun missingText(set: SetCompletion): String =
    set.slots.filterNot { it.owned }.joinToString("\n") { "1 ${it.name ?: "?"} (${set.set.code.uppercase()}) ${it.number.orEmpty()}".trimEnd() }
