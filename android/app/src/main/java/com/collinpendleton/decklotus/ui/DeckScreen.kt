package com.collinpendleton.decklotus.ui

import android.content.Intent
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Share
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.collinpendleton.decklotus.data.DeckCard
import com.collinpendleton.decklotus.data.DeckLine
import com.collinpendleton.decklotus.data.DeckOwnership
import com.collinpendleton.decklotus.data.DeckState
import com.collinpendleton.decklotus.data.OwnershipCard
import com.collinpendleton.decklotus.data.deckSections

private enum class DeckView(val label: String) {
    LIST("List"),
    PICTURES("Pictures"),
    STATS("Stats"),
    /** Not in the deck yet: to buy, or to pull from the collection. */
    MISSING("Missing"),
    SHARED("Shared"),
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun DeckScreen(route: Route.Deck) {
    val store = appDeps().decks
    val nav = nav
    val deck by remember(route.id) { store.observe(route.id) }.collectAsStateWithLifecycle()
    var view by rememberSaveable(route.id) { mutableStateOf(DeckView.LIST) }
    val detail = deck.detail

    Column(Modifier.fillMaxSize().background(Lotus.bg)) {
        TopBar(
            detail?.name ?: route.name,
            subtitle = detail?.let { d ->
                val main = d.cards.filter { it.board != "sideboard" && it.board != "maybeboard" }.sumOf { it.quantity }
                listOfNotNull(
                    formatLabel(d.format),
                    "$main cards",
                    deck.price?.total?.takeIf { it > 0 }?.let(money::format),
                ).joinToString(" · ")
            },
            onBack = nav::back,
        )
        when {
            detail == null && deck.loading -> Loading()
            detail == null -> ErrorRetry(deck.error ?: "Couldn't load that deck", onRetry = { store.load(route.id) })
            else -> PullToRefreshBox(isRefreshing = deck.refreshing, onRefresh = { store.load(route.id, pullToRefresh = true) }, modifier = Modifier.fillMaxSize()) {
                DeckBody(deck, view, onView = { view = it })
            }
        }
    }
}

@Composable
private fun DeckBody(deck: DeckState, view: DeckView, onView: (DeckView) -> Unit) {
    val nav = nav
    val detail = deck.detail ?: return
    val report = deck.report
    val byCard = remember(report) { report?.cards.orEmpty().associateBy { it.cardId } }
    val notIn = remember(report) { report?.cards.orEmpty().filter { it.missing > 0 || it.spare > 0 } }
    val shared = remember(report) { report?.cards.orEmpty().filter { it.status == "shared" } }
    val sections = remember(detail) { deckSections(detail.cards) }
    // The report only knows cards, so a printing comes from the deck's own rows
    val printingOf = remember(detail) { detail.cards.associate { it.cardId to it.printingId } }
    val open = { cardId: Int -> nav.openCard(cardId, printingOf[cardId] ?: 0) }

    Column(Modifier.fillMaxSize()) {
        val views = DeckView.entries.filter {
            when (it) {
                DeckView.MISSING -> report != null
                DeckView.SHARED -> shared.isNotEmpty() || view == it
                else -> true
            }
        }
        LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp), contentPadding = PaddingValues(horizontal = 16.dp), modifier = Modifier.padding(bottom = 4.dp)) {
            items(views) { v ->
                val n = when (v) { DeckView.MISSING -> notIn.size; DeckView.SHARED -> shared.size; else -> null }
                FilterChip(selected = view == v, onClick = { onView(v) }, label = { Text(if (n == null) v.label else "${v.label} $n") })
            }
        }
        if (detail.cards.isEmpty() && view != DeckView.STATS) {
            // Scrollable, so pull-to-refresh still works
            LazyColumn(Modifier.fillMaxSize()) {
                item {
                    Box(Modifier.fillParentMaxSize().padding(32.dp), Alignment.Center) {
                        Text("This deck has no cards yet.", color = Lotus.muted, fontSize = 15.sp)
                    }
                }
            }
            return
        }
        when (view) {
            DeckView.LIST -> LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 16.dp)) {
                report?.let { item(key = "own") { OwnershipHeader(it.summary) } }
                listSections(sections, byCard) { nav.openCard(it.cardId, it.printingId) }
            }
            DeckView.PICTURES -> Pictures(sections, byCard) { nav.openCard(it.cardId, it.printingId) }
            DeckView.STATS -> DeckStatsView(deck, onOpen = { nav.openCard(it.cardId, it.printingId) })
            DeckView.MISSING -> MissingView(detail.name, notIn, report?.summary, open)
            DeckView.SHARED -> SharedView(shared, open)
        }
    }
}

