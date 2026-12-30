package com.collinpendleton.decklotus.ui

import com.collinpendleton.decklotus.data.deckRefOf
import androidx.compose.foundation.layout.size

import androidx.compose.material.icons.filled.Edit

import androidx.compose.material.icons.filled.Delete

import androidx.compose.material.icons.filled.Check

import androidx.compose.material3.FilledTonalButton

import com.collinpendleton.decklotus.data.userMessage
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
import androidx.compose.foundation.lazy.grid.LazyGridState
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.Share
import androidx.compose.material3.Button
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.IconButton
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.rememberCoroutineScope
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
import com.collinpendleton.decklotus.data.deckListText
import com.collinpendleton.decklotus.data.boardLabel
import com.collinpendleton.decklotus.data.boardOf
import com.collinpendleton.decklotus.data.boardSections
import com.collinpendleton.decklotus.data.hasCommander
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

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
    val shopping = appDeps().shopping
    val table = appDeps().table
    val myName = appDeps().auth.account?.username
    val api = appDeps().api
    val tabs = LocalTabs.current
    val nav = nav
    val snacks = LocalSnacks.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val deck by remember(route.id) { store.observe(route.id) }.collectAsStateWithLifecycle()
    var view by rememberSaveable(route.id) { mutableStateOf(DeckView.LIST) }
    var board by rememberSaveable(route.id) { mutableStateOf("mainboard") }
    val detail = deck.detail
    // The card being edited, and the row of it that was tapped; 0 for none
    var editCard by rememberSaveable { mutableIntStateOf(0) }
    var editRow by rememberSaveable { mutableIntStateOf(0) }
    var menu by remember { mutableStateOf(false) }

    // With a card's sheet open, the sheet shows it (a snackbar would be behind the sheet)
    deck.saveError?.takeIf { editCard == 0 }?.let { err ->
        LaunchedEffect(err) {
            snacks.show(err)
            store.clearSaveError(route.id)
        }
    }
    val name = detail?.name ?: route.name
    val noun = if (detail?.format == "cube") "cube" else "deck"
    /** Runs a deck-wide action and says how it went. */
    fun action(block: suspend () -> String) {
        scope.launch {
            val text = try {
                block()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                e.userMessage("That didn't work")
            }
            snacks.show(text)
        }
    }

    val previewArt = remember(detail, route.id) {
        detail?.cards?.firstOrNull { it.isCommander != 0 }?.imageUrl
            ?: store.list.value.decks.firstOrNull { it.id == route.id }?.previewImage
            ?: detail?.cards?.maxByOrNull { it.quantity }?.imageUrl
    }
    LotusScaffold(
        title = detail?.name ?: route.name,
        subtitle = detail?.let { d ->
            val main = d.cards.filter { it.board != "sideboard" && it.board != "maybeboard" }.sumOf { it.quantity }
            listOfNotNull(
                formatLabel(d.format),
                "$main cards",
                deck.price?.total?.takeIf { it > 0 }?.let(money::format),
            ).joinToString(" · ")
        },
        onBack = nav::back,
        large = true,
        backdrop = artCrop(previewArt),
        actions = {
                if (detail != null) {
                    // Play: the life counter with this deck at your seat; the game logs to it
                    if (noun == "deck") {
                        Row(
                            Modifier.padding(end = 4.dp).height(36.dp).clip(RoundedCornerShape(18.dp)).background(Lotus.gold)
                                .clickable { table.playDeck(deckRefOf(detail), myName) }.padding(horizontal = 12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            TableIcon(TI.Play, null, Lotus.onGold, Modifier.size(16.dp))
                            Text("Play", color = Lotus.onGold, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(start = 5.dp))
                        }
                    }
                    IconButton(onClick = { nav.push(Route.AddCards(route.id, name, board)) }) { Icon(Icons.Default.Add, "Add cards", tint = Lotus.text) }
                    Box {
                        IconButton(onClick = { menu = true }) { Icon(Icons.Default.MoreVert, "More", tint = Lotus.text) }
                        DropdownMenu(expanded = menu, onDismissRequest = { menu = false }, containerColor = Lotus.surface2, shape = RoundedCornerShape(14.dp)) {
                            DropdownMenuItem(text = { Text("Add a list") }, leadingIcon = { Icon(Icons.Default.Add, null) }, onClick = { menu = false; nav.push(Route.AddList(route.id, name)) })
                            DropdownMenuItem(text = { Text("Pull list") }, leadingIcon = { Icon(LotusIcons.Pull, null) }, enabled = detail.cards.isNotEmpty(), onClick = { menu = false; nav.push(Route.PullList(route.id, name)) })
                            if (noun == "deck") DropdownMenuItem(text = { Text("Sample hand") }, leadingIcon = { Icon(LotusIcons.Hand, null) }, enabled = detail.cards.any { it.board == "mainboard" }, onClick = {
                                menu = false
                                nav.push(Route.SampleHand(route.id, name))
                            })
                            DropdownMenuItem(text = { Text("Edit name and format") }, leadingIcon = { Icon(Icons.Default.Edit, null) }, onClick = { menu = false; nav.push(Route.DeckForm(route.id)) })
                            DropdownMenuItem(text = { Text("Share as text") }, leadingIcon = { Icon(Icons.Default.Share, null) }, enabled = detail.cards.isNotEmpty(), onClick = {
                                menu = false
                                val send = Intent(Intent.ACTION_SEND).setType("text/plain")
                                    .putExtra(Intent.EXTRA_SUBJECT, detail.name)
                                    .putExtra(Intent.EXTRA_TEXT, deckListText(detail))
                                context.startActivity(Intent.createChooser(send, "Share ${detail.name}"))
                            })
                            // A link anyone can open in a browser, without an account
                            DropdownMenuItem(text = { Text("Share link") }, leadingIcon = { Icon(LotusIcons.Link, null) }, onClick = {
                                menu = false
                                scope.launch {
                                    try {
                                        val url = api.shareDeck(route.id)
                                        val send = Intent(Intent.ACTION_SEND).setType("text/plain")
                                            .putExtra(Intent.EXTRA_SUBJECT, detail.name)
                                            .putExtra(Intent.EXTRA_TEXT, url)
                                        context.startActivity(Intent.createChooser(send, "Share a link to ${detail.name}"))
                                    } catch (e: CancellationException) {
                                        throw e
                                    } catch (e: Exception) {
                                        snacks.show(e.userMessage("Couldn't make a link"))
                                    }
                                }
                            })
                            // Offered while something is left to buy (or before the numbers arrive)
                            if ((deck.report?.summary?.missingCopies ?: 1) > 0) DropdownMenuItem(text = { Text("Proxy every missing card") }, onClick = {
                                menu = false
                                action {
                                    val r = store.proxies(route.id, missing = true)
                                    buildString {
                                        append(if (r.proxied > 0) "Proxied ${copies(r.proxied)}" else "Nothing to proxy")
                                        if (r.skippedFree > 0) append(". ${copies(r.skippedFree)} you own free were left for you to put in")
                                    }
                                }
                            })
                            if ((deck.report?.summary?.proxiedCards ?: 0) > 0 || detail.cards.any { it.proxyQuantity > 0 }) {
                                DropdownMenuItem(text = { Text("Remove every proxy") }, onClick = {
                                    menu = false
                                    action {
                                        val r = store.proxies(route.id, missing = false)
                                        if (r.changed > 0) "Proxies removed" else "No proxies to remove"
                                    }
                                })
                            }
                            HorizontalDivider(color = Lotus.border)
                            DropdownMenuItem(text = { Text("Delete $noun", color = Lotus.danger) }, leadingIcon = { Icon(Icons.Default.Delete, null, tint = Lotus.danger) }, onClick = {
                                menu = false
                                nav.back()
                                store.deleteLater(route.id)
                                snacks.show("Deleted $name", "Undo") {
                                    if (!store.undoDelete(route.id)) snacks.show("Too late, it's already deleted")
                                }
                            })
                        }
                    }
                }
        },
    ) {
        deck.savedAt?.let { OfflineNote(it, onRetry = { store.load(route.id) }) }
        when {
            detail == null && deck.loading -> SkeletonList()
            detail == null -> ErrorRetry(deck.error ?: "Couldn't load that deck", onRetry = { store.load(route.id) })
            else -> PullToRefreshBox(isRefreshing = deck.refreshing, onRefresh = { store.load(route.id, pullToRefresh = true) }, modifier = Modifier.fillMaxSize()) {
                DeckBody(
                    deck, view, onView = { view = it }, board, onBoard = { board = it },
                    onEdit = { editCard = it.cardId; editRow = it.deckCardId },
                    onAdd = { nav.push(Route.AddCards(route.id, name, board)) },
                    onClaim = {
                        action {
                            val n = store.claimFree(route.id)
                            if (n > 0) "Put ${copies(n)} in the $noun" else "No free copies to put in"
                        }
                    },
                    // The Shop tab, with only this deck picked
                    onShop = {
                        shopping.only(route.id)
                        tabs.show(Route.Shop)
                    },
                )
            }
        }
    }
    if (editCard != 0) {
        DeckCardSheet(route.id, editCard, editRow, onDismiss = { editCard = 0; editRow = 0 })
    }
}

