package com.collinpendleton.decklotus.ui

import androidx.compose.material.icons.filled.Share

import androidx.compose.material3.ExtendedFloatingActionButton

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyGridState
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Clear
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.Badge
import androidx.compose.material3.BadgedBox
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.CheckboxDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.InputChip
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import android.content.Intent
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import coil3.compose.AsyncImage
import com.collinpendleton.decklotus.AvailabilityFilter
import com.collinpendleton.decklotus.CollectionFilters
import com.collinpendleton.decklotus.CollectionSort
import com.collinpendleton.decklotus.CollectionViewModel
import com.collinpendleton.decklotus.FinishFilter
import com.collinpendleton.decklotus.data.InventoryCard
import com.collinpendleton.decklotus.data.OwnedPrinting
import com.collinpendleton.decklotus.data.OwnedSet
import com.collinpendleton.decklotus.data.savedLabel
import com.collinpendleton.decklotus.data.userMessage
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import java.text.NumberFormat
import java.util.Locale

private val TYPES = listOf("Creature", "Instant", "Sorcery", "Artifact", "Enchantment", "Planeswalker", "Land", "Battle", "Legendary")

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun CollectionScreen(
    vm: CollectionViewModel = viewModel(),
    // Hoisted by the caller so the scroll position survives switching tabs.
    gridState: LazyGridState = rememberLazyGridState(),
    listState: LazyListState = rememberLazyListState(),
    /** Cards scanned but not yet in the collection, shown on the scan button. */
    scanCount: Int = 0,
) {
    val s by vm.state.collectAsStateWithLifecycle()
    val sets by vm.sets.collectAsStateWithLifecycle()
    val nav = nav
    var filtersOpen by remember { mutableStateOf(false) }
    var menu by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val snacks = LocalSnacks.current
    val context = LocalContext.current

    // Load the next page when the grid or list nears its end.
    val nearEnd by remember(s.grid) {
        derivedStateOf {
            if (s.grid) (gridState.layoutInfo.visibleItemsInfo.lastOrNull()?.index ?: 0) > gridState.layoutInfo.totalItemsCount - 18
            else (listState.layoutInfo.visibleItemsInfo.lastOrNull()?.index ?: 0) > listState.layoutInfo.totalItemsCount - 10
        }
    }
    LaunchedEffect(nearEnd, s.cards.size) { if (nearEnd) vm.loadMore() }

    val names = remember(sets) { sets.orEmpty().associate { it.code to it.name } }

    val scanner = LocalScanner.current
    val gridFab by remember { derivedStateOf { gridState.firstVisibleItemIndex == 0 } }
    val listFab by remember { derivedStateOf { listState.firstVisibleItemIndex == 0 } }
    LotusScaffold(
        title = "Collection",
        subtitle = s.stats?.let { st -> "%,d cards · %,d unique · %s".format(st.totalCopies, st.uniqueCards, money.format(st.estimatedValue)) },
        actions = {
            IconButton(onClick = { nav.push(Route.CardSearch()) }) {
                Icon(Icons.Default.Add, "Add a card by name", tint = Lotus.text)
            }
            IconButton(onClick = { vm.setGrid(!s.grid) }) {
                Icon(if (s.grid) LotusIcons.List else LotusIcons.Grid, if (s.grid) "Show as list" else "Show as grid", tint = Lotus.text)
            }
            Box {
                IconButton(onClick = { menu = true }) { Icon(Icons.Default.MoreVert, "More", tint = Lotus.text) }
                DropdownMenu(expanded = menu, onDismissRequest = { menu = false }, containerColor = Lotus.surface2, shape = RoundedCornerShape(14.dp)) {
                    DropdownMenuItem(text = { Text("Scan cards") }, leadingIcon = { Icon(LotusIcons.Scan, null) }, onClick = { menu = false; scanner.open() })
                    DropdownMenuItem(text = { Text("Sets") }, leadingIcon = { Icon(LotusIcons.Sets, null) }, onClick = { menu = false; nav.push(Route.Sets()) })
                    DropdownMenuItem(text = { Text("Storage locations") }, leadingIcon = { Icon(LotusIcons.Box, null) }, onClick = { menu = false; nav.push(Route.Locations()) })
                    DropdownMenuItem(text = { Text("Share collection as text") }, leadingIcon = { Icon(Icons.Default.Share, null) }, enabled = s.cards.isNotEmpty() || s.narrowed, onClick = {
                        menu = false
                        scope.launch {
                            try {
                                val (text, savedAt) = vm.exportText()
                                if (text.isBlank()) { snacks.show("Nothing to share yet"); return@launch }
                                if (savedAt != null) snacks.show("Offline: sharing the copy saved ${savedLabel(savedAt, System.currentTimeMillis())}", long = true)
                                val send = Intent(Intent.ACTION_SEND).setType("text/plain")
                                    .putExtra(Intent.EXTRA_SUBJECT, "My collection")
                                    .putExtra(Intent.EXTRA_TEXT, text)
                                context.startActivity(Intent.createChooser(send, "Share your collection"))
                            } catch (e: CancellationException) {
                                throw e
                            } catch (e: Exception) {
                                snacks.show(e.userMessage("Couldn't get your collection"))
                            }
                        }
                    })
                }
            }
        },
        floatingActionButton = {
            // The scanner lives here: it's how cards get into the collection
            ExtendedFloatingActionButton(
                onClick = { scanner.open() },
                expanded = if (s.grid) gridFab else listFab,
                icon = {
                    BadgedBox(badge = { if (scanCount > 0) Badge(containerColor = Lotus.text, contentColor = Lotus.bg) { Text("$scanCount") } }) {
                        Icon(LotusIcons.Scan, null)
                    }
                },
                text = { Text("Scan cards") },
                containerColor = Lotus.gold, contentColor = Lotus.onGold,
                shape = RoundedCornerShape(18.dp),
            )
        },
    ) {
        SearchField(
            s.query, vm::setQuery, "Search your cards",
            Modifier.padding(start = 16.dp, end = 16.dp, bottom = 10.dp),
            trailing = {
                IconButton(onClick = { filtersOpen = true; vm.loadSets() }) {
                    BadgedBox(badge = { if (!s.filters.isEmpty) Badge(containerColor = Lotus.gold, contentColor = Lotus.onGold) { Text("${s.filters.activeCount}") } }) {
                        Icon(LotusIcons.Filter, "Filters", tint = if (s.filters.isEmpty) Lotus.text2 else Lotus.gold)
                    }
                }
            },
        )

        ChipRow {
            items(CollectionSort.entries) { sort -> LotusChip(s.sort == sort, sort.label, { vm.setSort(sort) }, leading = if (s.sort == sort) LotusIcons.Sort else null) }
        }

        if (!s.filters.isEmpty) ActiveFilters(s.filters, names, vm::setFilters)

        if (s.narrowed && !s.loading) {
            Text(
                if (s.totalCards == 1) "1 card matches" else "%,d cards match".format(s.totalCards),
                color = Lotus.muted, fontSize = 12.sp, modifier = Modifier.padding(start = 20.dp, top = 8.dp),
            )
        }

        s.savedAt?.let { at ->
            OfflineNote(
                at, onRetry = { vm.reload() }, modifier = Modifier.padding(top = 6.dp),
                extra = if (s.narrowed) "Search and filters use the saved cards." else null,
            )
        }

        s.error?.let { InlineError(it, onRetry = { vm.reload() }, modifier = Modifier.padding(top = 6.dp)) }

        PullToRefreshBox(isRefreshing = s.refreshing, onRefresh = { vm.reload(pullToRefresh = true) }, modifier = Modifier.fillMaxSize().padding(top = 8.dp)) {
            val open = { card: InventoryCard -> nav.openCard(card.cardId, card.printings.firstOrNull()?.printingId ?: 0, card.name) }
            when {
                s.cards.isEmpty() && s.loading -> if (s.grid) SkeletonGrid() else SkeletonList()
                s.cards.isEmpty() && s.error == null -> EmptyCollection(s.query, !s.filters.isEmpty, onClearFilters = { vm.setFilters(CollectionFilters()) }, onScan = { scanner.open() }, onAdd = { nav.push(Route.CardSearch()) })
                s.grid -> LazyVerticalGrid(
                    columns = GridCells.Adaptive(minSize = 104.dp),
                    state = gridState,
                    contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 4.dp, bottom = 96.dp),
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                    verticalArrangement = Arrangement.spacedBy(14.dp),
                    modifier = Modifier.fillMaxSize(),
                ) {
                    items(s.cards.size, key = { s.cards[it].cardId }) { i -> CardTile(s.cards[i], showValue = s.sort == CollectionSort.VALUE) { open(s.cards[i]) } }
                    if (s.loading) item(span = { GridItemSpan(maxLineSpan) }) { LoadingMore() }
                }
                else -> LazyColumn(state = listState, modifier = Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 96.dp)) {
                    items(s.cards, key = { it.cardId }) { card -> CollectionRow(card) { open(card) } }
                    if (s.loading) item { LoadingMore() }
                }
            }
        }
    }
    if (filtersOpen) {
        ModalBottomSheet(
            onDismissRequest = { filtersOpen = false },
            sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
            containerColor = Lotus.surface,
        ) {
            FilterSheet(
                filters = s.filters, sets = sets, matching = s.totalCards, loading = s.loading,
                onChange = vm::setFilters, onDone = { filtersOpen = false },
            )
        }
    }
}

