package com.collinpendleton.decklotus.data

/** Where a card goes in a deck's list: its board, the commander, or its main card type. */
fun deckSection(c: DeckCard): String = when {
    c.board == "sideboard" -> "Sideboard"
    c.board == "maybeboard" -> "Maybeboard"
    c.isCommander != 0 -> "Commander"
    else -> typeSection(c)
}

private fun typeSection(c: DeckCard): String {
    val t = frontType(c)
    return when {
        "Creature" in t -> "Creatures"
        "Planeswalker" in t -> "Planeswalkers"
        "Battle" in t -> "Battles"
        "Instant" in t -> "Instants"
        "Sorcery" in t -> "Sorceries"
        "Artifact" in t -> "Artifacts"
        "Enchantment" in t -> "Enchantments"
        "Land" in t -> "Lands"
        else -> "Other"
    }
}

val SECTION_ORDER = listOf(
    "Commander", "Creatures", "Planeswalkers", "Battles", "Instants", "Sorceries",
    "Artifacts", "Enchantments", "Lands", "Other", "Sideboard", "Maybeboard",
)

/** A card in one section, with the copies of every printing of it there added up. */
data class DeckLine(val card: DeckCard, val quantity: Int)

/** The deck's cards by section, in [SECTION_ORDER], cheapest mana value first within one. */
fun deckSections(cards: List<DeckCard>): List<Pair<String, List<DeckLine>>> = sectionsBy(cards, ::deckSection)

/** The board a card is shown on. The commander, and anything unknown, is with the main deck. */
fun boardOf(c: DeckCard): String = if (isPlayed(c)) "mainboard" else c.board

/** One board's cards by section: the sideboard and maybeboard split by card type like the main deck. */
fun boardSections(cards: List<DeckCard>, board: String): List<Pair<String, List<DeckLine>>> =
    sectionsBy(cards.filter { boardOf(it) == board }) { if (board == "mainboard") deckSection(it) else typeSection(it) }

private fun sectionsBy(cards: List<DeckCard>, section: (DeckCard) -> String): List<Pair<String, List<DeckLine>>> =
    cards.groupBy(section)
        .mapValues { (_, rows) ->
            rows.groupBy { it.cardId }
                .map { (_, same) -> DeckLine(same.first(), same.sumOf { it.quantity }) }
                .sortedWith(compareBy({ it.card.cmc ?: 0.0 }, { it.card.name }))
        }
        .toList()
        .sortedBy { SECTION_ORDER.indexOf(it.first) }

/** The type line of the face you cast. */
private fun frontType(c: DeckCard) = c.typeLine.orEmpty().substringBefore("//")

private fun isPlayed(c: DeckCard) = c.board != "sideboard" && c.board != "maybeboard"

val CARD_TYPES = listOf("Creature", "Planeswalker", "Battle", "Instant", "Sorcery", "Artifact", "Enchantment", "Land")
val MANA_COLORS = listOf("W", "U", "B", "R", "G", "C")

/**
 * The numbers for a deck's stats page. Everything counts copies of the main deck (commander
 * included); the sideboard and maybeboard are only counted.
 */
data class DeckStats(
    val main: Int,
    val sideboard: Int,
    val maybeboard: Int,
    val lands: Int,
    val spells: Int,
    /** Of the spells, by copies; null with no spells. */
    val averageManaValue: Double?,
    /** Spells by mana value 0..6, and 7 or more in the last slot. */
    val curve: List<Int>,
    /** Mana symbols in the spells' costs, by colour (W U B R G C). Hybrid symbols count for each colour. */
    val pips: Map<String, Int>,
    /** Spells of each colour (multicoloured ones count for each); "C" for colourless. */
    val colorSpells: Map<String, Int>,
    /** Copies of each card type in [CARD_TYPES] order, leaving out types with none. An artifact creature counts for both. */
    val types: List<Pair<String, Int>>,
)

private val SYMBOL = Regex("""\{([^}]+)\}""")