@Composable
private fun OwnershipHeader(s: DeckOwnership) {
    if (s.cards == 0) return
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp).clip(RoundedCornerShape(10.dp)).background(Lotus.surface).padding(14.dp)) {
        val done = s.missingCards == 0
        Text(
            if (done) "Every card is in the deck" else "${s.ownedCards} of ${s.cards} cards are in the deck",
            color = Lotus.text, fontSize = 15.sp, fontWeight = FontWeight.Medium,
        )
        val progress = if (s.copies > 0) s.ownedCopies.toFloat() / s.copies else s.ownedCards.toFloat() / s.cards
        LinearProgressIndicator(
            progress = { progress },
            color = if (done) Lotus.success else Lotus.gold, trackColor = Lotus.surface2, drawStopIndicator = {},
            modifier = Modifier.fillMaxWidth().padding(vertical = 8.dp).height(6.dp).clip(RoundedCornerShape(3.dp)),
        )
        val parts = buildList {
            if (s.missingCopies > 0) add(
                "${copies(s.missingCopies)} to buy" +
                    (if (s.cost > 0) ", about ${money.format(s.cost)}" else "") +
                    (if (s.unpriced > 0) " (${s.unpriced} unpriced)" else ""),
            )
            if (s.spareCopies > 0) add("${copies(s.spareCopies)} to pull from your collection")
            if (s.sharedCards > 0) add("${s.sharedCards} shared with other decks")
            if (s.proxiedCards > 0) add("${s.proxiedCards} proxied")
        }
        if (parts.isNotEmpty()) Text(parts.joinToString(" · "), color = Lotus.text2, fontSize = 13.sp)
        Text("Basic lands aren't counted.", color = Lotus.muted, fontSize = 11.sp, modifier = Modifier.padding(top = 2.dp))
    }
}

private fun copies(n: Int) = if (n == 1) "1 copy" else "$n copies"

private fun LazyListScope.listSections(sections: List<Pair<String, List<DeckLine>>>, byCard: Map<Int, OwnershipCard>, onOpen: (DeckCard) -> Unit) {
    sections.forEach { (name, lines) ->
        item(key = "h-$name") { SectionTitle(name, lines.sumOf { it.quantity }) }
        items(lines, key = { "$name-${it.card.cardId}" }) { line ->
            // Maybeboards don't claim copies, so they get no ownership mark
            CardLine(line, if (line.card.board == "maybeboard") null else byCard[line.card.cardId]) { onOpen(line.card) }
        }
    }
}

@Composable
private fun SectionTitle(name: String, count: Int) {
    Text(
        "$name  $count", color = Lotus.text2, fontSize = 13.sp, fontWeight = FontWeight.SemiBold,
        modifier = Modifier.padding(start = 16.dp, top = 14.dp, bottom = 4.dp),
    )
}

