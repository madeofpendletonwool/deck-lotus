package com.collinpendleton.decklotus.data

/*
 * A deck as it will look once an edit is saved, shown straight away. They follow what the server
 * does, so the reload after saving rarely changes anything.
 */

val BOARDS = listOf("mainboard", "sideboard", "maybeboard")

fun boardLabel(board: String) = when (board) {
    "sideboard" -> "Sideboard"
    "maybeboard" -> "Maybeboard"
    else -> "Mainboard"
}

private fun DeckDetail.editRow(deckCardId: Int, edit: (DeckCard) -> DeckCard) =
    copy(cards = cards.map { if (it.deckCardId == deckCardId) edit(it) else it })

/** The deck without that row. */
fun DeckDetail.withoutRow(deckCardId: Int) = copy(cards = cards.filterNot { it.deckCardId == deckCardId })

/** [quantity] copies in the row; 0 removes it. Fewer copies can't hold more of yours or proxies than they need. */
fun DeckDetail.withQuantity(deckCardId: Int, quantity: Int): DeckDetail =
    if (quantity <= 0) withoutRow(deckCardId)
    else editRow(deckCardId) {
        val owned = it.ownedQuantity.coerceAtMost(quantity)
        it.copy(quantity = quantity, ownedQuantity = owned, proxyQuantity = it.proxyQuantity.coerceAtMost(quantity - owned))
    }

fun DeckDetail.withCommander(deckCardId: Int, commander: Boolean) =
    editRow(deckCardId) { it.copy(isCommander = if (commander) 1 else 0) }

/**
 * The deck holds a printing once per board, so a move onto a board that already has the row's
 * printing joins the two rows.
 */
fun DeckDetail.withBoard(deckCardId: Int, board: String): DeckDetail {
    val row = cards.firstOrNull { it.deckCardId == deckCardId } ?: return this
    if (row.board == board) return this
    val into = cards.firstOrNull { it.deckCardId != deckCardId && it.printingId == row.printingId && it.board == board }
        ?: return editRow(deckCardId) { it.copy(board = board) }
    return withoutRow(deckCardId).editRow(into.deckCardId) { it.merged(row) }
}

/** The row moved to another printing, joining a row of the same board that already has it. */
fun DeckDetail.withPrinting(deckCardId: Int, p: Printing): DeckDetail {
    val row = cards.firstOrNull { it.deckCardId == deckCardId } ?: return this
    if (row.printingId == p.id) return this
    val into = cards.firstOrNull { it.deckCardId != deckCardId && it.printingId == p.id && it.board == row.board }
    if (into != null) return withoutRow(deckCardId).editRow(into.deckCardId) { it.merged(row) }
    return editRow(deckCardId) {
        it.copy(printingId = p.id, imageUrl = p.imageUrl, setCode = p.setCode, setName = p.setName, collectorNumber = p.collectorNumber, rarity = p.rarity)
    }
}

private fun DeckCard.merged(other: DeckCard) = copy(
    quantity = quantity + other.quantity,
    ownedQuantity = ownedQuantity + other.ownedQuantity,
    proxyQuantity = proxyQuantity + other.proxyQuantity,
    isCommander = maxOf(isCommander, other.isCommander),
)

/** Every row of one card, mainboard first. */
fun DeckDetail.rowsOf(cardId: Int): List<DeckCard> =
    cards.filter { it.cardId == cardId }.sortedWith(compareBy({ BOARDS.indexOf(it.board) }, { it.deckCardId }))

/** The deck as a plain list ("4 Lightning Bolt"), commander first, then a sideboard and maybeboard. */
fun deckListText(d: DeckDetail): String {
    fun lines(rows: List<DeckCard>) = rows.groupBy { it.name }.map { (name, same) -> "${same.sumOf { it.quantity }} $name" }
    val main = d.cards.filter { it.board == "mainboard" }
    return buildList {
        val (commanders, rest) = main.partition { it.commander }
        if (commanders.isNotEmpty()) {
            add("Commander"); addAll(lines(commanders)); add("")
            add("Deck")
        }
        addAll(lines(rest))
        for (board in listOf("sideboard", "maybeboard")) {
            val rows = d.cards.filter { it.board == board }
            if (rows.isNotEmpty()) { add(""); add(boardLabel(board)); addAll(lines(rows)) }
        }
    }.joinToString("\n")
}
