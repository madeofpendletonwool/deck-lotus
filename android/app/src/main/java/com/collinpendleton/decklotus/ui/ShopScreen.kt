package com.collinpendleton.decklotus.ui

import com.collinpendleton.decklotus.data.userMessage
import android.content.Intent
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ArrowDropDown
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.Share
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CheckboxDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.VerticalDivider
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.collinpendleton.decklotus.data.DeckOwnership
import com.collinpendleton.decklotus.data.ShopDeck
import com.collinpendleton.decklotus.data.ShopGroup
import com.collinpendleton.decklotus.data.ShopItem
import com.collinpendleton.decklotus.data.ShopSort
import com.collinpendleton.decklotus.data.buildShopList
import com.collinpendleton.decklotus.data.foundOf
import com.collinpendleton.decklotus.data.groupShopList
import com.collinpendleton.decklotus.data.shopListText
import com.collinpendleton.decklotus.data.shopProgress
import com.collinpendleton.decklotus.data.underCap
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

/** Cards your decks still need, merged across the decks picked, with a checklist for the shop. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ShopScreen(listState: LazyListState = rememberLazyListState()) {
    val deps = appDeps()
    val store = deps.shopping
    val nav = nav
    val snacks = LocalSnacks.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val s by remember { store.observe() }.collectAsStateWithLifecycle()
    val prefs = s.prefs
    val opts = prefs.options
    val data = s.data
    val selected = s.selected

    val all = remember(data, selected, opts.maybe, opts.basics) {
        data?.let { buildShopList(it, selected, opts) }.orEmpty()
    }
    val (items, skipped) = remember(all, opts.maxPrice) { underCap(all, opts.maxPrice) }
    val groups = remember(items, prefs.sort, data?.sets, opts.commanderBinders) {
        groupShopList(items, prefs.sort, data?.sets.orEmpty(), opts.commanderBinders)
    }
    // In the binder plan an item carries the binder's printing
    val shown = remember(groups) { groups.flatMap { it.items } }
    val progress = remember(shown, prefs.ticks) { shopProgress(shown, prefs.ticks) }

    var pickDecks by rememberSaveable { mutableStateOf(false) }
    var capDialog by rememberSaveable { mutableStateOf(false) }
    var confirmAdd by rememberSaveable { mutableStateOf(false) }
    var countFor by rememberSaveable { mutableIntStateOf(0) }
    var menu by remember { mutableStateOf(false) }
    var shareMenu by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }

    fun share(withSets: Boolean) {
        val send = Intent(Intent.ACTION_SEND).setType("text/plain")
            .putExtra(Intent.EXTRA_SUBJECT, "Cards to buy")
            .putExtra(Intent.EXTRA_TEXT, shopListText(shown, prefs.ticks, sets = withSets))
        context.startActivity(Intent.createChooser(send, "Share the cards to buy"))
    }

    Column(Modifier.fillMaxSize().background(Lotus.bg).statusBarsPadding()) {
        Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 4.dp, top = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Text("Shop", color = Lotus.text, fontSize = 24.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
            Box {
                IconButton(onClick = { shareMenu = true }, enabled = progress.foundCopies < progress.copies) {
                    Icon(Icons.Default.Share, "Share the list", tint = if (progress.foundCopies < progress.copies) Lotus.text else Lotus.muted)
                }
                DropdownMenu(expanded = shareMenu, onDismissRequest = { shareMenu = false }, containerColor = Lotus.surface2) {
                    DropdownMenuItem(text = { Text("Share as text") }, onClick = { shareMenu = false; share(false) })
                    DropdownMenuItem(text = { Text("Share with sets") }, onClick = { shareMenu = false; share(true) })
                }
            }
            Box {
                IconButton(onClick = { menu = true }) { Icon(Icons.Default.MoreVert, "More", tint = Lotus.text) }
                DropdownMenu(expanded = menu, onDismissRequest = { menu = false }, containerColor = Lotus.surface2) {
                    CheckItem("Maybeboards", opts.maybe) { store.setOptions { it.copy(maybe = !it.maybe) } }
                    CheckItem("Basic lands", opts.basics) { store.setOptions { it.copy(basics = !it.basics) } }
                    if (prefs.sort == ShopSort.BINDER) {
                        CheckItem("Commander precon binders", opts.commanderBinders) { store.setOptions { it.copy(commanderBinders = !it.commanderBinders) } }
                    }
                    if (prefs.ticks.isNotEmpty()) {
                        HorizontalDivider(color = Lotus.border)
                        DropdownMenuItem(text = { Text("Untick everything") }, onClick = { menu = false; store.clearTicks() })
                    }
                }
            }
        }
        if (data != null) {
            Text(
                buildString {
                    append(decksLabel(data.decks, selected))
                    if (items.isNotEmpty()) append(" · ${count(items.size, "card")} to buy")
                },
                color = Lotus.text2, fontSize = 14.sp, modifier = Modifier.padding(start = 16.dp, end = 16.dp),
                maxLines = 1, overflow = TextOverflow.Ellipsis,
            )
            LazyRow(
                horizontalArrangement = Arrangement.spacedBy(8.dp), contentPadding = PaddingValues(horizontal = 16.dp),
                verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(top = 8.dp),
            ) {
                item {
                    FilterChip(
                        selected = false, onClick = { pickDecks = true },
                        label = { Text("Decks") }, trailingIcon = { Icon(Icons.Default.ArrowDropDown, null) },
                    )
                }
                item { VerticalDivider(Modifier.height(24.dp).padding(horizontal = 2.dp), color = Lotus.border) }
                items(ShopSort.entries) { o -> FilterChip(selected = prefs.sort == o, onClick = { store.setSort(o) }, label = { Text(o.label) }) }
                item { VerticalDivider(Modifier.height(24.dp).padding(horizontal = 2.dp), color = Lotus.border) }
                item {
                    FilterChip(
                        selected = opts.maxPrice != null, onClick = { capDialog = true },
                        label = { Text(opts.maxPrice?.let { "Under ${shortMoney(it)}" } ?: "Price cap") },
                    )
                }
            }
        }
        s.savedAt?.let { OfflineNote(it, onRetry = { store.refresh() }, modifier = Modifier.padding(top = 6.dp), extra = "Ticks still work. Adding cards needs a connection.") }
        s.error?.takeIf { data != null }?.let {
            Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(it, color = Lotus.danger, fontSize = 13.sp, modifier = Modifier.weight(1f))
                TextButton(onClick = { store.refresh() }) { Text("Retry") }
            }
        }

        PullToRefreshBox(
            isRefreshing = s.refreshing, onRefresh = { store.refresh(pullToRefresh = true) },
            modifier = Modifier.fillMaxSize().padding(top = 4.dp),
        ) {
            when {
                data == null && s.error != null -> ErrorRetry(s.error ?: "", onRetry = { store.refresh() })
                data == null -> Loading()
                data.decks.isEmpty() -> Empty("No decks yet. Make one in the Decks tab and what it needs shows up here.")
                selected.isEmpty() -> Empty("Pick the decks to shop for.", "Pick decks") { pickDecks = true }
                items.isEmpty() && skipped.isNotEmpty() -> Empty(
                    "Every card left costs more than ${shortMoney(opts.maxPrice ?: 0.0)}.", "Show them",
                ) { store.setOptions { it.copy(maxPrice = null) } }
                items.isEmpty() && !opts.basics && data.let { d -> buildShopList(d, selected, opts.copy(basics = true)).isNotEmpty() } -> Empty(
                    "Nothing to buy but basic lands.", "Show them",
                ) { store.setOptions { it.copy(basics = true) } }
                items.isEmpty() -> Empty(
                    if (selected.size == 1) "Nothing to buy. You own every card this deck needs." else "Nothing to buy. You own every card these decks need.",
                )
                else -> LazyColumn(state = listState, modifier = Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 24.dp)) {
                    item(key = "progress") {
                        ProgressCard(progress.foundCards, progress.cards, progress.foundCost, progress.cost, progress.foundCopies, busy) { confirmAdd = true }
                    }
                    groups.forEach { g ->
                        g.label?.let { item(key = "h-${g.key}") { GroupHeader(g, prefs.ticks) } }
                        items(g.items, key = { "${g.key}-${it.cardId}" }) { item ->
                            ShopRow(
                                item, foundOf(item, prefs.ticks),
                                onToggle = { store.toggle(item) },
                                onCount = { countFor = item.cardId },
                                onOpen = { nav.openCard(item.cardId, item.printingId) },
                            )
                        }
                    }
                    if (skipped.isNotEmpty()) item(key = "skipped") {
                        Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 8.dp, top = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                            Text(
                                "${count(skipped.size, "card")} over ${shortMoney(opts.maxPrice ?: 0.0)} left out",
                                color = Lotus.muted, fontSize = 13.sp, modifier = Modifier.weight(1f),
                            )
                            TextButton(onClick = { store.setOptions { it.copy(maxPrice = null) } }) { Text("Show them") }
                        }
                    }
                }
            }
        }
    }

    if (pickDecks && data != null) {
        DeckChooser(data.decks, selected, onChange = store::select, onDismiss = { pickDecks = false })
    }
    if (capDialog) {
        PriceCapDialog(opts.maxPrice, onDismiss = { capDialog = false }) { cap ->
            capDialog = false
            store.setOptions { it.copy(maxPrice = cap) }
        }
    }
    shown.firstOrNull { it.cardId == countFor }?.let { item ->
        FoundCountDialog(item, foundOf(item, prefs.ticks), onDismiss = { countFor = 0 }) { n ->
            countFor = 0
            store.setFound(item.cardId, n)
        }
    }
    if (confirmAdd) {
        val found = shown.filter { foundOf(it, prefs.ticks) > 0 }
        AddFoundDialog(found.size, progress.foundCopies, binders = prefs.sort == ShopSort.BINDER, onDismiss = { confirmAdd = false }) { putIn ->
            confirmAdd = false
            busy = true
            scope.launch {
                val text = try {
                    val r = store.addFound(shown, putIn)
                    buildString {
                        append("Added ${copies(r.added)} to your collection")
                        if (r.putIn > 0) append(" and put ${copies(r.putIn)} in decks")
                        if (r.failed > 0) append(". ${r.failed} couldn't be added")
                    }
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    "Couldn't add them: ${e.userMessage("that didn't work")}"
                }
                busy = false
                snacks.show(text, long = true)
            }
        }
    }
}

private fun count(n: Int, word: String) = if (n == 1) "1 $word" else "$n ${word}s"
private fun copies(n: Int) = if (n == 1) "1 copy" else "$n copies"

/** "Izzet Tempo", "Izzet Tempo and Burn", "Izzet Tempo and 2 more". */
private fun decksLabel(decks: List<ShopDeck>, selected: Set<Int>): String {
    val names = decks.filter { it.id in selected }.map { it.name }
    return when (names.size) {
        0 -> "No decks picked"
        1 -> names[0]
        2 -> "${names[0]} and ${names[1]}"
        else -> "${names[0]} and ${names.size - 1} more"
    }
}

