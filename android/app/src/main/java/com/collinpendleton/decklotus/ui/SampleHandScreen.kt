package com.collinpendleton.decklotus.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.collinpendleton.decklotus.data.SampleGame

/** Draw opening hands from a deck: mulligan, put cards on the bottom, draw on. */
@Composable
fun SampleHandScreen(route: Route.SampleHand) {
    val store = appDeps().decks
    val nav = nav
    val deck by remember(route.deckId) { store.observe(route.deckId) }.collectAsStateWithLifecycle()
    val detail = deck.detail

    Column(Modifier.fillMaxSize().background(Lotus.bg)) {
        TopBar("Sample hand", subtitle = detail?.name ?: route.deckName, onBack = nav::back)
        when {
            detail == null && deck.loading -> Loading()
            detail == null -> ErrorRetry(deck.error ?: "Couldn't load that deck", onRetry = { store.load(route.deckId) })
            SampleGame.library(detail.cards).isEmpty() -> Text(
                "Add cards to the main deck to draw a hand.", color = Lotus.text2, fontSize = 14.sp, modifier = Modifier.padding(24.dp),
            )
            else -> {
                // A new game whenever the deck's cards change
                var game by remember(detail.cards) { mutableStateOf(SampleGame.deal(detail.cards)) }
                val g = game
                val status = when {
                    g.toBottom > 0 -> "Mulligan to ${SampleGame.HAND - g.mulligans}: tap ${if (g.toBottom == 1) "a card" else "${g.toBottom} cards"} to put on the bottom"
                    g.drawn > 0 -> "Drew ${if (g.drawn == 1) "1 card" else "${g.drawn} cards"} · ${g.hand.size} in hand"
                    g.mulligans > 0 -> "Kept ${g.hand.size} after ${if (g.mulligans == 1) "a mulligan" else "${g.mulligans} mulligans"}"
                    else -> "Opening hand"
                }
                Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp)) {
                    Text(status, color = if (g.toBottom > 0) Lotus.gold else Lotus.text, fontSize = 14.sp, fontWeight = FontWeight.Medium, modifier = Modifier.weight(1f))
                    Text("${g.library.size} in library", color = Lotus.muted, fontSize = 13.sp)
                }
                LazyVerticalGrid(
                    columns = GridCells.Adaptive(minSize = 104.dp),
                    contentPadding = PaddingValues(start = 12.dp, end = 12.dp, top = 4.dp, bottom = 16.dp),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                    modifier = Modifier.weight(1f).fillMaxWidth(),
                ) {
                    items(g.hand, key = { it.key }) { c ->
                        Box(
                            Modifier.fillMaxWidth().aspectRatio(CARD_ASPECT)
                                .let { if (g.toBottom > 0) it.border(2.dp, Lotus.gold, RoundedCornerShape(6.dp)) else it }
                                .clickable {
                                    if (g.toBottom > 0) game = g.bottom(c.key)
                                    else nav.openCard(c.card.cardId, c.card.printingId, c.card.name)
                                },
                        ) { CardImage(c.card.imageUrl, c.card.name, Modifier.fillMaxSize()) }
                    }
                }
                Row(
                    Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    OutlinedButton(onClick = { game = SampleGame.deal(detail.cards) }, modifier = Modifier.weight(1f)) { Text("New hand", maxLines = 1) }
                    OutlinedButton(onClick = { game = g.mulligan() }, enabled = g.drawn == 0 && g.mulligans < SampleGame.HAND, modifier = Modifier.weight(1f)) { Text("Mulligan", maxLines = 1) }
                    Button(onClick = { game = g.draw() }, enabled = g.canDraw, modifier = Modifier.weight(1f)) { Text("Draw", maxLines = 1) }
                }
            }
        }
    }
}
