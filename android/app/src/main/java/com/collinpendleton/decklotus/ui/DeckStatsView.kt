package com.collinpendleton.decklotus.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.collinpendleton.decklotus.data.DeckCard
import com.collinpendleton.decklotus.data.DeckPrice
import com.collinpendleton.decklotus.data.DeckState
import com.collinpendleton.decklotus.data.DeckToken
import com.collinpendleton.decklotus.data.FormatLegality
import com.collinpendleton.decklotus.data.deckStats
import com.collinpendleton.decklotus.data.hasCommander
import java.util.Locale

/** A deck's curve, colours, types, price and where it's legal. */
@Composable
fun DeckStatsView(deck: DeckState, onOpen: (DeckCard) -> Unit) {
    val detail = deck.detail ?: return
    val stats = remember(detail) { deckStats(detail.cards) }
    // Tokens the cards make; left off when the server can't say (offline, or an older server)
    val api = appDeps().api
    val cardIds = remember(detail) { detail.cards.map { it.cardId }.toSet() }
    var tokens by remember(detail.id) { mutableStateOf<List<DeckToken>?>(null) }
    LaunchedEffect(detail.id, cardIds) { runCatching { api.deckTokens(detail.id) }.onSuccess { tokens = it } }

    val table = appDeps().table
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(start = 16.dp, end = 16.dp, bottom = 24.dp)) {
        item(key = "summary") {
            Row(Modifier.fillMaxWidth().padding(top = 6.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Tile("Cards", "${stats.main}", stats.sideboard.takeIf { it > 0 }?.let { "+$it sideboard" }, Modifier.weight(1f))
                Tile("Lands", "${stats.lands}", "${stats.spells} spells", Modifier.weight(1f))
                Tile("Avg. mana value", stats.averageManaValue?.let { String.format(Locale.US, "%.2f", it) } ?: "–", "spells only", Modifier.weight(1f))
            }
        }
        // Below the tiles: it loads after them, and the list keeps the top in place
        item(key = "games") {
            DeckGamesCard(detail.id, onPlay = {
                val art = detail.cards.firstOrNull { it.commander }?.imageUrl
                table.playDeck(detail.id, detail.name, artCrop(art), hasCommander(detail.format))
            })
        }
        if (stats.spells > 0) item(key = "curve") {
            Card("Mana curve", "spells by mana value") { Curve(stats.curve) }
        }
        if (stats.pips.isNotEmpty() || stats.colorSpells.isNotEmpty()) item(key = "colors") {
            Card("Colors", "symbols in spells' mana costs") {
                val max = stats.pips.values.maxOrNull() ?: 1
                MANA.filter { it.code in stats.pips || it.code in stats.colorSpells }.forEach { c ->
                    val pips = stats.pips[c.code] ?: 0
                    val spells = stats.colorSpells[c.code] ?: 0
                    BarRow(
                        label = {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                ManaPip(c.code, 16)
                                Column(Modifier.padding(start = 8.dp)) {
                                    Text(c.label, color = Lotus.text, fontSize = 13.sp)
                                    Text(if (spells == 1) "1 spell" else "$spells spells", color = Lotus.muted, fontSize = 11.sp)
                                }
                            }
                        },
                        fraction = pips.toFloat() / max, color = c.fill,
                        value = if (pips == 1) "1 symbol" else "$pips symbols",
                    )
                }
            }
        }
        if (stats.types.isNotEmpty()) item(key = "types") {
            Card("Card types", "an artifact creature counts for both") {
                val max = stats.types.maxOf { it.second }
                stats.types.forEach { (t, n) ->
                    BarRow(label = { Text(t, color = Lotus.text, fontSize = 13.sp) }, fraction = n.toFloat() / max, color = Lotus.gold, value = "$n")
                }
            }
        }
        deck.price?.let { p -> item(key = "price") { PriceCard(p, detail.cards, onOpen) } }
        deck.legality?.takeIf { it.isNotEmpty() }?.let { l -> item(key = "legal") { LegalityCard(l, detail.format) } }
        tokens?.takeIf { it.isNotEmpty() }?.let { t ->
            item(key = "tokens") {
                Card("Tokens", "made by cards in the deck") {
                    t.forEach { tok ->
                        Column(Modifier.fillMaxWidth().padding(vertical = 4.dp)) {
                            Text(tok.name, color = Lotus.text, fontSize = 14.sp)
                            Text(tok.makers.joinToString(", "), color = Lotus.muted, fontSize = 12.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun Tile(label: String, value: String, hint: String?, modifier: Modifier) {
    Column(modifier.clip(RoundedCornerShape(10.dp)).background(Lotus.surface).padding(12.dp)) {
        Text(label, color = Lotus.muted, fontSize = 11.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
        Text(value, color = Lotus.text, fontSize = 22.sp, fontWeight = FontWeight.SemiBold)
        Text(hint ?: " ", color = Lotus.muted, fontSize = 11.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

@Composable
private fun Card(title: String, hint: String?, content: @Composable ColumnScope.() -> Unit) {
    Column(Modifier.fillMaxWidth().padding(top = 12.dp).clip(RoundedCornerShape(10.dp)).background(Lotus.surface).padding(14.dp)) {
        Row(verticalAlignment = Alignment.Bottom, modifier = Modifier.padding(bottom = 10.dp)) {
            Text(title, color = Lotus.text, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
            hint?.let { Text(it, color = Lotus.muted, fontSize = 11.sp, modifier = Modifier.padding(start = 8.dp), maxLines = 1, overflow = TextOverflow.Ellipsis) }
        }
        content()
    }
}

/** Columns for mana values 0 to 7+, each labelled with its count. */
@Composable
private fun Curve(curve: List<Int>) {
    val max = (curve.maxOrNull() ?: 0).coerceAtLeast(1)
    Row(Modifier.fillMaxWidth().height(130.dp), horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.Bottom) {
        curve.forEachIndexed { mv, n ->
            Column(Modifier.weight(1f).fillMaxHeight(), verticalArrangement = Arrangement.Bottom, horizontalAlignment = Alignment.CenterHorizontally) {
                Text(if (n > 0) "$n" else "", color = Lotus.text2, fontSize = 12.sp)
                Box(
                    Modifier.fillMaxWidth().fillMaxHeight(0.78f * n / max).padding(top = 2.dp)
                        .clip(RoundedCornerShape(topStart = 4.dp, topEnd = 4.dp))
                        .background(if (n > 0) Lotus.gold else Color.Transparent),
                )
            }
        }
    }
    Row(Modifier.fillMaxWidth().padding(top = 4.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        curve.indices.forEach { mv ->
            Text(if (mv == 7) "7+" else "$mv", color = Lotus.muted, fontSize = 12.sp, modifier = Modifier.weight(1f), textAlign = androidx.compose.ui.text.style.TextAlign.Center)
        }
    }
}

@Composable
private fun BarRow(label: @Composable () -> Unit, fraction: Float, color: Color, value: String) {
    Row(Modifier.fillMaxWidth().padding(vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.width(118.dp)) { label() }
        Box(Modifier.weight(1f).height(10.dp).clip(RoundedCornerShape(5.dp)).background(Lotus.surface2)) {
            if (fraction > 0) Box(Modifier.fillMaxWidth(fraction.coerceIn(0.02f, 1f)).fillMaxHeight().clip(RoundedCornerShape(5.dp)).background(color))
        }
        Text(value, color = Lotus.text2, fontSize = 12.sp, modifier = Modifier.width(92.dp).padding(start = 10.dp), maxLines = 1)
    }
}

@Composable
private fun PriceCard(p: DeckPrice, cards: List<DeckCard>, onOpen: (DeckCard) -> Unit) {
    var all by rememberSaveable { mutableStateOf(false) }
    // One line per card, its printings' copies added up
    val priced = remember(p, cards) {
        cards.filter { it.board != "maybeboard" }
            .groupBy { it.cardId }
            .mapNotNull { (_, rows) ->
                val total = rows.sumOf { (p.priceOf(it.deckCardId) ?: 0.0) * it.quantity }
                if (total <= 0) null else Triple(rows.first(), rows.sumOf { it.quantity }, total)
            }
            .sortedByDescending { it.third }
    }
    Card("Price", "at the deck's printings") {
        Text(money.format(p.total), color = Lotus.text, fontSize = 26.sp, fontWeight = FontWeight.SemiBold)
        val boards = listOf("mainboard" to "Main deck", "sideboard" to "Sideboard", "maybeboard" to "Maybeboard")
            .mapNotNull { (k, label) -> p.boardPrices[k]?.takeIf { it > 0 }?.let { "$label ${money.format(it)}" } }
        if (boards.size > 1) Text(boards.joinToString(" · "), color = Lotus.text2, fontSize = 13.sp)
        val notes = buildList {
            if (p.estimatedCount > 0) add("${p.estimatedCount} priced at another printing")
            if (p.unpricedCount > 0) add("${p.unpricedCount} with no price")
        }
        if (notes.isNotEmpty()) Text(notes.joinToString(" · "), color = Lotus.muted, fontSize = 12.sp)

        if (priced.isNotEmpty()) {
            Text("Most expensive", color = Lotus.text2, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(top = 14.dp, bottom = 4.dp))
            (if (all) priced else priced.take(5)).forEach { (card, qty, total) ->
                Row(Modifier.fillMaxWidth().clickable { onOpen(card) }.padding(vertical = 5.dp), verticalAlignment = Alignment.CenterVertically) {
                    CardImage(card.imageUrl, "", Modifier.width(28.dp).aspectRatio(CARD_ASPECT), corner = 4, small = true)
                    Text(
                        if (qty > 1) "$qty × ${card.name}" else card.name, color = Lotus.text, fontSize = 14.sp,
                        maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f).padding(start = 10.dp),
                    )
                    Text(money.format(total), color = Lotus.text2, fontSize = 13.sp, modifier = Modifier.padding(start = 8.dp))
                }
            }
            if (priced.size > 5) TextButton(onClick = { all = !all }) { Text(if (all) "Show fewer" else "All ${priced.size} cards") }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun LegalityCard(formats: List<FormatLegality>, deckFormat: String?) {
    var why by rememberSaveable { mutableStateOf(false) }
    val own = formats.firstOrNull { it.format.equals(deckFormat, ignoreCase = true) }
    val legal = formats.filter { it.isLegal && it != own }
    val not = formats.filter { !it.isLegal && it != own }
    Card("Legality", null) {
        own?.let { f ->
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(if (f.isLegal) "✓" else "✕", color = if (f.isLegal) Lotus.success else Lotus.danger, fontSize = 18.sp, fontWeight = FontWeight.Bold)
                Text(
                    if (f.isLegal) "Legal in ${f.label}" else "Not legal in ${f.label} yet", color = Lotus.text,
                    fontSize = 15.sp, fontWeight = FontWeight.Medium, modifier = Modifier.padding(start = 8.dp),
                )
            }
            f.errors.forEach { Text("• $it", color = Lotus.text2, fontSize = 13.sp, modifier = Modifier.padding(start = 4.dp, top = 3.dp)) }
        }
        if (legal.isNotEmpty()) {
            Text(
                if (own?.isLegal == true) "Also legal in" else "Legal in", color = Lotus.text2, fontSize = 13.sp, fontWeight = FontWeight.SemiBold,
                modifier = Modifier.padding(top = if (own == null) 0.dp else 14.dp, bottom = 6.dp),
            )
            FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                legal.forEach { f ->
                    Text(
                        f.label, color = Lotus.success, fontSize = 12.sp,
                        modifier = Modifier.clip(RoundedCornerShape(6.dp)).background(Color(0x2234B27B)).padding(horizontal = 8.dp, vertical = 4.dp),
                    )
                }
            }
        }
        if (not.isNotEmpty()) {
            TextButton(onClick = { why = !why }, contentPadding = PaddingValues(0.dp), modifier = Modifier.padding(top = 6.dp)) {
                Text(if (why) "Hide the other formats" else "Why it isn't legal in ${not.size} ${if (own == null) "" else "other "}formats")
            }
            if (why) not.forEach { f ->
                Column(Modifier.padding(vertical = 4.dp)) {
                    Text(f.label, color = Lotus.text, fontSize = 13.sp, fontWeight = FontWeight.Medium)
                    f.errors.forEach { Text("• $it", color = Lotus.muted, fontSize = 12.sp, modifier = Modifier.padding(start = 4.dp)) }
                }
            }
        }
    }
}
