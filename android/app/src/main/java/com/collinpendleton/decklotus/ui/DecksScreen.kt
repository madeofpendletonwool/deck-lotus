package com.collinpendleton.decklotus.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.shape.CircleShape
import com.collinpendleton.decklotus.data.hasCommander
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExtendedFloatingActionButton
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.VerticalDivider
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import coil3.compose.AsyncImage
import com.collinpendleton.decklotus.data.DeckListItem
import com.collinpendleton.decklotus.data.DeckListQuery
import com.collinpendleton.decklotus.data.DeckOwnership
import com.collinpendleton.decklotus.data.DeckSort
import com.collinpendleton.decklotus.data.completion
import com.collinpendleton.decklotus.data.deckFormats
import com.collinpendleton.decklotus.data.filterDecks
import com.collinpendleton.decklotus.data.ownsEverything

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun DecksScreen(listState: LazyListState = rememberLazyListState()) {
    val store = appDeps().decks
    val nav = nav
    val s by store.list.collectAsStateWithLifecycle()
    LaunchedEffect(Unit) { store.loadListIfNeeded() }

    var text by rememberSaveable { mutableStateOf("") }
    var sort by rememberSaveable { mutableStateOf(DeckSort.RECENT) }
    var format by rememberSaveable { mutableStateOf<String?>(null) }
    var cubes by rememberSaveable { mutableStateOf(false) }
    val query = DeckListQuery(text, sort, format, cubes)

    val hasCubes = s.decks.any { it.isCube }
    val hasDecks = s.decks.any { !it.isCube }
    // Only cubes: show them, rather than an empty list of decks
    LaunchedEffect(hasCubes, hasDecks) { if (s.loaded && hasCubes && !hasDecks) cubes = true }
    val formats = remember(s.decks, cubes) { deckFormats(s.decks, cubes) }
    val shown = remember(s.decks, s.ownership, query) { filterDecks(s.decks, s.ownership, query) }
    // A deck that lands on top (new, or a delete undone) is shown, not left just above the screen
    val top = shown.firstOrNull()?.id
    LaunchedEffect(top) { if (listState.firstVisibleItemIndex <= 1) listState.scrollToItem(0) }
    val expandedFab by remember { derivedStateOf { listState.firstVisibleItemIndex == 0 } }

    val subtitle = if (s.loaded) {
        val kind = s.decks.filter { it.isCube == cubes }
        val complete = kind.count { s.ownership[it.id]?.ownsEverything() == true }
        buildString {
            if (shown.size != kind.size) append("${shown.size} of ")
            append(count(kind.size, if (cubes) "cube" else "deck"))
            if (s.ownership.isNotEmpty()) append(" · $complete fully owned")
        }
    } else null

    LotusScaffold(
        title = if (cubes) "Cubes" else "Decks",
        subtitle = subtitle,
        actions = { CounterButton() },
        floatingActionButton = {
            if (s.decks.isNotEmpty()) ExtendedFloatingActionButton(
                onClick = { nav.push(Route.DeckForm(cube = cubes)) },
                expanded = expandedFab,
                icon = { Icon(Icons.Default.Add, null) },
                text = { Text(if (cubes) "New cube" else "New deck") },
                containerColor = Lotus.gold, contentColor = Lotus.onGold,
                shape = RoundedCornerShape(18.dp),
            )
        },
    ) {
        // Searching three decks is no help
        if (s.decks.size > 5 || text.isNotEmpty()) {
            SearchField(text, { text = it }, if (cubes) "Search your cubes" else "Search your decks", Modifier.padding(start = 16.dp, end = 16.dp, bottom = 10.dp))
        }

        // Decks or cubes, a format, then the sort: only offered when there's a choice
        if (s.decks.size > 1 || hasCubes && hasDecks) {
            ChipRow(Modifier.padding(bottom = 8.dp)) {
                if (hasCubes && hasDecks) {
                    item { LotusChip(!cubes, "Decks", { cubes = false; format = null }) }
                    item { LotusChip(cubes, "Cubes", { cubes = true; format = null }) }
                    item { VerticalDivider(Modifier.height(22.dp).padding(horizontal = 2.dp), color = Lotus.border) }
                }
                if (formats.size > 1) {
                    items(formats) { f -> LotusChip(format == f, formatLabel(f) ?: f, { format = if (format == f) null else f }) }
                    item { VerticalDivider(Modifier.height(22.dp).padding(horizontal = 2.dp), color = Lotus.border) }
                }
                if (s.decks.size > 1) items(DeckSort.entries) { o -> LotusChip(sort == o, o.label, { sort = o }, leading = if (sort == o) LotusIcons.Sort else null) }
            }
        }

        s.savedAt?.let { OfflineNote(it, onRetry = { store.refreshList() }, modifier = Modifier.padding(bottom = 6.dp)) }
        s.error?.let { InlineError(it, onRetry = { store.refreshList() }) }
        PullToRefreshBox(
            isRefreshing = s.refreshing, onRefresh = { store.refreshList(pullToRefresh = true) },
            modifier = Modifier.fillMaxSize(),
        ) {
            when {
                !s.loaded && s.loading -> SkeletonList(rows = 6, thumb = 56.dp)
                // In a list, so pull-to-refresh has something to pull
                s.loaded && shown.isEmpty() -> LazyColumn(Modifier.fillMaxSize()) {
                    item {
                        EmptyState(
                            title = when {
                                s.decks.isEmpty() -> "No decks yet"
                                text.isNotBlank() -> "Nothing called \"${text.trim()}\""
                                else -> "No ${if (cubes) "cubes" else "decks"} in ${formatLabel(format) ?: "that format"}"
                            },
                            message = if (s.decks.isEmpty()) "Build one from scratch or paste a list from anywhere." else null,
                            icon = LotusIcons.Decks,
                            modifier = Modifier.fillParentMaxSize(),
                        ) {
                            if (text.isNotBlank() || format != null) TextButton(onClick = { text = ""; format = null }) { Text("Show them all") }
                            if (s.decks.isEmpty()) Button(onClick = { nav.push(Route.DeckForm()) }) { Text("Make a deck") }
                        }
                    }
                }
                else -> LazyColumn(
                    state = listState, modifier = Modifier.fillMaxSize(),
                    contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 4.dp, bottom = 96.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    items(shown, key = { it.id }) { d -> DeckRow(d, s.ownership[d.id], showPrice = sort == DeckSort.PRICE, Modifier.animateItem()) { nav.openDeck(d.id, d.name) } }
                }
            }
        }
    }
}