@Composable
private fun CheckItem(label: String, checked: Boolean, onClick: () -> Unit) {
    DropdownMenuItem(
        text = { Text(label) }, onClick = onClick,
        trailingIcon = { if (checked) Icon(Icons.Default.Check, null, tint = Lotus.gold) },
    )
}

@Composable
private fun Empty(message: String, action: String? = null, onAction: () -> Unit = {}) {
    // In a list, so pull-to-refresh still works
    LazyColumn(Modifier.fillMaxSize()) {
        item {
            Column(Modifier.fillParentMaxSize().padding(32.dp), Arrangement.Center, Alignment.CenterHorizontally) {
                Text(message, color = Lotus.muted, fontSize = 15.sp, textAlign = TextAlign.Center)
                action?.let { Button(onClick = onAction, modifier = Modifier.padding(top = 12.dp)) { Text(it) } }
            }
        }
    }
}

@Composable
private fun ProgressCard(found: Int, cards: Int, foundCost: Double, cost: Double, foundCopies: Int, busy: Boolean, onAdd: () -> Unit) {
    Column(
        Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp)
            .clip(RoundedCornerShape(10.dp)).background(Lotus.surface).padding(14.dp),
    ) {
        Row(verticalAlignment = Alignment.Bottom) {
            Text("$found of $cards found", color = Lotus.text, fontSize = 16.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
            Text("${money.format(foundCost)} of ${money.format(cost)}", color = Lotus.text2, fontSize = 13.sp)
        }
        LinearProgressIndicator(
            progress = { if (cards == 0) 0f else found.toFloat() / cards }, color = Lotus.gold, trackColor = Lotus.surface2,
            modifier = Modifier.fillMaxWidth().padding(top = 8.dp).height(4.dp).clip(RoundedCornerShape(2.dp)),
            drawStopIndicator = {},
        )
        if (foundCopies > 0) {
            Button(onClick = onAdd, enabled = !busy, modifier = Modifier.fillMaxWidth().padding(top = 12.dp)) {
                Text(if (busy) "Adding…" else "Add found cards to my collection")
            }
        } else {
            Text("Tick cards off as you find them.", color = Lotus.muted, fontSize = 12.sp, modifier = Modifier.padding(top = 8.dp))
        }
    }
}