@Composable
private fun DeckBody(
    deck: DeckState, view: DeckView, onView: (DeckView) -> Unit, board: String, onBoard: (String) -> Unit, onEdit: (DeckCard) -> Unit, onAdd: () -> Unit, onClaim: () -> Unit, onShop: () -> Unit,
) {
    val nav = nav
    val detail = deck.detail ?: return
    val report = deck.report
    val byCard = remember(report) { report?.cards.orEmpty().associateBy { it.cardId } }
    val notIn = remember(report) { report?.cards.orEmpty().filter { it.missing > 0 || it.spare > 0 } }
    val shared = remember(report) { report?.cards.orEmpty().filter { it.status == "shared" } }
    val sections = remember(detail, board) { boardSections(detail.cards, board) }
    val counts = remember(detail) { detail.cards.groupBy(::boardOf).mapValues { (_, rows) -> rows.sumOf { it.quantity } } }
    // Each board keeps its own place in the list
    val lists = SHORT_BOARDS.associate { (b, _) -> b to rememberLazyListState() }
    val grids = SHORT_BOARDS.associate { (b, _) -> b to rememberLazyGridState() }
    // The report only knows cards, so a printing comes from the deck's own rows
    val printingOf = remember(detail) { detail.cards.associate { it.cardId to it.printingId } }
    val open = { cardId: Int -> nav.openCard(cardId, printingOf[cardId] ?: 0) }

    Column(Modifier.fillMaxSize()) {
        val views = DeckView.entries.filter {
            when (it) {
                DeckView.MISSING -> report != null && detail.cards.isNotEmpty()
                DeckView.SHARED -> shared.isNotEmpty() || view == it
                else -> true
            }
        }
        ChipRow(Modifier.padding(bottom = 6.dp)) {
            items(views) { v ->
                val n = when (v) { DeckView.MISSING -> notIn.size; DeckView.SHARED -> shared.size; else -> null }
                LotusChip(view == v, v.label, { onView(v) }, count = n)
            }
        }
        if (detail.cards.isEmpty() && view != DeckView.STATS) {
            // Scrollable, so pull-to-refresh still works
            LazyColumn(Modifier.fillMaxSize()) {
                item {
                    EmptyState("No cards yet", message = "Search for cards to add, or scan them in from the scanner.", icon = LotusIcons.Decks, modifier = Modifier.fillParentMaxSize()) {
                        Button(onClick = onAdd) { Text("Add cards") }
                    }
                }
            }
            return
        }
        // Above the list, so the other boards are a tap away instead of a long scroll down
        if ((view == DeckView.LIST || view == DeckView.PICTURES) && (board != "mainboard" || counts.keys.any { it != "mainboard" })) {
            Segmented(
                SHORT_BOARDS.map { (b, label) -> b to "$label  ${counts[b] ?: 0}" }, board, onBoard,
                Modifier.padding(start = 16.dp, end = 16.dp, top = 2.dp, bottom = 6.dp),
            )
        }
        when (view) {
            DeckView.LIST -> LazyColumn(Modifier.fillMaxSize(), state = lists.getValue(board), contentPadding = PaddingValues(bottom = 24.dp)) {
                if (sections.isEmpty()) item(key = "none") { NothingOn(board) }
                if (board == "mainboard") detail.description?.takeIf { it.isNotBlank() }?.let { text ->
                    item(key = "about") { Text(text, color = Lotus.text2, fontSize = 14.sp, lineHeight = 20.sp, modifier = Modifier.padding(horizontal = 20.dp, vertical = 6.dp)) }
                }
                if (board == "mainboard") report?.let { item(key = "own") { OwnershipHeader(it.summary) } }
                listSections(sections, byCard, onEdit)
            }
            DeckView.PICTURES -> Pictures(sections, board, grids.getValue(board), byCard, onEdit)
            DeckView.STATS -> DeckStatsView(deck, onOpen = { nav.openCard(it.cardId, it.printingId) })
            DeckView.MISSING -> MissingView(detail.name, notIn, report?.summary, open, onClaim, onShop)
            DeckView.SHARED -> SharedView(shared, open)
        }
    }
}

