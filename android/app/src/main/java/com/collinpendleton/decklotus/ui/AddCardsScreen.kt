package com.collinpendleton.decklotus.ui

import androidx.compose.foundation.layout.height

import androidx.compose.material3.Icon

import androidx.compose.material3.IconButton

import com.collinpendleton.decklotus.data.userMessage
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.collinpendleton.decklotus.data.CardSearchHit
import com.collinpendleton.decklotus.data.DeckDetail
import com.collinpendleton.decklotus.data.boardLabel
import com.collinpendleton.decklotus.data.hasCommander
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

/** Search for cards and add them to a deck, one after another. */
@Composable
fun AddCardsScreen(route: Route.AddCards) {
    val store = appDeps().decks
    val nav = nav
    val deck by remember(route.deckId) { store.observe(route.deckId) }.collectAsStateWithLifecycle()
    val detail = deck.detail
    var picked by remember { mutableStateOf<CardSearchHit?>(null) }
    // The board you last added to, for the next card
    var board by rememberSaveable { mutableStateOf("mainboard") }
    val inDeck = remember(detail) { detail?.cards.orEmpty().groupBy { it.cardId }.mapValues { (_, rows) -> rows.sumOf { it.quantity } } }

    val scanner = LocalScanner.current
    LotusScaffold(
        "Add cards", subtitle = detail?.name ?: route.deckName, onBack = nav::back,
        actions = { IconButton(onClick = { scanner.open() }) { Icon(LotusIcons.Camera, "Scan cards", tint = Lotus.text) } },
    ) {
        CardSearch(
            onPick = { picked = it },
            placeholder = "Card to add",
            note = { hit -> inDeck[hit.id]?.let { "$it in deck" } },
        )
    }
    picked?.let { hit ->
        AddCardSheet(hit, route.deckId, detail, board, onBoard = { board = it }, onDismiss = { picked = null })
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun AddCardSheet(hit: CardSearchHit, deckId: Int, detail: DeckDetail?, board: String, onBoard: (String) -> Unit, onDismiss: () -> Unit) {
    val store = appDeps().decks
    val snacks = LocalSnacks.current
    var quantity by remember { mutableIntStateOf(1) }
    var commander by remember { mutableStateOf(false) }
    var saving by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    val canLead = hasCommander(detail?.format) && board == "mainboard"
    val already = detail?.cards.orEmpty().filter { it.cardId == hit.id }

    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true), containerColor = Lotus.surface) {
        Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                CardImage(hit.imageUrl, hit.name, Modifier.width(64.dp).aspectRatio(CARD_ASPECT), corner = 5, small = true)
                Column(Modifier.weight(1f).padding(start = 12.dp)) {
                    Text(hit.name, color = Lotus.text, fontSize = 18.sp, fontWeight = FontWeight.SemiBold, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    hit.typeLine?.let { Text(it, color = Lotus.muted, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis) }
                    hit.setName?.let { Text(it, color = Lotus.muted, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis) }
                    if (already.isNotEmpty()) Text(
                        "Already in: " + already.groupBy { it.board }.map { (b, rows) -> "${rows.sumOf { it.quantity }} ${boardLabel(b).lowercase()}" }.joinToString(),
                        color = Lotus.gold, fontSize = 12.sp, modifier = Modifier.padding(top = 2.dp),
                    )
                }
            }
            Segmented(BOARD_CHOICES, board, onBoard, Modifier.padding(top = 16.dp))
            Row(Modifier.fillMaxWidth().padding(top = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                Text("Copies", color = Lotus.text, fontSize = 15.sp, modifier = Modifier.weight(1f))
                Stepper(quantity, onChange = { quantity = it.coerceAtLeast(1) }, removable = false)
            }
            if (canLead) SwitchRow("Commander", commander) { commander = it }
            error?.let { Text(it, color = Lotus.danger, fontSize = 13.sp, modifier = Modifier.padding(top = 8.dp)) }
            Button(
                onClick = {
                    val printingId = hit.printingId ?: return@Button
                    saving = true
                    error = null
                    scope.launch {
                        try {
                            store.addCard(deckId, hit.id, hit.name, printingId, quantity, board, canLead && commander)
                            onDismiss()
                            snacks.show(if (board == "mainboard") "Added $quantity ${hit.name}" else "Added $quantity ${hit.name} to the ${boardLabel(board).lowercase()}")
                        } catch (e: CancellationException) {
                            throw e
                        } catch (e: Exception) {
                            error = e.userMessage("Couldn't add it")
                            saving = false
                        }
                    }
                },
                enabled = !saving && hit.printingId != null,
                modifier = Modifier.fillMaxWidth().padding(vertical = 16.dp).height(52.dp),
            ) {
                Text(if (board == "mainboard") "Add $quantity" else "Add $quantity to ${boardLabel(board).lowercase()}")
            }
        }
    }
}