@Composable
private fun LoadingMore() {
    Box(Modifier.fillMaxWidth().padding(16.dp), Alignment.Center) { CircularProgressIndicator(Modifier.size(24.dp), strokeWidth = 2.5.dp) }
}

@Composable
private fun EmptyCollection(query: String, filtered: Boolean, onClearFilters: () -> Unit, onScan: () -> Unit, onAdd: () -> Unit) {
    // In a list, or pull-to-refresh has nothing to pull when the collection is empty
    LazyColumn(Modifier.fillMaxSize()) {
        item {
            val empty = !filtered && query.isBlank()
            EmptyState(
                title = when {
                    filtered && query.isNotBlank() -> "No match for \"$query\" with these filters"
                    filtered -> "No cards match these filters"
                    query.isNotBlank() -> "No cards match \"$query\""
                    else -> "Your collection is empty"
                },
                message = if (empty) "Lay your cards under the camera and they're added as you go, or add one by name." else null,
                icon = if (empty) LotusIcons.Scan else Icons.Default.Search,
                modifier = Modifier.fillParentMaxSize(),
            ) {
                if (filtered) TextButton(onClick = onClearFilters) { Text("Clear filters") }
                if (empty) {
                    Button(onClick = onScan) {
                        Icon(LotusIcons.Scan, null, Modifier.size(18.dp))
                        Text("Scan cards", modifier = Modifier.padding(start = 8.dp))
                    }
                    TextButton(onClick = onAdd) { Text("Add a card by name") }
                }
            }
        }
    }
}