@Composable
private fun GroupHeader(g: ShopGroup, ticks: Map<Int, Int>) {
    val done = g.items.count { foundOf(it, ticks) >= it.need }
    Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 16.dp, bottom = 4.dp), verticalAlignment = Alignment.Bottom) {
        Text(g.label.orEmpty(), color = Lotus.text2, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
        Text(
            "$done/${g.items.size} · ${money.format(g.cost)}",
            color = if (done == g.items.size) Lotus.success else Lotus.muted, fontSize = 12.sp, modifier = Modifier.padding(start = 8.dp),
        )
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun ShopRow(item: ShopItem, found: Int, onToggle: () -> Unit, onCount: () -> Unit, onOpen: () -> Unit) {
    val done = found >= item.need
    Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min).clickable(onClick = onOpen).padding(end = 16.dp), verticalAlignment = Alignment.CenterVertically) {
        // The tick, the row's full height: tap for all copies, hold to count them
        Box(
            Modifier.width(56.dp).fillMaxHeight().combinedClickable(onClick = onToggle, onLongClick = onCount, onLongClickLabel = "Count copies found"),
            Alignment.Center,
        ) {
            Box(
                Modifier.size(26.dp).clip(CircleShape)
                    .background(if (done) Lotus.gold else Color.Transparent)
                    .border(2.dp, if (done || found > 0) Lotus.gold else Lotus.muted, CircleShape),
                Alignment.Center,
            ) {
                when {
                    done -> Icon(Icons.Default.Check, "Found", tint = Color.Black, modifier = Modifier.size(18.dp))
                    found > 0 -> Text("$found", color = Lotus.gold, fontSize = 12.sp, fontWeight = FontWeight.Bold)
                }
            }
        }
        Row(Modifier.weight(1f).alpha(if (done) 0.45f else 1f).padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            CardImage(item.imageUrl, "", Modifier.width(34.dp).aspectRatio(CARD_ASPECT), corner = 3)
            Column(Modifier.weight(1f).padding(start = 10.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("${item.need}×", color = Lotus.gold, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(end = 6.dp))
                    Text(
                        item.name, color = Lotus.text, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis,
                        textDecoration = if (done) TextDecoration.LineThrough else null,
                    )
                }
                Text(
                    listOfNotNull(
                        item.setCode.takeIf { it.isNotBlank() }?.let { set ->
                            set.uppercase() + (item.collectorNumber.takeIf { it.isNotBlank() }?.let { " #$it" } ?: "")
                        },
                        item.listedSet?.let { "deck has ${it.uppercase()}" },
                        "found $found of ${item.need}".takeIf { found in 1 until item.need },
                        "have ${item.card.owned}".takeIf { item.card.owned > 0 },
                    ).joinToString(" · "),
                    color = Lotus.muted, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis,
                )
                Text(
                    item.decks.joinToString(", ") { d -> d.name + (if (d.quantity > 1) " ×${d.quantity}" else "") + (if (d.maybeOnly) " (maybe)" else "") },
                    color = Lotus.text2, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis,
                )
            }
            Column(horizontalAlignment = Alignment.End, modifier = Modifier.padding(start = 10.dp)) {
                Text(item.price?.let(money::format) ?: "—", color = Lotus.text, fontSize = 14.sp, fontWeight = FontWeight.Medium)
                if (item.need > 1 && item.price != null) Text(money.format(item.cost), color = Lotus.muted, fontSize = 12.sp)
                // A much cheaper printing exists
                item.card.cheapest?.takeIf { c -> item.price != null && c < item.price * 0.8 }?.let {
                    Text("from ${money.format(it)}", color = Lotus.success, fontSize = 11.sp)
                }
            }
        }
    }
    HorizontalDivider(color = Lotus.border, modifier = Modifier.padding(start = 56.dp, end = 16.dp))
}

