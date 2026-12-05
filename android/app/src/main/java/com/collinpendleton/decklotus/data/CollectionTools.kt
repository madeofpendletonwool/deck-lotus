package com.collinpendleton.decklotus.data

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull

/** What's kept of the collection for offline use: the cards as last listed, unfiltered. */
@Serializable
data class SavedCollection(val cards: List<InventoryCard>, val stats: InventoryStats? = null)

/** At most this many cards are kept offline. */
const val SAVED_COLLECTION_MAX = 2000

/**
 * The saved collection narrowed and sorted like [q] would be on the server. A card needs every
 * colour picked; C picks colourless cards too.
 */
fun filterSavedCollection(cards: List<InventoryCard>, q: InventoryQuery): List<InventoryCard> {
    val name = q.name.trim()
    val sets = q.sets.map { it.lowercase() }.toSet()
    val shown = cards.filter { c ->
        (name.isEmpty() || c.name.contains(name, ignoreCase = true)) &&
            (q.type == null || c.typeLine?.contains(q.type, ignoreCase = true) == true) &&
            colorsMatch(c.colors, q.colors) &&
            (sets.isEmpty() || c.printings.any { it.setCode.lowercase() in sets }) &&
            when (q.finish) {
                "foil" -> c.printings.any { it.finish != "nonfoil" }
                "nonfoil" -> c.printings.any { it.finish == "nonfoil" }
                else -> true
            } &&
            when (q.availability) {
                "available" -> c.available > 0
                "in_decks" -> c.totalInDecks > 0
                else -> true
            }
    }
    return when (q.sort) {
        "name" -> shown.sortedBy { it.name.lowercase() }
        "value" -> shown.sortedByDescending { it.totalValue }
        "quantity" -> shown.sortedByDescending { it.totalOwned }
        else -> shown
    }
}

/** Same rule as the server: every colour picked, or (with C) colourless. */
private fun colorsMatch(colors: String?, picked: Set<String>): Boolean {
    if (picked.isEmpty()) return true
    val has = colors.orEmpty().split(',', ' ', '[', ']', '"').filter { it.isNotBlank() }.toSet()
    val wanted = picked - "C"
    val all = wanted.isNotEmpty() && wanted.all { it in has }
    return if ("C" in picked) all || has.isEmpty() else all
}

/** The sets [cards] have copies from, with how many of the cards, for when the server can't say. */
fun setsOf(cards: List<InventoryCard>): List<OwnedSet> =
    cards.flatMap { c -> c.printings.map { it to c.cardId } }.groupBy { it.first.setCode.uppercase() }.map { (code, ps) ->
        OwnedSet(code, ps.firstNotNullOfOrNull { it.first.setName } ?: code, ownedCount = ps.map { it.second }.distinct().size)
    }.sortedBy { it.name.lowercase() }

/** One owned printing and finish, as the collection export lists it. */
data class ExportLine(val quantity: Int, val name: String, val setCode: String, val number: String?, val finish: String)

/**
 * `GET /api/inventory/index` lists each card's printings as arrays:
 * [printing_id, set_code, collector_number, rarity, finish, quantity, price, image_url, ...].
 */
@Serializable
data class IndexCard(
    @kotlinx.serialization.SerialName("card_id") val cardId: Int,
    val name: String = "",
    val printings: List<JsonArray> = emptyList(),
) {
    fun lines(): List<ExportLine> = printings.mapNotNull { p ->
        fun str(i: Int) = (p.getOrNull(i) as? JsonPrimitive)?.contentOrNull
        val qty = (p.getOrNull(5) as? JsonPrimitive)?.intOrNull ?: return@mapNotNull null
        val set = str(1) ?: return@mapNotNull null
        if (qty <= 0) null else ExportLine(qty, name, set, str(2), str(4) ?: "nonfoil")
    }
}

@Serializable
data class InventoryIndex(val cards: List<IndexCard> = emptyList())

/**
 * The collection as "4 Lightning Bolt (M10) 146" lines, foils marked *F* and etched *E*, by name
 * then set. Deck Lotus, Moxfield and most other sites read this.
 */
fun collectionText(lines: List<ExportLine>): String =
    lines.sortedWith(compareBy({ it.name.lowercase() }, { it.setCode.lowercase() }, { it.number.orEmpty() }))
        .joinToString("\n") { l ->
            buildString {
                append("${l.quantity} ${l.name} (${l.setCode.uppercase()})")
                l.number?.takeIf { it.isNotBlank() }?.let { append(" $it") }
                when (l.finish) {
                    "foil" -> append(" *F*")
                    "etched" -> append(" *E*")
                }
            }
        }