/** The filters that are on, each removable with a tap. */
@Composable
private fun ActiveFilters(f: CollectionFilters, setNames: Map<String, String>, onChange: (CollectionFilters) -> Unit) {
    data class Active(val key: String, val label: String, val without: CollectionFilters)
    val active = buildList {
        MANA.filter { it.code in f.colors }.forEach { add(Active("c-${it.code}", it.label, f.copy(colors = f.colors - it.code))) }
        f.type?.let { add(Active("t", it, f.copy(type = null))) }
        if (f.finish != FinishFilter.ALL) add(Active("f", f.finish.label, f.copy(finish = FinishFilter.ALL)))
        if (f.availability != AvailabilityFilter.ALL) add(Active("a", f.availability.label, f.copy(availability = AvailabilityFilter.ALL)))
        f.sets.sorted().forEach { code -> add(Active("s-$code", setNames[code] ?: code.uppercase(), f.copy(sets = f.sets - code))) }
    }
    LazyRow(
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        contentPadding = PaddingValues(horizontal = 16.dp),
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier.padding(top = 4.dp),
    ) {
        items(active, key = { it.key }) { a ->
            InputChip(
                selected = true, onClick = { onChange(a.without) },
                label = { Text(a.label, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.widthIn(max = 160.dp)) },
                trailingIcon = { Icon(Icons.Default.Close, "Remove", Modifier.size(16.dp)) },
            )
        }
        if (active.size > 1) item { TextButton(onClick = { onChange(CollectionFilters()) }) { Text("Clear all") } }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun FilterSheet(
    filters: CollectionFilters,
    sets: List<OwnedSet>?,
    matching: Int,
    loading: Boolean,
    onChange: (CollectionFilters) -> Unit,
    onDone: () -> Unit,
) {
    var setQuery by remember { mutableStateOf("") }
    Column(Modifier.fillMaxWidth()) {
        // Fixed height, so "Clear all" appearing doesn't shift everything under your finger.
        Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).padding(start = 16.dp, end = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Text("Filters", color = Lotus.text, fontSize = 19.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
            if (!filters.isEmpty) TextButton(onClick = { onChange(CollectionFilters()) }) { Text("Clear all") }
        }
        LazyColumn(Modifier.weight(1f, fill = false).padding(horizontal = 16.dp)) {
            item {
                SectionLabel("Colors", "Cards with every color you pick")
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    MANA.forEach { m ->
                        val on = m.code in filters.colors
                        Box(
                            Modifier.size(42.dp).clip(CircleShape)
                                .border(2.dp, if (on) Lotus.gold else Color.Transparent, CircleShape)
                                .padding(3.dp).clip(CircleShape).background(m.fill)
                                .alpha(if (on || filters.colors.isEmpty()) 1f else 0.45f)
                                .clickable { onChange(filters.copy(colors = if (on) filters.colors - m.code else filters.colors + m.code)) },
                            Alignment.Center,
                        ) { Text(m.code, color = m.ink, fontSize = 15.sp, fontWeight = FontWeight.Bold) }
                    }
                }
            }
            item {
                SectionLabel("Type")
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    TYPES.forEach { t ->
                        LotusChip(filters.type == t, t, { onChange(filters.copy(type = if (filters.type == t) null else t)) })
                    }
                }
            }
            item {
                SectionLabel("Finish")
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    FinishFilter.entries.forEach { f ->
                        LotusChip(filters.finish == f, f.label, { onChange(filters.copy(finish = f)) })
                    }
                }
            }
            item {
                SectionLabel("Decks")
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    AvailabilityFilter.entries.forEach { a ->
                        LotusChip(filters.availability == a, a.label, { onChange(filters.copy(availability = a)) })
                    }
                }
            }
            item {
                SectionLabel("Sets", if (filters.sets.isEmpty()) "Cards you own a copy of from these sets" else "${filters.sets.size} picked")
                if ((sets?.size ?: 0) > 8) {
                    SearchField(setQuery, { setQuery = it }, "Find a set", Modifier.padding(bottom = 6.dp))
                }
                if (sets == null) Box(Modifier.fillMaxWidth().padding(12.dp), Alignment.Center) { CircularProgressIndicator(Modifier.size(22.dp)) }
            }
            val q = setQuery.trim()
            // Picked sets stay at the top so they're easy to undo.
            val shown = sets.orEmpty()
                .filter { q.isEmpty() || it.name.contains(q, ignoreCase = true) || it.code.equals(q, ignoreCase = true) }
                .sortedBy { it.code !in filters.sets }
            items(shown, key = { "set-${it.code}" }) { set ->
                val on = set.code in filters.sets
                Row(
                    Modifier.fillMaxWidth().clip(RoundedCornerShape(6.dp))
                        .clickable { onChange(filters.copy(sets = if (on) filters.sets - set.code else filters.sets + set.code)) }
                        .padding(vertical = 2.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Checkbox(checked = on, onCheckedChange = null, colors = CheckboxDefaults.colors(checkedColor = Lotus.gold, checkmarkColor = Lotus.onGold), modifier = Modifier.padding(12.dp))
                    Column(Modifier.weight(1f)) {
                        Text(set.name, color = Lotus.text, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Text(listOfNotNull(set.code.uppercase(), set.releaseDate?.take(4)).joinToString(" · "), color = Lotus.muted, fontSize = 12.sp)
                    }
                    Text("${set.ownedCount}", color = Lotus.text2, fontSize = 13.sp, modifier = Modifier.padding(end = 4.dp))
                }
            }
            if (sets != null && shown.isEmpty()) item {
                Text(if (sets.isEmpty()) "No sets yet." else "No set matches \"$q\".", color = Lotus.muted, fontSize = 13.sp, modifier = Modifier.padding(vertical = 8.dp))
            }
            item { Spacer(Modifier.size(8.dp)) }
        }
        Button(onClick = onDone, modifier = Modifier.fillMaxWidth().padding(16.dp)) {
            Text(
                when {
                    loading -> "Show cards"
                    matching == 1 -> "Show 1 card"
                    else -> "Show %,d cards".format(matching)
                },
            )
        }
    }
}

