package com.collinpendleton.decklotus.data

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonPrimitive

// ---- Wire models: `GET /api/shopping` ----

@Serializable
data class ShopDeck(val id: Int, val name: String, val format: String? = null)

/** Copies one deck lists on each board, proxies already taken off. */
@Serializable
data class ShopDeckWant(
    @SerialName("deck_id") val deckId: Int,
    val main: Int = 0,
    val side: Int = 0,
    val maybe: Int = 0,
    val proxied: Int = 0,
    val commander: Boolean = false,
)

/** A printing the decks list, with the copies they list of it. */
@Serializable
data class ShopPrinting(
    @SerialName("printing_id") val printingId: Int,
    @SerialName("set_code") val setCode: String? = null,
    @SerialName("set_name") val setName: String? = null,
    @SerialName("release_date") val releaseDate: String? = null,
    @SerialName("collector_number") val collectorNumber: String? = null,
    val rarity: String? = null,
    @SerialName("image_url") val imageUrl: String? = null,
    val price: Double? = null,
    val quantity: Int = 0,
)

/** One card some deck wants more copies of than you own. */
@Serializable
data class ShopCard(
    @SerialName("card_id") val cardId: Int,
    val name: String,
    @SerialName("mana_cost") val manaCost: String? = null,
    @SerialName("type_line") val typeLine: String? = null,
    /** Copies you own, any printing. */
    val owned: Int = 0,
    /** The cheapest printing's price. */
    val cheapest: Double? = null,
    /** Most-listed first. */
    val printings: List<ShopPrinting> = emptyList(),
    val decks: List<ShopDeckWant> = emptyList(),
    /** One printing per store binder set: [set code, printing id, number, price, image]. */
    val binders: List<JsonArray> = emptyList(),
) {
    val binderPrintings: List<BinderPrinting> by lazy {
        binders.mapNotNull { a ->
            val code = a.getOrNull(0)?.jsonPrimitive?.contentOrNull ?: return@mapNotNull null
            val id = a.getOrNull(1)?.jsonPrimitive?.intOrNull ?: return@mapNotNull null
            BinderPrinting(
                code, id,
                a.getOrNull(2)?.jsonPrimitive?.contentOrNull,
                a.getOrNull(3)?.jsonPrimitive?.doubleOrNull,
                a.getOrNull(4)?.jsonPrimitive?.contentOrNull,
            )
        }
    }
}

data class BinderPrinting(val setCode: String, val printingId: Int, val collectorNumber: String?, val price: Double?, val imageUrl: String?)

@Serializable
data class ShopSet(val name: String = "", @SerialName("release_date") val releaseDate: String = "", val type: String? = null)

@Serializable
data class ShoppingData(
    val decks: List<ShopDeck> = emptyList(),
    val cards: List<ShopCard> = emptyList(),
    val sets: Map<String, ShopSet> = emptyMap(),
)

@Serializable
data class BulkAddItem(val printingId: Int, val cardName: String, val quantity: Int)

@Serializable
data class BulkAddResult(val added: Int = 0, val failed: Int = 0)

// ---- The list ----

/** What goes on the list besides main decks and sideboards. */
@Serializable
data class ShopOptions(
    val maybe: Boolean = false,
    val basics: Boolean = false,
    /** Leave out cards that cost more than this at their cheapest. */
    val maxPrice: Double? = null,
    /** The binder plan may send you to Commander precon binders. */
    val commanderBinders: Boolean = true,
)

enum class ShopSort(val label: String) { PRICE("Price"), NAME("Name"), SET("Set"), BINDER("Binders") }

data class DeckWant(val deckId: Int, val name: String, val quantity: Int, val maybeOnly: Boolean)

/**
 * A card to buy: [need] copies, at [price] each (the printing shown, else the cheapest).
 * The printing fields are the decks' printing, or the binder's in the binder plan.
 */
