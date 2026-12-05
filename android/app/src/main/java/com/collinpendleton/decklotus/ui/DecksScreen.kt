package com.collinpendleton.decklotus.ui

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
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Clear
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.VerticalDivider
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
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
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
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

    Column(Modifier.fillMaxSize().background(Lotus.bg).statusBarsPadding()) {
        Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 4.dp, top = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Text("Decks", color = Lotus.text, fontSize = 24.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
            IconButton(onClick = { nav.push(Route.DeckForm(cube = cubes)) }) { Icon(Icons.Default.Add, if (cubes) "New cube" else "New deck", tint = Lotus.gold) }
        }
        if (s.loaded) {
            val kind = s.decks.filter { it.isCube == cubes }
            val complete = kind.count { s.ownership[it.id]?.ownsEverything() == true }
            Text(
                buildString {
                    if (shown.size != kind.size) append("${shown.size} of ")
                    append(count(kind.size, if (cubes) "cube" else "deck"))
                    if (s.ownership.isNotEmpty()) append(" · $complete fully owned")
                },
                color = Lotus.text2, fontSize = 14.sp, modifier = Modifier.padding(start = 16.dp),
            )
        }

        // Searching three decks is no help
        if (s.decks.size > 5 || text.isNotEmpty()) {
            OutlinedTextField(
                value = text, onValueChange = { text = it }, singleLine = true,
                placeholder = { Text(if (cubes) "Search your cubes" else "Search your decks") },
                leadingIcon = { Icon(Icons.Default.Search, null) },
                trailingIcon = { if (text.isNotEmpty()) IconButton(onClick = { text = "" }) { Icon(Icons.Default.Clear, "Clear search") } },
                modifier = Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 10.dp),
            )
        }

        if (s.decks.size > 1) {
            LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp), contentPadding = PaddingValues(horizontal = 16.dp), modifier = Modifier.padding(top = 8.dp)) {
                items(DeckSort.entries) { o ->
                    FilterChip(selected = sort == o, onClick = { sort = o }, label = { Text(o.label) })
                }
            }
        }
        // Decks or cubes, then a format: only offered when there's a choice
        if ((hasCubes && hasDecks) || formats.size > 1) {
            LazyRow(
                horizontalArrangement = Arrangement.spacedBy(8.dp), contentPadding = PaddingValues(horizontal = 16.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                if (hasCubes && hasDecks) {
                    item { FilterChip(selected = !cubes, onClick = { cubes = false; format = null }, label = { Text("Decks") }) }
                    item { FilterChip(selected = cubes, onClick = { cubes = true; format = null }, label = { Text("Cubes") }) }
                    if (formats.size > 1) item { VerticalDivider(Modifier.height(24.dp).padding(horizontal = 2.dp), color = Lotus.border) }
                }
                if (formats.size > 1) {
                    items(formats) { f ->
                        FilterChip(
                            selected = format == f, onClick = { format = if (format == f) null else f },
                            label = { Text(formatLabel(f) ?: f) },
                        )
                    }
                }
            }
        }

        s.savedAt?.let { OfflineNote(it, onRetry = { store.refreshList() }, modifier = Modifier.padding(top = 6.dp)) }
        s.error?.let {
            Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(it, color = Lotus.danger, fontSize = 13.sp, modifier = Modifier.weight(1f))
                TextButton(onClick = { store.refreshList() }) { Text("Retry") }
            }
        }
        PullToRefreshBox(
            isRefreshing = s.refreshing, onRefresh = { store.refreshList(pullToRefresh = true) },
            modifier = Modifier.fillMaxSize().padding(top = 4.dp),
        ) {
            when {
                !s.loaded && s.loading -> Loading()
                // In a list, or pull-to-refresh has nothing to pull
                s.loaded && shown.isEmpty() -> LazyColumn(Modifier.fillMaxSize()) {
                    item {
                        Column(Modifier.fillParentMaxSize().padding(32.dp), Arrangement.Center, Alignment.CenterHorizontally) {
                            Text(
                                when {
                                    s.decks.isEmpty() -> "No decks yet."
                                    text.isNotBlank() -> "No ${if (cubes) "cube" else "deck"} is called anything like \"${text.trim()}\"."
                                    else -> "No ${if (cubes) "cubes" else "decks"} in ${formatLabel(format) ?: "that format"}."
                                },
                                color = Lotus.muted, fontSize = 15.sp, textAlign = TextAlign.Center,
                            )
                            if (text.isNotBlank() || format != null) TextButton(onClick = { text = ""; format = null }) { Text("Show them all") }
                            if (s.decks.isEmpty()) Button(onClick = { nav.push(Route.DeckForm()) }, modifier = Modifier.padding(top = 12.dp)) { Text("Make a deck") }
                        }
                    }
                }
                else -> LazyColumn(state = listState, modifier = Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 16.dp)) {
                    items(shown, key = { it.id }) { d -> DeckRow(d, s.ownership[d.id], showPrice = sort == DeckSort.PRICE) { nav.openDeck(d.id, d.name) } }
                }
            }
        }
    }
}