fun deckStats(cards: List<DeckCard>): DeckStats {
    val played = cards.filter(::isPlayed)
    val lands = played.filter { "Land" in frontType(it) }
    val spells = played.filter { "Land" !in frontType(it) }
    val spellCount = spells.sumOf { it.quantity }

    val curve = MutableList(8) { 0 }
    for (c in spells) curve[(c.cmc ?: 0.0).toInt().coerceIn(0, 7)] += c.quantity

    val pips = LinkedHashMap<String, Int>()
    val colorSpells = LinkedHashMap<String, Int>()
    for (c in spells) {
        // Front face only, as the cost you pay
        for (m in SYMBOL.findAll(c.manaCost.orEmpty().substringBefore("//"))) {
            val parts = m.groupValues[1].split('/')
            for (p in parts.toSet()) if (p in MANA_COLORS) pips[p] = (pips[p] ?: 0) + c.quantity
        }
        val colors = c.colors.orEmpty().split(',').map { it.trim() }.filter { it in MANA_COLORS }
        for (col in colors.ifEmpty { listOf("C") }) colorSpells[col] = (colorSpells[col] ?: 0) + c.quantity
    }

    val types = CARD_TYPES.map { t -> t to played.filter { t in frontType(it) }.sumOf { it.quantity } }.filter { it.second > 0 }

    return DeckStats(
        main = played.sumOf { it.quantity },
        sideboard = cards.filter { it.board == "sideboard" }.sumOf { it.quantity },
        maybeboard = cards.filter { it.board == "maybeboard" }.sumOf { it.quantity },
        lands = lands.sumOf { it.quantity },
        spells = spellCount,
        averageManaValue = if (spellCount == 0) null else spells.sumOf { (it.cmc ?: 0.0) * it.quantity } / spellCount,
        curve = curve,
        pips = MANA_COLORS.associateWith { pips[it] ?: 0 }.filterValues { it > 0 },
        colorSpells = MANA_COLORS.associateWith { colorSpells[it] ?: 0 }.filterValues { it > 0 },
        types = types,
    )
}

// ---- The deck list ----

enum class DeckSort(val label: String) {
    RECENT("Recent"),
    NAME("Name"),
    /** Most of it owned first. */
    COMPLETE("Complete"),
    /** Most expensive first. */
    PRICE("Price"),
}

/** How much of a deck you own, 0..1, or null before the numbers arrive or for an empty deck. */
fun DeckOwnership.completion(): Double? = when {
    copies > 0 -> (copies - missingCopies).coerceAtLeast(0).toDouble() / copies
    // A server too old to send copies: go by cards
    cards > 0 -> (cards - missingCards).toDouble() / cards
    else -> null
}

/** Nothing left to buy: every copy is yours or a proxy, even if some sit elsewhere. */
fun DeckOwnership.ownsEverything() = cards > 0 && missingCopies == 0

data class DeckListQuery(
    val text: String = "",
    val sort: DeckSort = DeckSort.RECENT,
    /** Only decks in this format; null for all. */
    val format: String? = null,
    /** Cubes instead of decks. */
    val cubes: Boolean = false,
)

/** The decks to show for [q], in its order. */
fun filterDecks(decks: List<DeckListItem>, ownership: Map<Int, DeckOwnership>, q: DeckListQuery): List<DeckListItem> {
    val text = q.text.trim()
    val shown = decks.filter { d ->
        d.isCube == q.cubes &&
            (q.format == null || d.format.equals(q.format, ignoreCase = true)) &&
            (text.isEmpty() || d.name.contains(text, ignoreCase = true))
    }
    val byName = compareBy<DeckListItem, String>(String.CASE_INSENSITIVE_ORDER) { it.name }
    return when (q.sort) {
        DeckSort.NAME -> shown.sortedWith(byName)
        // Dates are "2026-12-04 21:37:14", so text order is date order
        DeckSort.RECENT -> shown.sortedWith(compareByDescending<DeckListItem> { it.updatedAt ?: it.createdAt ?: "" }.then(byName))
        // Decks without numbers yet go last
        DeckSort.COMPLETE -> shown.sortedWith(compareByDescending<DeckListItem> { ownership[it.id]?.completion() ?: -1.0 }.then(byName))
        DeckSort.PRICE -> shown.sortedWith(compareByDescending<DeckListItem> { it.totalPrice ?: 0.0 }.then(byName))
    }
}

/** The formats among decks (or cubes), most used first. */
fun deckFormats(decks: List<DeckListItem>, cubes: Boolean): List<String> =
    decks.filter { it.isCube == cubes }
        .mapNotNull { it.format?.lowercase()?.takeIf(String::isNotBlank) }
        .groupingBy { it }.eachCount()
        .entries.sortedWith(compareByDescending<Map.Entry<String, Int>> { it.value }.thenBy { it.key })
        .map { it.key }