/** Pick decks to shop for: what each still needs, with quick picks. Changes apply at once. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun DeckChooser(decks: List<ShopDeck>, selected: Set<Int>, onChange: (Set<Int>) -> Unit, onDismiss: () -> Unit) {
    val deckStore = appDeps().decks
    LaunchedEffect(Unit) { deckStore.loadListIfNeeded() }
    val list by deckStore.list.collectAsStateWithLifecycle()
    val own = list.ownership
    val isCube = { d: ShopDeck -> d.format?.contains("cube", ignoreCase = true) == true }
    val ordered = remember(decks) { decks.filterNot(isCube) + decks.filter(isCube) }

    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true), containerColor = Lotus.surface) {
        Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp)) {
            Text("Shop for", color = Lotus.text, fontSize = 19.sp, fontWeight = FontWeight.SemiBold)
            LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.padding(top = 8.dp)) {
                item { FilterChip(selected = false, onClick = { onChange(decks.filterNot(isCube).map { it.id }.toSet()) }, label = { Text("All decks") }) }
                if (own.isNotEmpty()) item {
                    FilterChip(
                        selected = false, label = { Text("Only incomplete") },
                        onClick = { onChange(decks.filter { (own[it.id]?.missingCopies ?: 0) > 0 }.map { it.id }.toSet()) },
                    )
                }
                item { FilterChip(selected = false, onClick = { onChange(emptySet()) }, label = { Text("None") }) }
            }
            LazyColumn(Modifier.fillMaxWidth().heightIn(max = 460.dp).padding(top = 6.dp, bottom = 16.dp)) {
                items(ordered, key = { it.id }) { d ->
                    val on = d.id in selected
                    if (isCube(d) && d == ordered.firstOrNull(isCube)) {
                        Text("Cubes", color = Lotus.text2, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(top = 12.dp, bottom = 2.dp))
                    }
                    Row(
                        Modifier.fillMaxWidth().clip(RoundedCornerShape(8.dp)).clickable { onChange(if (on) selected - d.id else selected + d.id) }.padding(vertical = 4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Checkbox(checked = on, onCheckedChange = null, colors = CheckboxDefaults.colors(checkedColor = Lotus.gold, checkmarkColor = Color.Black), modifier = Modifier.padding(horizontal = 8.dp))
                        Column(Modifier.weight(1f)) {
                            Text(d.name, color = Lotus.text, fontSize = 15.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            formatLabel(d.format)?.takeUnless { isCube(d) }?.let { Text(it, color = Lotus.muted, fontSize = 12.sp) }
                        }
                        NeedLabel(own[d.id])
                    }
                }
            }
        }
    }
}

@Composable
private fun NeedLabel(own: DeckOwnership?) {
    own ?: return
    val (text, color) = when {
        own.cards == 0 -> return
        own.missingCopies == 0 -> "Nothing to buy" to Lotus.success
        else -> buildString {
            append("${own.missingCopies} to buy")
            if (own.cost > 0) append(" · ${shortMoney(own.cost)}")
        } to Lotus.gold
    }
    Text(text, color = color, fontSize = 12.sp, modifier = Modifier.padding(start = 8.dp))
}

private val CAPS = listOf(1.0, 2.0, 5.0, 10.0, 20.0)

@Composable
private fun PriceCapDialog(current: Double?, onDismiss: () -> Unit, onPick: (Double?) -> Unit) {
    var text by rememberSaveable { mutableStateOf(current?.let { if (it % 1.0 == 0.0) it.toInt().toString() else it.toString() }.orEmpty()) }
    AlertDialog(
        onDismissRequest = onDismiss, containerColor = Lotus.surface,
        title = { Text("Skip cards over…") },
        text = {
            Column {
                Text("Cards that cost more than this at their cheapest printing are left off, say to proxy them.", color = Lotus.text2, fontSize = 13.sp)
                LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.padding(top = 12.dp)) {
                    items(CAPS) { c -> FilterChip(selected = current == c, onClick = { onPick(c) }, label = { Text(shortMoney(c)) }) }
                }
                OutlinedTextField(
                    value = text, onValueChange = { v -> text = v.filter { it.isDigit() || it == '.' } }, singleLine = true,
                    label = { Text("Or any amount") }, prefix = { Text("$") },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                    modifier = Modifier.fillMaxWidth().padding(top = 12.dp),
                )
            }
        },
        confirmButton = {
            TextButton(onClick = { onPick(text.toDoubleOrNull()?.takeIf { it > 0 }) }) { Text("Set") }
        },
        dismissButton = {
            TextButton(onClick = { onPick(null) }) { Text("No cap") }
        },
    )
}

@Composable
private fun FoundCountDialog(item: ShopItem, found: Int, onDismiss: () -> Unit, onSet: (Int) -> Unit) {
    var n by rememberSaveable { mutableIntStateOf(found) }
    AlertDialog(
        onDismissRequest = onDismiss, containerColor = Lotus.surface,
        title = { Text(item.name, maxLines = 2, overflow = TextOverflow.Ellipsis) },
        text = {
            Column {
                Text("How many of the ${item.need} have you found?", color = Lotus.text2, fontSize = 14.sp)
                Box(Modifier.fillMaxWidth().padding(top = 14.dp), Alignment.Center) {
                    Stepper(n, { n = it }, removable = false, min = 0, max = item.need)
                }
            }
        },
        confirmButton = { TextButton(onClick = { onSet(n) }) { Text("Done") } },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
    )
}

@Composable
private fun AddFoundDialog(cards: Int, copyCount: Int, binders: Boolean, onDismiss: () -> Unit, onConfirm: (putInDecks: Boolean) -> Unit) {
    var putIn by rememberSaveable { mutableStateOf(true) }
    AlertDialog(
        onDismissRequest = onDismiss, containerColor = Lotus.surface,
        title = { Text("Add found cards to your collection?") },
        text = {
            Column {
                Text(
                    "${count(cards, "card")}, ${copies(copyCount)} in all, each in the printing " +
                        (if (binders) "from the binder it's listed under" else "your decks list") +
                        ". You can change printings later from the card.",
                    color = Lotus.text2, fontSize = 14.sp,
                )
                Row(
                    Modifier.fillMaxWidth().padding(top = 14.dp).clip(RoundedCornerShape(8.dp)).clickable { putIn = !putIn }.padding(vertical = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(Modifier.weight(1f)) {
                        Text("Put them in the decks", color = Lotus.text, fontSize = 15.sp)
                        Text("Into the decks that want them, oldest deck first.", color = Lotus.muted, fontSize = 12.sp)
                    }
                    Switch(
                        checked = putIn, onCheckedChange = { putIn = it },
                        colors = SwitchDefaults.colors(checkedTrackColor = Lotus.gold, checkedThumbColor = Color.Black),
                    )
                }
            }
        },
        confirmButton = { TextButton(onClick = { onConfirm(putIn) }) { Text("Add") } },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
    )
}