private fun count(n: Int, word: String) = if (n == 1) "1 $word" else "$n ${word}s"

@Composable
private fun DeckRow(d: DeckListItem, own: DeckOwnership?, showPrice: Boolean, onClick: () -> Unit) {
    Row(Modifier.fillMaxWidth().clickable(onClick = onClick).padding(horizontal = 16.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.width(52.dp)) {
            CardImage(d.previewImage, d.name.take(1).uppercase(), Modifier.fillMaxWidth().aspectRatio(CARD_ASPECT), nameSize = 18, corner = 5)
        }
        Column(Modifier.weight(1f).padding(start = 14.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(d.name, color = Lotus.text, fontSize = 16.sp, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                d.totalPrice?.takeIf { it > 0 }?.let {
                    Text(shortMoney(it), color = if (showPrice) Lotus.text else Lotus.muted, fontSize = 12.sp, modifier = Modifier.padding(start = 8.dp))
                }
            }
            Text(
                listOfNotNull(
                    formatLabel(d.format)?.takeUnless { d.isCube },
                    "${d.mainboardCount} cards",
                    d.sideboardCount.takeIf { it > 0 }?.let { "$it sideboard" },
                ).joinToString(" · "),
                color = Lotus.muted, fontSize = 12.sp, maxLines = 1,
            )
            OwnershipLine(own)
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
        if (own.spareCards > 0) add("${own.spareCards} to pull from your collection")
        if (own.sharedCards > 0) add("${own.sharedCards} shared with other decks")
    }
    val (text, color) = when {
        own.missingCards == 0 -> (if (own.proxiedCards > 0) "Every card is in it · ${own.proxiedCards} proxied" else "Every card is in it") to Lotus.success
        own.ownsEverything() -> (listOf("You own every card") + notIn).joinToString(" · ") to Lotus.text2
        else -> buildString {
            append(if (own.missingCopies == 1) "1 copy to buy" else "${own.missingCopies} copies to buy")
            if (own.cost > 0) append(" · about ${shortMoney(own.cost)}")
            notIn.firstOrNull()?.let { append(" · $it") }
        } to Lotus.gold
    }
    Text(text, color = color, fontSize = 12.sp, modifier = Modifier.padding(top = 2.dp), maxLines = 1, overflow = TextOverflow.Ellipsis)
    own.completion()?.takeIf { own.missingCopies > 0 }?.let { p ->
        LinearProgressIndicator(
            progress = { p.toFloat() }, color = Lotus.gold, trackColor = Lotus.surface2,
            modifier = Modifier.fillMaxWidth(0.6f).padding(top = 5.dp).height(3.dp).clip(RoundedCornerShape(2.dp)),
            drawStopIndicator = {},
        )
    }
}