/** Opens the life counter; says so when a game is waiting. */
@Composable
private fun CounterButton() {
    val deps = appDeps()
    val table = deps.table
    val myName = deps.auth.account?.username
    val st by table.state.collectAsStateWithLifecycle()
    val live = st.table?.game?.let { !it.over } == true
    Row(
        Modifier.padding(end = 8.dp).height(36.dp).clip(RoundedCornerShape(18.dp))
            .background(if (live) Lotus.gold else Lotus.goldSoft)
            .clickable { table.open(myName) }.padding(horizontal = 14.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        TableIcon(TI.LifeOn, null, if (live) Lotus.onGold else Lotus.gold, Modifier.size(18.dp))
        Text(
            if (live) "Back to game" else "Life counter", color = if (live) Lotus.onGold else Lotus.gold,
            fontSize = 14.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, modifier = Modifier.padding(start = 6.dp),
        )
    }
}

private fun count(n: Int, word: String) = if (n == 1) "1 $word" else "$n ${word}s"

/** A deck as a card: its art, name, format and size, and how close you are to owning it. */
@Composable
private fun DeckRow(d: DeckListItem, own: DeckOwnership?, showPrice: Boolean, modifier: Modifier, onClick: () -> Unit) {
    Row(
        modifier.fillMaxWidth().clip(RoundedCornerShape(20.dp)).background(Lotus.surface).clickable(onClick = onClick).padding(10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(76.dp).clip(RoundedCornerShape(14.dp)).background(Lotus.surface2), Alignment.Center) {
            Text(d.name.take(1).uppercase(), color = Lotus.muted, fontSize = 24.sp, fontWeight = FontWeight.SemiBold)
            AsyncImage(model = artCrop(d.previewImage) ?: d.previewImage, contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
        }
        Column(Modifier.weight(1f).padding(start = 14.dp, end = 4.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(d.name, color = Lotus.text, fontSize = 16.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                d.totalPrice?.takeIf { it > 0 }?.let {
                    Text(shortMoney(it), color = if (showPrice) Lotus.gold else Lotus.text2, fontSize = 13.sp, fontWeight = FontWeight.Medium, modifier = Modifier.padding(start = 8.dp))
                }
            }
            Text(
                listOfNotNull(
                    formatLabel(d.format)?.takeUnless { d.isCube },
                    "${d.mainboardCount} cards",
                    d.sideboardCount.takeIf { it > 0 }?.let { "$it side" },
                ).joinToString(" · "),
                color = Lotus.muted, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis,
            )
            OwnershipLine(own)
        }
        // Play: the life counter with this deck at your seat
        if (!d.isCube) {
            val deps = appDeps()
            Box(
                Modifier.size(48.dp).clip(CircleShape).clickable {
                    deps.table.pickMyDeck(d.id, d.name, hasCommander(d.format), open = true, myName = deps.auth.account?.username)
                },
                Alignment.Center,
            ) {
                Box(Modifier.size(38.dp).clip(CircleShape).background(Lotus.goldSoft), Alignment.Center) {
                    TableIcon(TI.Play, "Play ${d.name}", Lotus.gold, Modifier.size(18.dp))
                }
            }
        }
    }
}

/**
 * How far you are from playing the deck: what's left to buy, and what you own but haven't put
 * in. Nothing while the numbers load.
 */
@Composable
private fun OwnershipLine(own: DeckOwnership?) {
    own ?: return
    if (own.cards == 0) return
    val notIn = buildList {
        if (own.spareCards > 0) add("${own.spareCards} to pull")
        if (own.sharedCards > 0) add("${own.sharedCards} shared")
    }
    val (text, color) = when {
        own.missingCards == 0 -> (if (own.proxiedCards > 0) "Complete · ${own.proxiedCards} proxied" else "Complete") to Lotus.success
        own.ownsEverything() -> (listOf("You own every card") + notIn).joinToString(" · ") to Lotus.text2
        else -> buildString {
            append(if (own.missingCopies == 1) "1 to buy" else "${own.missingCopies} to buy")
            if (own.cost > 0) append(" · ${shortMoney(own.cost)}")
            notIn.firstOrNull()?.let { append(" · $it") }
        } to Lotus.gold
    }
    val progress = own.completion()?.takeIf { own.missingCopies > 0 }
    if (progress != null) {
        Text(text, color = color, fontSize = 12.sp, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(top = 4.dp))
        LinearProgressIndicator(
            progress = { progress.toFloat() }, color = Lotus.gold, trackColor = Lotus.surface3,
            modifier = Modifier.padding(top = 6.dp).fillMaxWidth().height(4.dp).clip(RoundedCornerShape(2.dp)),
            drawStopIndicator = {}, gapSize = 0.dp,
        )
    } else {
        Row(Modifier.padding(top = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(6.dp).clip(RoundedCornerShape(3.dp)).background(color))
            Text(text, color = color, fontSize = 12.sp, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(start = 8.dp))
        }
    }
}