@Composable
private fun CardLine(line: DeckLine, own: OwnershipCard?, onClick: () -> Unit) {
    Row(Modifier.fillMaxWidth().clickable(onClick = onClick).padding(horizontal = 16.dp, vertical = 5.dp), verticalAlignment = Alignment.CenterVertically) {
        Text("${line.quantity}", color = Lotus.text2, fontSize = 14.sp, modifier = Modifier.width(24.dp))
        CardImage(line.card.imageUrl, "", Modifier.width(30.dp).aspectRatio(CARD_ASPECT), corner = 3)
        Column(Modifier.weight(1f).padding(start = 10.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(line.card.name, color = Lotus.text, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                ManaCost(line.card.manaCost, Modifier.padding(start = 6.dp), pip = 14)
            }
            if (own?.status == "shared") {
                Text("Also in " + own.otherDecks.joinToString { it.name }, color = Lotus.muted, fontSize = 11.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
        own?.let { status(it) }?.let { (text, color) ->
            Text(text, color = color, fontSize = 12.sp, fontWeight = FontWeight.Medium, modifier = Modifier.padding(start = 8.dp))
        }
    }
}

/** ✓ in the deck, "in collection", "proxy", "shared", "1 of 2", or "missing". */
private fun status(c: OwnershipCard): Pair<String, Color> = when (c.status) {
    "owned" -> "✓" to Lotus.success
    // Yours, just not in this deck yet
    "spare" -> "in collection" to Lotus.text2
    "proxied" -> "proxy" to Lotus.text2
    "shared" -> "shared" to Lotus.gold
    "partial" -> "${c.owned} of ${c.need}" to Lotus.gold
    else -> "missing" to Lotus.danger
}

/** The deck as card images, section by section; cards to buy are dimmed. */
@Composable
private fun Pictures(sections: List<Pair<String, List<DeckLine>>>, byCard: Map<Int, OwnershipCard>, onOpen: (DeckCard) -> Unit) {
    LazyVerticalGrid(
        columns = GridCells.Adaptive(minSize = 104.dp),
        contentPadding = PaddingValues(start = 12.dp, end = 12.dp, bottom = 16.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
        modifier = Modifier.fillMaxSize(),
    ) {
        sections.forEach { (name, lines) ->
            item(key = "h-$name", span = { GridItemSpan(maxLineSpan) }) { SectionTitle(name, lines.sumOf { it.quantity }) }
            items(lines, key = { "$name-${it.card.cardId}" }) { line ->
                val own = if (line.card.board == "maybeboard") null else byCard[line.card.cardId]
                CardTile(line, own) { onOpen(line.card) }
            }
        }
    }
}

@Composable
private fun CardTile(line: DeckLine, own: OwnershipCard?, onClick: () -> Unit) {
    val toBuy = own != null && own.missing > 0
    Box(Modifier.fillMaxWidth().aspectRatio(CARD_ASPECT).clickable(onClick = onClick)) {
        CardImage(line.card.imageUrl, line.card.name, Modifier.fillMaxSize().alpha(if (toBuy) 0.45f else 1f))
        if (line.quantity > 1) {
            Text(
                "×${line.quantity}", color = Lotus.text, fontSize = 13.sp, fontWeight = FontWeight.Bold,
                modifier = Modifier.align(Alignment.TopStart).padding(5.dp).clip(RoundedCornerShape(6.dp))
                    .background(Color(0xCC0C0D11)).padding(horizontal = 6.dp, vertical = 1.dp),
            )
        }
        own?.takeIf { it.status != "owned" }?.let { status(it) }?.let { (text, color) ->
            Text(
                text, color = color, fontSize = 11.sp, fontWeight = FontWeight.SemiBold, textAlign = TextAlign.Center, maxLines = 1,
                modifier = Modifier.align(Alignment.BottomCenter).fillMaxWidth().background(Color(0xD90C0D11)).padding(vertical = 3.dp),
            )
        }
    }
}

/** What isn't in the deck yet: copies to buy, then copies of yours to pull from the collection. */
@Composable
private fun MissingView(deckName: String, cards: List<OwnershipCard>, summary: DeckOwnership?, onOpen: (Int) -> Unit) {
    val context = LocalContext.current
    if (cards.isEmpty()) {
        LazyColumn(Modifier.fillMaxSize()) {
            item {
                Box(Modifier.fillParentMaxSize().padding(32.dp), Alignment.Center) {
                    Text("Every card is in the deck.", color = Lotus.muted, fontSize = 15.sp, textAlign = TextAlign.Center)
                }
            }
        }
        return
    }
    val buy = cards.filter { it.missing > 0 }
    val pull = cards.filter { it.spare > 0 }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 16.dp)) {
        if (buy.isNotEmpty()) {
            item(key = "buy") {
                Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 4.dp, top = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text("To buy", color = Lotus.text, fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
                        Text(
                            buildString {
                                append(copies(buy.sumOf { it.missing }))
                                summary?.cost?.takeIf { it > 0 }?.let { append(" · about ${money.format(it)}") }
                            },
                            color = Lotus.text2, fontSize = 13.sp,
                        )
                    }
                    TextButton(onClick = {
                        val text = buy.joinToString("\n") { "${it.missing} ${it.name}" }
                        val send = Intent(Intent.ACTION_SEND).setType("text/plain")
                            .putExtra(Intent.EXTRA_SUBJECT, "Cards for $deckName")
                            .putExtra(Intent.EXTRA_TEXT, text)
                        context.startActivity(Intent.createChooser(send, "Share the cards to buy"))
                    }) {
                        Icon(Icons.Default.Share, null, Modifier.padding(end = 6.dp).width(18.dp))
                        Text("Share list")
                    }
                }
            }
            items(buy, key = { "b-${it.cardId}" }) { c ->
                MissingRow(
                    c,
                    detail = when {
                        c.owned > 0 && c.status == "partial" -> "Need ${c.need}, you have ${c.owned}"
                        c.proxied > 0 -> "Need ${c.need}, ${c.proxied} proxied"
                        else -> "Need ${c.need}"
                    },
                    count = c.missing, price = c.priceEach?.let { it * c.missing }, onOpen = onOpen,
                )
            }
            item(key = "buy-note") {
                Text(
                    "Prices are for the deck's printing, or the cheapest one when it has none.",
                    color = Lotus.muted, fontSize = 11.sp, modifier = Modifier.padding(horizontal = 16.dp, vertical = 6.dp),
                )
            }
        }
        if (pull.isNotEmpty()) {
            item(key = "pull") {
                Column(Modifier.padding(start = 16.dp, end = 16.dp, top = 18.dp, bottom = 2.dp)) {
                    Text("In your collection", color = Lotus.text, fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
                    Text("Copies no deck is using. Pull them for this one.", color = Lotus.text2, fontSize = 13.sp)
                }
            }
            items(pull, key = { "p-${it.cardId}" }) { c ->
                MissingRow(c, detail = "Need ${c.need}, ${c.inDeck} in the deck", count = c.spare, price = null, onOpen = onOpen)
            }
        }
    }
}

@Composable
private fun MissingRow(c: OwnershipCard, detail: String, count: Int, price: Double?, onOpen: (Int) -> Unit) {
    Row(Modifier.fillMaxWidth().clickable { onOpen(c.cardId) }.padding(horizontal = 16.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        CardImage(c.imageUrl, "", Modifier.width(30.dp).aspectRatio(CARD_ASPECT), corner = 3)
        Column(Modifier.weight(1f).padding(start = 10.dp)) {
            Text(c.name, color = Lotus.text, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(detail, color = Lotus.muted, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        Column(horizontalAlignment = Alignment.End, modifier = Modifier.padding(start = 10.dp)) {
            Text("×$count", color = Lotus.text, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
            price?.let { Text(money.format(it), color = Lotus.muted, fontSize = 12.sp) }
        }
    }
    HorizontalDivider(color = Lotus.border, modifier = Modifier.padding(horizontal = 16.dp))
}

/** Cards you own enough of, but whose copies other decks hold too. */
@Composable
private fun SharedView(cards: List<OwnershipCard>, onOpen: (Int) -> Unit) {
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 16.dp)) {
        item {
            Text(
                "You own enough copies, but other decks hold some of them. Play both and you'll need more.",
                color = Lotus.text2, fontSize = 13.sp, modifier = Modifier.padding(horizontal = 16.dp, vertical = 6.dp),
            )
        }
        if (cards.isEmpty()) item {
            Text("No card here is shared with another deck.", color = Lotus.muted, fontSize = 15.sp, modifier = Modifier.padding(32.dp))
        }
        items(cards, key = { it.cardId }) { c ->
            Row(Modifier.fillMaxWidth().clickable { onOpen(c.cardId) }.padding(horizontal = 16.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                CardImage(c.imageUrl, "", Modifier.width(30.dp).aspectRatio(CARD_ASPECT), corner = 3)
                Column(Modifier.weight(1f).padding(start = 10.dp)) {
                    Text(c.name, color = Lotus.text, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text("You have ${c.owned}, this deck holds ${c.inDeck} of ${c.need}", color = Lotus.muted, fontSize = 12.sp)
                    Text(
                        "Also in " + c.otherDecks.joinToString { "${it.name} (${it.quantity})" },
                        color = Lotus.muted, fontSize = 12.sp, maxLines = 2, overflow = TextOverflow.Ellipsis,
                    )
                }
            }
            HorizontalDivider(color = Lotus.border, modifier = Modifier.padding(horizontal = 16.dp))
        }
    }
}