data class ShopItem(
    val card: ShopCard,
    val need: Int,
    val demand: Int,
    val decks: List<DeckWant>,
    val printingId: Int,
    val setCode: String,
    val setName: String,
    val releaseDate: String,
    val collectorNumber: String,
    val imageUrl: String?,
    val price: Double?,
    /** In the binder plan: the set the decks list, when the binder holds another printing. */
    val listedSet: String? = null,
) {
    val cardId get() = card.cardId
    val name get() = card.name
    val cost get() = (price ?: 0.0) * need

    /** The cheaper of this printing and the card's cheapest. */
    val bestPrice: Double? get() = listOfNotNull(price, card.cheapest).minOrNull()
}

data class ShopGroup(val key: String, val label: String?, val items: List<ShopItem>) {
    val copies get() = items.sumOf { it.need }
    val cost get() = items.sumOf { it.cost }
}

private val BASIC = Regex("""\bBasic\b""")
fun isBasic(card: ShopCard) = BASIC.containsMatchIn(card.typeLine.orEmpty())

/** Copies of each card [selected] decks want and still need, across those decks. */
fun buildShopList(data: ShoppingData, selected: Set<Int>, opts: ShopOptions = ShopOptions()): List<ShopItem> {
    val names = data.decks.associate { it.id to it.name }
    return data.cards.mapNotNull { card ->
        if (!opts.basics && isBasic(card)) return@mapNotNull null
        val wants = card.decks.filter { it.deckId in selected }.mapNotNull { d ->
            val n = d.main + d.side + if (opts.maybe) d.maybe else 0
            if (n <= 0) null else DeckWant(d.deckId, names[d.deckId] ?: "Deck", n, d.main + d.side == 0)
        }.sortedWith(compareByDescending<DeckWant> { it.quantity }.thenBy { it.name })
        val demand = wants.sumOf { it.quantity }
        val need = demand - card.owned
        if (need <= 0) return@mapNotNull null
        val p = card.printings.firstOrNull()
        ShopItem(
            card = card, need = need, demand = demand, decks = wants,
            printingId = p?.printingId ?: 0,
            setCode = p?.setCode.orEmpty(), setName = p?.setName.orEmpty(), releaseDate = p?.releaseDate.orEmpty(),
            collectorNumber = p?.collectorNumber.orEmpty(), imageUrl = p?.imageUrl,
            price = p?.price ?: card.cheapest,
        )
    }
}

/** Items at or under [maxPrice] at their best price, and those left out. Unpriced cards stay. */
fun underCap(items: List<ShopItem>, maxPrice: Double?): Pair<List<ShopItem>, List<ShopItem>> {
    if (maxPrice == null) return items to emptyList()
    return items.partition { it.bestPrice.let { p -> p == null || p <= maxPrice } }
}

private val byName = compareBy<ShopItem> { it.name.lowercase() }
private fun numberKey(n: String) = n.takeWhile { it.isDigit() }.toIntOrNull() ?: Int.MAX_VALUE
private val byNumber = compareBy<ShopItem>({ numberKey(it.collectorNumber) }, { it.collectorNumber }).then(byName)

/** The list laid out for [sort]: one unnamed group, or one per set or binder. */
fun groupShopList(items: List<ShopItem>, sort: ShopSort, sets: Map<String, ShopSet>, commanderBinders: Boolean = true): List<ShopGroup> = when (sort) {
    ShopSort.PRICE -> listOf(ShopGroup("all", null, items.sortedWith(compareByDescending<ShopItem> { it.price ?: -1.0 }.then(byName))))
    ShopSort.NAME -> listOf(ShopGroup("all", null, items.sortedWith(byName)))
    // The set with most cards first: the binder worth opening first
    ShopSort.SET -> items.groupBy { it.setCode }
        .map { (code, list) -> ShopGroup("set:$code", setLabel(code, list.first().setName), list.sortedWith(byNumber)) }
        .sortedWith(compareByDescending<ShopGroup> { it.items.size }.thenByDescending { it.items.first().releaseDate }.thenBy { it.label })
    ShopSort.BINDER -> binderGroups(items, sets, commanderBinders)
}

