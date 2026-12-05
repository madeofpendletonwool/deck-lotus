package com.collinpendleton.decklotus.ui

import com.collinpendleton.decklotus.data.userMessage
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.collinpendleton.decklotus.data.DeckCard
import com.collinpendleton.decklotus.data.DeckCardCopies
import com.collinpendleton.decklotus.data.Printing
import com.collinpendleton.decklotus.data.boardLabel
import com.collinpendleton.decklotus.data.hasCommander
import com.collinpendleton.decklotus.data.rowsOf
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

/**
 * One card of a deck, to change: copies, board, commander, printing, and which of the copies are
 * yours or proxies. A card on more than one board (or in two printings) shows each row to pick.
 */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
fun DeckCardSheet(deckId: Int, cardId: Int, startRowId: Int, onDismiss: () -> Unit) {
    val deps = appDeps()
    val store = deps.decks
    val nav = nav
    val snacks = LocalSnacks.current
    val deck by remember(deckId) { store.observe(deckId) }.collectAsStateWithLifecycle()
    val detail = deck.detail ?: return
    val rows = remember(detail, cardId) { detail.rowsOf(cardId) }
    var selectedId by remember { mutableIntStateOf(startRowId) }
    // A row that merged into another (a board move, say) hands over to what's left
    val row = rows.firstOrNull { it.deckCardId == selectedId } ?: rows.firstOrNull()
    LaunchedEffect(row == null) { if (row == null) onDismiss() }
    row ?: return

    var copies by remember { mutableStateOf<DeckCardCopies?>(null) }
    var busy by remember { mutableStateOf(false) }
    var message by remember { mutableStateOf<String?>(null) }
    var choosingPrinting by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val holds = row.board != "maybeboard"

    // Where the copies are, again whenever the row changes
    LaunchedEffect(row.deckCardId, row.quantity, row.ownedQuantity, row.proxyQuantity, holds) {
        copies = if (holds) runCatching { store.copiesOf(deckId, row) }.getOrNull() else null
    }

    fun removeRow(r: DeckCard) {
        store.remove(deckId, r)
        if (rows.size <= 1) onDismiss()
        snacks.show("Removed ${r.name}", "Undo") { store.restore(deckId, r) }
    }

    /** Runs a change that waits for the server, showing what went wrong in the sheet. */
    fun run(block: suspend () -> String?) {
        if (busy) return
        busy = true
        message = null
        scope.launch {
            try {
                message = block()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                message = e.userMessage("Couldn't save that")
            }
            busy = false
        }
    }

    deck.saveError?.let { err ->
        LaunchedEffect(err) {
            message = err
            store.clearSaveError(deckId)
        }
    }

    val card by remember(cardId) { deps.cards.observe(cardId) }.collectAsStateWithLifecycle()
    // One entry per physical printing (double-faced cards have a row per face)
    val printings: List<Printing> = remember(card.card) { card.card?.printings.orEmpty().distinctBy { it.physicalKey } }

    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = rememberModalBottomSheetState(), containerColor = Lotus.surface) {
        if (busy) LinearProgressIndicator(Modifier.fillMaxWidth().padding(horizontal = 16.dp), color = Lotus.gold, trackColor = Lotus.surface2)
        LazyColumn(Modifier.fillMaxWidth(), contentPadding = PaddingValues(start = 16.dp, end = 16.dp, bottom = 24.dp)) {
            item(key = "head") {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    CardImage(row.imageUrl, row.name, Modifier.width(64.dp).aspectRatio(CARD_ASPECT), corner = 5)
                    Column(Modifier.weight(1f).padding(start = 12.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(row.name, color = Lotus.text, fontSize = 18.sp, fontWeight = FontWeight.SemiBold, maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                            ManaCost(row.manaCost, Modifier.padding(start = 6.dp), pip = 14)
                        }
                        Text(
                            listOfNotNull(row.setCode?.uppercase()?.let { "$it #${row.collectorNumber ?: "?"}" }, deck.price?.priceOf(row.deckCardId)?.let { "${money.format(it)} each" }).joinToString(" · "),
                            color = Lotus.muted, fontSize = 12.sp,
                        )
                        TextButton(onClick = { onDismiss(); nav.openCard(row.cardId, row.printingId) }, contentPadding = PaddingValues(0.dp)) { Text("Open card page") }
                    }
                }
            }
            // Near the top, where it's seen with the sheet half open
            message?.let { m -> item(key = "message") { Text(m, color = Lotus.gold, fontSize = 13.sp, modifier = Modifier.padding(top = 8.dp)) } }
            if (rows.size > 1) item(key = "rows") {
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.padding(top = 8.dp)) {
                    rows.forEach { r ->
                        FilterChip(
                            selected = r.deckCardId == row.deckCardId, onClick = { selectedId = r.deckCardId; message = null; choosingPrinting = false },
                            label = { Text("${boardLabel(r.board)} · ${r.setCode?.uppercase() ?: "?"} ×${r.quantity}") },
                        )
                    }
                }
            }
            item(key = "qty") {
                Row(Modifier.fillMaxWidth().padding(top = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text("Copies", color = Lotus.text, fontSize = 15.sp, modifier = Modifier.weight(1f))
                    Stepper(row.quantity, onChange = { q -> if (q <= 0) removeRow(row) else store.setQuantity(deckId, row, q) })
                }
            }
            item(key = "board") {
                Row(Modifier.padding(top = 10.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    BOARD_CHOICES.forEach { (value, label) ->
                        FilterChip(selected = row.board == value, onClick = { if (row.board != value) store.moveBoard(deckId, row, value) }, label = { Text(label) })
                    }
                }
            }
            if (hasCommander(detail.format) && row.board == "mainboard") item(key = "cmdr") {
                SwitchRow("Commander", row.commander) { store.setCommander(deckId, row, it) }
            }

            // ---- Printing ----
            item(key = "printing") {
                Row(Modifier.fillMaxWidth().padding(top = 14.dp), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text("Printing", color = Lotus.text2, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                        Text(row.setName ?: row.setCode?.uppercase() ?: "", color = Lotus.text, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                    if (printings.size > 1 || card.card == null) TextButton(onClick = { choosingPrinting = !choosingPrinting }) {
                        Text(if (choosingPrinting) "Done" else "Change")
                    }
                }
            }
            if (choosingPrinting) {
                if (card.card == null) item(key = "p-loading") { Loading(Modifier.fillMaxWidth().padding(16.dp)) }
                items(printings, key = { "p-${it.physicalKey}" }) { p ->
                    val on = row.setCode.equals(p.setCode, ignoreCase = true) && row.collectorNumber == p.collectorNumber
                    PrintingChoice(p, on) {
                        if (!on) store.changePrinting(deckId, row, p)
                        choosingPrinting = false
                    }
                }
            }

            // ---- Your copies ----
            item(key = "copies") {
                HorizontalDivider(color = Lotus.border, modifier = Modifier.padding(top = 14.dp))
                if (!holds) {
                    Text(
                        "Maybeboard cards don't hold your copies. Move it to the mainboard or sideboard to count it.",
                        color = Lotus.muted, fontSize = 13.sp, modifier = Modifier.padding(top = 12.dp),
                    )
                } else {
                    YourCopies(row, copies, busy,
                        onOwned = { n, from, bought ->
                            run {
                                val r = store.setOwned(deckId, row, n, from, bought)
                                when {
                                    r.short > 0 -> "No free copy left. Take one from another deck, or mark it bought."
                                    r.added > 0 -> "Added ${r.added} to your collection"
                                    else -> null
                                }
                            }
                        },
                        onProxies = { n -> run { store.setProxies(deckId, row, n); null } },
                    )
                }
            }
            item(key = "remove") {
                TextButton(onClick = { removeRow(row) }, modifier = Modifier.padding(top = 10.dp)) {
                    Text(if (rows.size > 1) "Remove these ${row.quantity} from the ${boardLabel(row.board).lowercase()}" else "Remove from deck", color = Lotus.danger)
                }
            }
        }
    }
}

/**
 * How many of the row's copies are yours, and ways to fill the rest: free copies, copies from
 * another deck, copies just bought, or proxies.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun YourCopies(row: DeckCard, copies: DeckCardCopies?, busy: Boolean, onOwned: (Int, List<Int>, Boolean) -> Unit, onProxies: (Int) -> Unit) {
    val owned = row.ownedQuantity
    val short = (row.quantity - owned).coerceAtLeast(0)
    val toFind = (short - row.proxyQuantity).coerceAtLeast(0)
    Column(Modifier.padding(top = 12.dp)) {
        Text("Your copies", color = Lotus.text2, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
        Text(
            buildString {
                append(if (owned >= row.quantity) "All ${row.quantity} are yours" else "$owned of ${row.quantity} are yours")
                if (row.proxyQuantity > 0) append(" · ${row.proxyQuantity} proxied")
                if (toFind > 0) append(" · $toFind to find")
            },
            color = if (toFind == 0) Lotus.success else Lotus.text, fontSize = 14.sp,
        )
        Row(Modifier.fillMaxWidth().padding(top = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text("Yours in this deck", color = Lotus.text, fontSize = 15.sp)
                copies?.let { c -> Text("${c.free} free in your collection", color = Lotus.muted, fontSize = 12.sp) }
            }
            Stepper(owned, onChange = { n -> if (!busy) onOwned(n, emptyList(), false) }, removable = false, min = 0, max = row.quantity)
        }
        if (short > 0) {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(4.dp), modifier = Modifier.padding(top = 6.dp)) {
                val free = copies?.free ?: row.freeQuantity
                if (free > 0) OutlinedButton(onClick = { onOwned(owned + minOf(short, free), emptyList(), false) }, enabled = !busy) {
                    Text("Put in ${copiesText(minOf(short, free))} you have free")
                }
                copies?.elsewhere.orEmpty().filter { it.held > 0 }.forEach { d ->
                    OutlinedButton(onClick = { onOwned(owned + minOf(short, d.held), listOf(d.deckId), false) }, enabled = !busy) {
                        Text("Take ${minOf(short, d.held)} from ${d.name}", maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
                OutlinedButton(onClick = { onOwned(row.quantity, emptyList(), true) }, enabled = !busy) {
                    Text("Bought ${copiesText(short)}")
                }
            }
        }
        if (short > 0 || row.proxyQuantity > 0) {
            SwitchRow(
                "Proxy the missing copies", row.proxyQuantity > 0,
                hint = if (row.proxyQuantity > 0) "${row.proxyQuantity} proxied, so they aren't on your shopping list" else "Stand-ins for the $short you don't have, kept off your shopping list",
                enabled = !busy,
            ) { on -> onProxies(if (on) short else 0) }
            if (row.proxyQuantity in 1 until short) TextButton(onClick = { onProxies(short) }, enabled = !busy) { Text("Proxy all $short") }
        }
    }
}

private fun copiesText(n: Int) = if (n == 1) "1 copy" else "$n copies"

@Composable
private fun PrintingChoice(p: Printing, on: Boolean, onClick: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().padding(vertical = 2.dp).clip(RoundedCornerShape(8.dp))
            .background(if (on) Lotus.goldSoft else Color.Transparent)
            .let { if (on) it.border(1.dp, Lotus.gold.copy(alpha = 0.5f), RoundedCornerShape(8.dp)) else it }
            .clickable(onClick = onClick).padding(6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        CardImage(p.imageUrl, "", Modifier.width(32.dp).aspectRatio(CARD_ASPECT), corner = 3)
        Column(Modifier.weight(1f).padding(start = 10.dp)) {
            Text(p.setName ?: p.setCode.uppercase(), color = Lotus.text, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(listOfNotNull("${p.setCode.uppercase()} #${p.collectorNumber ?: "?"}", p.releaseDate?.take(4)).joinToString(" · "), color = Lotus.muted, fontSize = 12.sp)
        }
        Text(p.priceNormal?.let(money::format) ?: p.priceFoil?.let { "Foil ${money.format(it)}" } ?: "—", color = Lotus.text2, fontSize = 13.sp)
    }
}