@Composable
private fun SectionLabel(title: String, hint: String? = null) {
    Row(Modifier.padding(top = 18.dp, bottom = 8.dp), verticalAlignment = Alignment.Bottom) {
        Text(title, color = Lotus.text2, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
        hint?.let { Text(it, color = Lotus.muted, fontSize = 12.sp, modifier = Modifier.padding(start = 8.dp)) }
    }
}

@Composable
private fun CardTile(card: InventoryCard, showValue: Boolean, onClick: () -> Unit) {
    Column(Modifier.clip(RoundedCornerShape(10.dp)).clickable(onClick = onClick)) {
        Box(Modifier.fillMaxWidth().aspectRatio(CARD_ASPECT)) {
            CardImage(card.imageUrl, card.name, Modifier.fillMaxSize(), corner = 10)
            if (card.totalOwned > 1) Text(
                "×${card.totalOwned}", color = Color.White, fontSize = 12.sp, fontWeight = FontWeight.Bold,
                modifier = Modifier.align(Alignment.TopEnd).padding(5.dp).clip(RoundedCornerShape(8.dp))
                    .background(Color(0xCC0C0D11)).padding(horizontal = 7.dp, vertical = 2.dp),
            )
            card.printings.map { it.finish }.firstOrNull { it != "nonfoil" }?.let { finish ->
                FinishTag(finish, Modifier.align(Alignment.TopStart).padding(5.dp))
            }
        }
        Text(card.name, color = Lotus.text, fontSize = 12.sp, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(top = 6.dp, start = 2.dp, end = 2.dp))
        Text(
            if (card.totalValue > 0) shortMoney(card.totalValue) else "—",
            color = if (showValue && card.totalValue > 0) Lotus.gold else Lotus.muted, fontSize = 11.sp,
            modifier = Modifier.padding(horizontal = 2.dp),
        )
    }
}

@Composable
private fun CollectionRow(card: InventoryCard, onClick: () -> Unit) {
    Row(Modifier.fillMaxWidth().clickable(onClick = onClick).padding(horizontal = 16.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        CardThumb(card.imageUrl, 44.dp)
        Column(Modifier.weight(1f).padding(start = 14.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(card.name, color = Lotus.text, fontSize = 15.sp, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                card.printings.map { it.finish }.firstOrNull { it != "nonfoil" }?.let { FinishTag(it, Modifier.padding(start = 6.dp)) }
            }
            val sets = card.printings.map { it.setCode.uppercase() }.distinct()
            Text(
                sets.take(4).joinToString(" · ") + if (sets.size > 4) " +${sets.size - 4}" else "",
                color = Lotus.muted, fontSize = 12.sp, maxLines = 1,
            )
        }
        Column(horizontalAlignment = Alignment.End, modifier = Modifier.padding(start = 10.dp)) {
            Text("×${card.totalOwned}", color = Lotus.text, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
            Text(
                listOfNotNull(card.totalValue.takeIf { it > 0 }?.let(::shortMoney), card.totalInDecks.takeIf { it > 0 }?.let { "$it in decks" }).joinToString(" · "),
                color = Lotus.muted, fontSize = 11.sp, maxLines = 1,
            )
        }
    }
}