private fun setLabel(code: String, name: String) = when {
    code.isBlank() -> "Unknown set"
    name.isBlank() -> code.uppercase()
    else -> "$name · ${code.uppercase()}"
}

/**
 * The fewest store binders that between them hold every card, whatever printing the decks list
 * (shared/binders.js planBinders). Each item comes back as the printing in its binder.
 */
fun binderGroups(items: List<ShopItem>, sets: Map<String, ShopSet>, commander: Boolean = true): List<ShopGroup> {
    val usable = { code: String -> sets[code]?.let { commander || it.type != "commander" } == true }
    val binderOf = items.associate { i -> i.cardId to i.card.binderPrintings.filter { usable(it.setCode) }.associateBy { it.setCode } }
    val plan = planBinders(
        items,
        setsOf = { binderOf.getValue(it.cardId).keys.toList() },
        preferred = { it.setCode.uppercase() },
        tieBreak = { sets[it]?.releaseDate.orEmpty() },
    )
    fun dress(item: ShopItem, code: String): ShopItem {
        val b = binderOf.getValue(item.cardId).getValue(code)
        if (code.equals(item.setCode, ignoreCase = true)) return item
        val set = sets[code]
        return item.copy(
            printingId = b.printingId, setCode = code, setName = set?.name.orEmpty(), releaseDate = set?.releaseDate.orEmpty(),
            collectorNumber = b.collectorNumber.orEmpty(), imageUrl = b.imageUrl ?: item.imageUrl,
            price = b.price ?: item.price, listedSet = item.setCode,
        )
    }
    val groups = plan.binders.map { b ->
        ShopGroup("binder:${b.code}", setLabel(b.code, sets[b.code]?.name.orEmpty()), b.items.map { dress(it, b.code) }.sortedWith(byNumber))
    }
    return if (plan.unplaced.isEmpty()) groups else groups + ShopGroup("binder:none", "Not in any binder set", plan.unplaced.sortedWith(byName))
}

data class Binder<T>(val code: String, val items: List<T>, val holds: Int)
data class BinderPlan<T>(val binders: List<Binder<T>>, val unplaced: List<T>)

/**
 * Greedy set cover: open the binder holding the most cards not yet placed, until every card is
 * placed. Then drop binders whose cards all sit in other chosen ones, and put each card in the
 * biggest chosen binder holding it (the one it's listed in, if chosen). Mirrors shared/binders.js.
 */
fun <T> planBinders(items: List<T>, setsOf: (T) -> List<String>, preferred: (T) -> String? = { null }, tieBreak: (String) -> String = { "" }): BinderPlan<T> {
    val setsFor = items.map { setsOf(it).distinct() }
    val holders = LinkedHashMap<String, MutableList<Int>>()
    setsFor.forEachIndexed { i, sets -> sets.forEach { holders.getOrPut(it) { mutableListOf() } += i } }

    val unplaced = items.filterIndexed { i, _ -> setsFor[i].isEmpty() }
    val open = items.indices.filter { setsFor[it].isNotEmpty() }.toMutableSet()
    val chosen = mutableListOf<String>()
    while (open.isNotEmpty()) {
        var best: String? = null
        var bestKey: Triple<Int, Int, String>? = null
        for ((code, idxs) in holders) {
            if (code in chosen) continue
            var gain = 0
            var liked = 0
            for (i in idxs) {
                if (i !in open) continue
                gain++
                if (preferred(items[i]) == code) liked++
            }
            if (gain == 0) continue
            val key = Triple(gain, liked, tieBreak(code))
            if (bestKey == null || compareValuesBy(key, bestKey, { it.first }, { it.second }, { it.third }) > 0) {
                best = code
                bestKey = key
            }
        }
        if (best == null) break
        chosen += best
        holders.getValue(best).forEach { open -= it }
    }

    val size = { code: String -> holders.getValue(code).size }
    val kept = LinkedHashSet(chosen)
    for (code in chosen.sortedBy(size)) {
        val others = kept - code
        if (others.isNotEmpty() && holders.getValue(code).all { i -> setsFor[i].any { it in others } }) kept -= code
    }

    val assigned = kept.associateWith { mutableListOf<T>() }
    items.forEachIndexed { i, item ->
        val options = setsFor[i].filter { it in kept }
        if (options.isEmpty()) return@forEachIndexed
        val pref = preferred(item)
        val home = if (pref in options) pref!! else options.sortedWith(compareByDescending<String>(size).thenByDescending(tieBreak)).first()
        assigned.getValue(home) += item
    }
    val binders = assigned.filterValues { it.isNotEmpty() }
        .map { (code, list) -> Binder(code, list.toList(), size(code)) }
        .sortedWith(compareByDescending<Binder<T>> { it.items.size }.thenByDescending { it.holds }.thenByDescending { tieBreak(it.code) })
    return BinderPlan(binders, unplaced)
}