private val SHORT_BOARDS = listOf("mainboard" to "Main", "sideboard" to "Side", "maybeboard" to "Maybe")

@Composable
private fun NothingOn(board: String) {
    Text(
        "Nothing on the ${boardLabel(board).lowercase()} yet. Cards you add from here go to it.",
        color = Lotus.muted, fontSize = 14.sp, textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth().padding(horizontal = 32.dp, vertical = 48.dp),
    )
}

@Composable
private fun OwnershipHeader(s: DeckOwnership) {
    if (s.cards == 0) return
    Panel(Modifier.padding(horizontal = 16.dp, vertical = 6.dp)) {
        val done = s.missingCards == 0
        val progress = if (s.copies > 0) s.ownedCopies.toFloat() / s.copies else s.ownedCards.toFloat() / s.cards
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(
                    if (done) "Every card is in the deck" else "${s.ownedCards} of ${s.cards} cards complete",
                    color = Lotus.text, fontSize = 16.sp, fontWeight = FontWeight.SemiBold,
                )
                Text("Basic lands aren't counted", color = Lotus.muted, fontSize = 12.sp)
            }
            Text("${(progress * 100).toInt()}%", color = if (done) Lotus.success else Lotus.gold, fontSize = 22.sp, fontWeight = FontWeight.SemiBold)
        }
        LinearProgressIndicator(
            progress = { progress },
            color = if (done) Lotus.success else Lotus.gold, trackColor = Lotus.surface3, drawStopIndicator = {}, gapSize = 0.dp,
            modifier = Modifier.fillMaxWidth().padding(vertical = 12.dp).height(6.dp).clip(RoundedCornerShape(3.dp)),
        )
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            if (s.missingCopies > 0) Stat("To buy", copies(s.missingCopies), if (s.cost > 0) "about ${shortMoney(s.cost)}" + (if (s.unpriced > 0) ", ${s.unpriced} unpriced" else "") else null, Lotus.gold, Modifier.weight(1f))
            if (s.spareCopies > 0) Stat("To pull", copies(s.spareCopies), "from your collection", Lotus.text, Modifier.weight(1f))
            if (s.sharedCards > 0) Stat("Shared", "${s.sharedCards}", "with other decks", Lotus.text, Modifier.weight(1f))
            if (s.proxiedCards > 0) Stat("Proxied", "${s.proxiedCards}", null, Lotus.text, Modifier.weight(1f))
        }
    }
}

/** One number in a summary, with a label above and a note below. */
@Composable
private fun Stat(label: String, value: String, note: String?, color: Color, modifier: Modifier) {
    Column(modifier.clip(RoundedCornerShape(12.dp)).background(Lotus.surface2).padding(horizontal = 10.dp, vertical = 8.dp)) {
        Text(label, color = Lotus.muted, fontSize = 11.sp, maxLines = 1)
        Text(value, color = color, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
        note?.let { Text(it, color = Lotus.muted, fontSize = 11.sp, maxLines = 2, overflow = TextOverflow.Ellipsis, lineHeight = 14.sp) }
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
private fun SectionTitle(name: String, count: Int, modifier: Modifier = Modifier.padding(start = 20.dp, top = 18.dp, bottom = 6.dp)) {
    Row(modifier, verticalAlignment = Alignment.CenterVertically) {
        Text(name, color = Lotus.text, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
        Text("$count", color = Lotus.muted, fontSize = 13.sp, fontWeight = FontWeight.Medium, modifier = Modifier.padding(start = 8.dp))
    }
}

@Composable
private fun CardLine(line: DeckLine, own: OwnershipCard?, onClick: () -> Unit) {
    Row(Modifier.fillMaxWidth().clickable(onClick = onClick).padding(horizontal = 16.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(28.dp).clip(RoundedCornerShape(8.dp)).background(Lotus.surface2), Alignment.Center) {
            Text("${line.quantity}", color = Lotus.text, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
        }
        Box(Modifier.padding(start = 10.dp)) { CardThumb(line.card.imageUrl, 32.dp, corner = 4) }
        Column(Modifier.weight(1f).padding(start = 12.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(line.card.name, color = Lotus.text, fontSize = 15.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                ManaCost(line.card.manaCost, Modifier.padding(start = 6.dp), pip = 14)
            }
            if (own?.status == "shared") {
                Text("Also in " + own.otherDecks.joinToString { it.name }, color = Lotus.muted, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
        own?.let { status(it) }?.let { (text, color) ->
            if (text == "✓") Icon(Icons.Default.Check, "In the deck", tint = color, modifier = Modifier.padding(start = 8.dp).size(18.dp))
            else StatusPill(text, color, Modifier.padding(start = 8.dp))
        }
    }
}

/** ✓ in the deck, "in collection", "proxy", "shared", "1 of 2", or "missing". */
@Composable
private fun status(c: OwnershipCard): Pair<String, Color> = when (c.status) {
    "owned" -> "✓" to Lotus.success
    // Yours, just not in this deck yet
    "spare" -> "to pull" to Lotus.text2
    "proxied" -> "proxy" to Lotus.text2
    "shared" -> "shared" to Lotus.gold
    "partial" -> "${c.owned} of ${c.need}" to Lotus.gold
    else -> "missing" to Lotus.danger
}

/** The deck as card images, section by section; cards to buy are dimmed. */
@Composable
private fun Pictures(sections: List<Pair<String, List<DeckLine>>>, board: String, state: LazyGridState, byCard: Map<Int, OwnershipCard>, onOpen: (DeckCard) -> Unit) {
    LazyVerticalGrid(
        columns = GridCells.Adaptive(minSize = 104.dp),
        state = state,
        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, bottom = 24.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
        modifier = Modifier.fillMaxSize(),
    ) {
        if (sections.isEmpty()) item(key = "none", span = { GridItemSpan(maxLineSpan) }) { NothingOn(board) }
        sections.forEach { (name, lines) ->
            item(key = "h-$name", span = { GridItemSpan(maxLineSpan) }) { SectionTitle(name, lines.sumOf { it.quantity }, Modifier.padding(start = 4.dp, top = 12.dp, bottom = 2.dp)) }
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
    Box(Modifier.fillMaxWidth().aspectRatio(CARD_ASPECT).clip(RoundedCornerShape(10.dp)).clickable(onClick = onClick)) {
        CardImage(line.card.imageUrl, line.card.name, Modifier.fillMaxSize().alpha(if (toBuy) 0.45f else 1f), corner = 10)
        if (line.quantity > 1) {
            Text(
                "×${line.quantity}", color = Color.White, fontSize = 13.sp, fontWeight = FontWeight.Bold,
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
private fun MissingView(deckName: String, cards: List<OwnershipCard>, summary: DeckOwnership?, onOpen: (Int) -> Unit, onClaim: () -> Unit, onShop: () -> Unit) {
    val context = LocalContext.current
    if (cards.isEmpty()) {
        LazyColumn(Modifier.fillMaxSize()) {
            item {
                EmptyState("Nothing missing", message = "Every card is in the deck.", icon = Icons.Default.Check, modifier = Modifier.fillParentMaxSize())
            }
        }
        return
    }
    val buy = cards.filter { it.missing > 0 }
    val pull = cards.filter { it.spare > 0 }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 16.dp)) {
        if (buy.isNotEmpty()) {
            item(key = "buy") {
                Row(Modifier.fillMaxWidth().padding(start = 20.dp, end = 8.dp, top = 6.dp, bottom = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text("To buy", color = Lotus.text, fontSize = 17.sp, fontWeight = FontWeight.SemiBold)
                        Text(
                            buildString {
                                append(copies(buy.sumOf { it.missing }))
                                summary?.cost?.takeIf { it > 0 }?.let { append(" · about ${money.format(it)}") }
                            },
                            color = Lotus.text2, fontSize = 13.sp,
                        )
                    }
                    FilledTonalButton(onClick = onShop) {
                        Icon(LotusIcons.Shop, null, Modifier.padding(end = 6.dp).size(18.dp))
                        Text("Shop")
                    }
                    IconButton(onClick = {
                        val text = buy.joinToString("\n") { "${it.missing} ${it.name}" }
                        val send = Intent(Intent.ACTION_SEND).setType("text/plain")
                            .putExtra(Intent.EXTRA_SUBJECT, "Cards for $deckName")
                            .putExtra(Intent.EXTRA_TEXT, text)
                        context.startActivity(Intent.createChooser(send, "Share the cards to buy"))
                    }) {
                        Icon(Icons.Default.Share, "Share the cards to buy", tint = Lotus.text2)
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
                Row(Modifier.fillMaxWidth().padding(start = 20.dp, end = 16.dp, top = 22.dp, bottom = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text("In your collection", color = Lotus.text, fontSize = 17.sp, fontWeight = FontWeight.SemiBold)
                        Text("Copies no deck is using. Pull them for this one.", color = Lotus.text2, fontSize = 13.sp)
                    }
                    Button(onClick = onClaim, modifier = Modifier.padding(start = 8.dp)) { Text("Put them in") }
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
        CardThumb(c.imageUrl, 36.dp)
        Column(Modifier.weight(1f).padding(start = 12.dp)) {
            Text(c.name, color = Lotus.text, fontSize = 15.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(detail, color = Lotus.muted, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        Column(horizontalAlignment = Alignment.End, modifier = Modifier.padding(start = 10.dp)) {
            Text("×$count", color = Lotus.text, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
            price?.let { Text(money.format(it), color = Lotus.muted, fontSize = 12.sp) }
        }
    }
}

/** Cards you own enough of, but whose copies other decks hold too. */
@Composable
private fun SharedView(cards: List<OwnershipCard>, onOpen: (Int) -> Unit) {
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 16.dp)) {
        item {
            Text(
                "You own enough copies, but other decks hold some of them. Play both and you'll need more.",
                color = Lotus.text2, fontSize = 13.sp, modifier = Modifier.padding(horizontal = 20.dp, vertical = 6.dp),
            )
        }
        if (cards.isEmpty()) item {
            Text("No card here is shared with another deck.", color = Lotus.muted, fontSize = 15.sp, modifier = Modifier.padding(32.dp))
        }
        items(cards, key = { it.cardId }) { c ->
            Row(Modifier.fillMaxWidth().clickable { onOpen(c.cardId) }.padding(horizontal = 16.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                CardThumb(c.imageUrl, 36.dp)
                Column(Modifier.weight(1f).padding(start = 12.dp)) {
                    Text(c.name, color = Lotus.text, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text("You have ${c.owned}, this deck holds ${c.inDeck} of ${c.need}", color = Lotus.muted, fontSize = 12.sp)
                    Text(
                        "Also in " + c.otherDecks.joinToString { "${it.name} (${it.quantity})" },
                        color = Lotus.muted, fontSize = 12.sp, maxLines = 2, overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }
    }
}