// ---- The checklist ----

/** Copies of [item] ticked off as found: card id to copies. */
fun foundOf(item: ShopItem, ticks: Map<Int, Int>) = (ticks[item.cardId] ?: 0).coerceIn(0, item.need)

/**
 * Ticks still worth keeping against [needs] (card id to copies needed by any deck): cards no
 * longer needed drop off, and none counts more copies than are needed.
 */
fun reconcileTicks(ticks: Map<Int, Int>, needs: Map<Int, Int>): Map<Int, Int> =
    ticks.mapNotNull { (id, n) -> needs[id]?.let { need -> (id to minOf(n, need)).takeIf { it.second > 0 } } }.toMap()

data class ShopProgress(val foundCards: Int, val cards: Int, val foundCost: Double, val cost: Double, val foundCopies: Int, val copies: Int)

fun shopProgress(items: List<ShopItem>, ticks: Map<Int, Int>): ShopProgress {
    var foundCards = 0
    var foundCost = 0.0
    var foundCopies = 0
    for (i in items) {
        val f = foundOf(i, ticks)
        if (f >= i.need) foundCards++
        foundCopies += f
        foundCost += f * (i.price ?: 0.0)
    }
    return ShopProgress(foundCards, items.size, foundCost, items.sumOf { it.cost }, foundCopies, items.sumOf { it.need })
}

/** "4 Lightning Bolt" lines for what's still to find, in the order given; [sets] adds "(M10) 146". */
fun shopListText(items: List<ShopItem>, ticks: Map<Int, Int>, sets: Boolean = false): String =
    items.mapNotNull { i ->
        val left = i.need - foundOf(i, ticks)
        if (left <= 0) return@mapNotNull null
        buildString {
            append("$left ${i.name}")
            if (sets && i.setCode.isNotBlank()) {
                append(" (${i.setCode.uppercase()})")
                if (i.collectorNumber.isNotBlank()) append(" ${i.collectorNumber}")
            }
        }
    }.joinToString("\n")

/** What to send to the collection for the ticked cards, each in the printing shown. */
fun foundRequests(items: List<ShopItem>, ticks: Map<Int, Int>): List<BulkAddItem> =
    items.mapNotNull { i ->
        val f = foundOf(i, ticks)
        if (f <= 0 || i.printingId == 0) null else BulkAddItem(i.printingId, i.name, f)
    }

/** Copies any deck still needs of each card, maybeboards and basics included: what ticks are kept against. */
fun allNeeds(data: ShoppingData): Map<Int, Int> =
    buildShopList(data, data.decks.map { it.id }.toSet(), ShopOptions(maybe = true, basics = true)).associate { it.cardId to it.need }

/** Decks of [items] that want ticked cards, oldest first (the order decks are handed copies). */
fun decksWantingFound(items: List<ShopItem>, ticks: Map<Int, Int>): List<Int> =
    items.filter { foundOf(it, ticks) > 0 }.flatMap { i -> i.decks.filterNot { it.maybeOnly }.map { it.deckId } }.distinct().sorted()
