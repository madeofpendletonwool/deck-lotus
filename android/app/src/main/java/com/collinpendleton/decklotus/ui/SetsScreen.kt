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
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Clear
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Share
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
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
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
import com.collinpendleton.decklotus.data.Change
import com.collinpendleton.decklotus.data.SetCompletion
import com.collinpendleton.decklotus.data.SetOptions
import com.collinpendleton.decklotus.data.SetProgress
import com.collinpendleton.decklotus.data.SetSlot
import com.collinpendleton.decklotus.data.SetSort
import com.collinpendleton.decklotus.data.SetsCompletion
import com.collinpendleton.decklotus.data.SlotFilter
import com.collinpendleton.decklotus.data.filterSets
import com.collinpendleton.decklotus.data.missingText
import com.collinpendleton.decklotus.data.userMessage
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.json.Json

private val setJson = Json { ignoreUnknownKeys = true }

/** How sets are counted, kept on the phone. */
@Composable
private fun rememberSetOptions(): Pair<SetOptions, (SetOptions) -> Unit> {
    val prefs = LocalContext.current.getSharedPreferences("sets", android.content.Context.MODE_PRIVATE)
    var options by remember {
        mutableStateOf(prefs.getString("options", null)?.let { runCatching { setJson.decodeFromString<SetOptions>(it) }.getOrNull() } ?: SetOptions())
    }
    return options to { o: SetOptions ->
        options = o
        prefs.edit().putString("options", setJson.encodeToString(o)).apply()
    }
}

@Composable
private fun SetMenu(options: SetOptions, onOptions: (SetOptions) -> Unit, extra: @Composable (close: () -> Unit) -> Unit = {}) {
    var open by remember { mutableStateOf(false) }
    Box {
        IconButton(onClick = { open = true }) { Icon(Icons.Default.MoreVert, "Counting options", tint = Lotus.text) }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }, containerColor = Lotus.surface2) {
            extra { open = false }
            DropdownMenuItem(
                text = { Text("Any printing counts") },
                leadingIcon = { Checkbox(options.anyPrinting, null, colors = CheckboxDefaults.colors(checkedColor = Lotus.gold, checkmarkColor = Color.Black)) },
                onClick = { onOptions(options.copy(anyPrinting = !options.anyPrinting)) },
            )
            DropdownMenuItem(
                text = { Text("Count variants and promos") },
                leadingIcon = { Checkbox(options.variants, null, colors = CheckboxDefaults.colors(checkedColor = Lotus.gold, checkmarkColor = Color.Black)) },
                onClick = { onOptions(options.copy(variants = !options.variants)) },
            )
        }
    }
}

/** Every set you own a card from, with how much of it you have. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SetsScreen() {
    val deps = appDeps()
    val nav = nav
    val (options, setOptions) = rememberSetOptions()
    var data by remember { mutableStateOf<SetsCompletion?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var loading by remember { mutableStateOf(true) }
    var attempt by remember { mutableIntStateOf(0) }
    var query by rememberSaveable { mutableStateOf("") }
    var sort by rememberSaveable { mutableStateOf(SetSort.NEWEST) }
    var all by rememberSaveable { mutableStateOf(false) }

    LaunchedEffect(options, attempt) {
        loading = true
        error = null
        try {
            data = deps.api.setsCompletion(options)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            error = e.userMessage("Couldn't load your sets")
        }
        loading = false
    }
    LaunchedEffect(Unit) { deps.changes.events.collect { if (it is Change.Collection) attempt++ } }

    val shown = remember(data, query, sort, all) { filterSets(data?.sets.orEmpty(), query, sort, all) }
    Column(Modifier.fillMaxSize().background(Lotus.bg)) {
        TopBar(
            "Sets",
            subtitle = data?.let { d -> val owned = filterSets(d.sets, "", sort, false).size; if (owned == 1) "1 set with your cards" else "$owned sets with your cards" },
            onBack = nav::back,
            actions = { SetMenu(options, setOptions) },
        )
        OutlinedTextField(
            value = query, onValueChange = { query = it }, singleLine = true,
            placeholder = { Text("Find a set") },
            leadingIcon = { Icon(Icons.Default.Search, null) },
            trailingIcon = { if (query.isNotEmpty()) IconButton(onClick = { query = "" }) { Icon(Icons.Default.Clear, "Clear search") } },
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
        )
        LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp), contentPadding = PaddingValues(horizontal = 16.dp), modifier = Modifier.padding(top = 8.dp, bottom = 4.dp)) {
            items(SetSort.entries) { o -> FilterChip(selected = sort == o, onClick = { sort = o }, label = { Text(o.label) }) }
            item { FilterChip(selected = all, onClick = { all = !all }, label = { Text("Every set") }) }
        }
        val d = data
        when {
            d == null && loading -> Loading()
            d == null -> ErrorRetry(error ?: "Couldn't load your sets", onRetry = { attempt++ })
            else -> PullToRefreshBox(isRefreshing = loading, onRefresh = { attempt++ }, modifier = Modifier.fillMaxSize()) {
                LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 16.dp)) {
                    error?.let { item { Text(it, color = Lotus.danger, fontSize = 13.sp, modifier = Modifier.padding(horizontal = 16.dp, vertical = 6.dp)) } }
                    if (shown.isEmpty()) item {
                        Text(
                            when {
                                query.isNotBlank() -> "No set matches \"${query.trim()}\"."
                                else -> "No sets yet. Cards you add show up here by set."
                            },
                            color = Lotus.muted, fontSize = 15.sp, textAlign = TextAlign.Center,
                            modifier = Modifier.fillMaxWidth().padding(32.dp),
                        )
                    }
                    items(shown, key = { it.code }) { s -> SetRow(s, showValue = sort == SetSort.VALUE) { nav.push(Route.SetDetail(s.code, s.name)) } }
                    if (!options.variants) item {
                        Text(
                            "Only each set's main run is counted. For The List, promos and showcase cards, turn on \"Count variants and promos\" in the menu.",
                            color = Lotus.muted, fontSize = 12.sp, modifier = Modifier.padding(horizontal = 16.dp, vertical = 12.dp),
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun SetRow(s: SetProgress, showValue: Boolean, onClick: () -> Unit) {
    Column(Modifier.fillMaxWidth().clickable(onClick = onClick).padding(horizontal = 16.dp, vertical = 10.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                s.code.uppercase(), color = Lotus.text2, fontSize = 11.sp, fontWeight = FontWeight.Bold,
                modifier = Modifier.width(52.dp).clip(RoundedCornerShape(4.dp)).background(Lotus.surface2).padding(vertical = 3.dp),
                textAlign = TextAlign.Center, maxLines = 1,
            )
            Column(Modifier.weight(1f).padding(start = 12.dp)) {
                Text(s.name, color = Lotus.text, fontSize = 15.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(
                    listOfNotNull(s.releaseDate?.take(4), "${s.copies} yours".takeIf { s.copies > 0 }).joinToString(" · "),
                    color = Lotus.muted, fontSize = 12.sp,
                )
            }
            Column(horizontalAlignment = Alignment.End, modifier = Modifier.padding(start = 8.dp)) {
                Text("${s.owned}/${s.total}", color = Lotus.text, fontSize = 14.sp, fontWeight = FontWeight.Medium)
                if (s.value > 0) Text(shortMoney(s.value), color = if (showValue) Lotus.gold else Lotus.muted, fontSize = 12.sp)
            }
        }
        val p = if (s.total > 0) s.owned.toFloat() / s.total else 0f
        LinearProgressIndicator(
            progress = { p }, color = if (p >= 1f) Lotus.success else Lotus.gold, trackColor = Lotus.surface2, drawStopIndicator = {},
            modifier = Modifier.fillMaxWidth().padding(start = 64.dp, top = 6.dp).height(3.dp).clip(RoundedCornerShape(2.dp)),
        )
    }
}

/** One set as a grid of its cards: yours in full colour, the rest dimmed. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SetDetailScreen(route: Route.SetDetail) {
    val deps = appDeps()
    val nav = nav
    val context = LocalContext.current
    val (options, setOptions) = rememberSetOptions()
    var data by remember { mutableStateOf<SetCompletion?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var loading by remember { mutableStateOf(true) }
    var attempt by remember { mutableIntStateOf(0) }
    var filter by rememberSaveable { mutableStateOf(SlotFilter.ALL) }

    LaunchedEffect(options, attempt) {
        loading = true
        error = null
        try {
            data = deps.api.setCompletion(route.code, options)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            error = e.userMessage("Couldn't load that set")
        }
        loading = false
    }
    LaunchedEffect(Unit) { deps.changes.events.collect { if (it is Change.Collection) attempt++ } }

    val d = data
    Column(Modifier.fillMaxSize().background(Lotus.bg)) {
        TopBar(
            d?.set?.name ?: route.name,
            subtitle = listOfNotNull(route.code.uppercase(), d?.set?.releaseDate?.take(4)).joinToString(" · "),
            onBack = nav::back,
            actions = {
                SetMenu(options, setOptions) { close ->
                    if (d != null && d.summary.missing > 0) DropdownMenuItem(
                        text = { Text("Share missing cards") },
                        leadingIcon = { Icon(Icons.Default.Share, null) },
                        onClick = {
                            close()
                            val send = Intent(Intent.ACTION_SEND).setType("text/plain")
                                .putExtra(Intent.EXTRA_SUBJECT, "Missing from ${d.set.name}")
                                .putExtra(Intent.EXTRA_TEXT, missingText(d))
                            context.startActivity(Intent.createChooser(send, "Share the missing cards"))
                        },
                    )
                    if (d != null && d.summary.missing > 0) HorizontalDivider(color = Lotus.border)
                }
            },
        )
        when {
            d == null && loading -> Loading()
            d == null -> ErrorRetry(error ?: "Couldn't load that set", onRetry = { attempt++ })
            else -> {
                val slots = remember(d, filter) {
                    when (filter) {
                        SlotFilter.ALL -> d.slots
                        SlotFilter.OWNED -> d.slots.filter { it.owned }
                        SlotFilter.MISSING -> d.slots.filterNot { it.owned }
                    }
                }
                PullToRefreshBox(isRefreshing = loading, onRefresh = { attempt++ }, modifier = Modifier.fillMaxSize()) {
                    LazyVerticalGrid(
                        columns = GridCells.Adaptive(minSize = 104.dp),
                        contentPadding = PaddingValues(start = 12.dp, end = 12.dp, bottom = 16.dp),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                        modifier = Modifier.fillMaxSize(),
                    ) {
                        item(key = "summary", span = { GridItemSpan(maxLineSpan) }) { SetSummaryCard(d) }
                        item(key = "filters", span = { GridItemSpan(maxLineSpan) }) {
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.padding(horizontal = 4.dp)) {
                                SlotFilter.entries.forEach { f ->
                                    val n = when (f) { SlotFilter.ALL -> d.summary.total; SlotFilter.OWNED -> d.summary.owned; SlotFilter.MISSING -> d.summary.missing }
                                    FilterChip(selected = filter == f, onClick = { filter = f }, label = { Text("${f.label} $n") })
                                }
                            }
                        }
                        if (slots.isEmpty()) item(key = "none", span = { GridItemSpan(maxLineSpan) }) {
                            Text(
                                if (filter == SlotFilter.MISSING) "You have the whole set." else "None of this set yet.",
                                color = Lotus.muted, fontSize = 15.sp, textAlign = TextAlign.Center, modifier = Modifier.padding(32.dp),
                            )
                        }
                        items(slots, key = { "${it.number}-${it.printingId}" }) { s -> SlotTile(s) { nav.openCard(s.cardId, s.printingId, s.name.orEmpty()) } }
                    }
                }
            }
        }
    }
}

@Composable
private fun SetSummaryCard(d: SetCompletion) {
    val s = d.summary
    Column(Modifier.fillMaxWidth().padding(horizontal = 4.dp, vertical = 4.dp).clip(RoundedCornerShape(10.dp)).background(Lotus.surface).padding(14.dp)) {
        Text(
            if (s.total > 0 && s.owned == s.total) "You have every card" else "${s.owned} of ${s.total} cards",
            color = Lotus.text, fontSize = 15.sp, fontWeight = FontWeight.Medium,
        )
        val p = if (s.total > 0) s.owned.toFloat() / s.total else 0f
        LinearProgressIndicator(
            progress = { p }, color = if (p >= 1f) Lotus.success else Lotus.gold, trackColor = Lotus.surface2, drawStopIndicator = {},
            modifier = Modifier.fillMaxWidth().padding(vertical = 8.dp).height(6.dp).clip(RoundedCornerShape(3.dp)),
        )
        val parts = listOfNotNull(
            s.value.takeIf { it > 0 }?.let { "Yours are worth ${money.format(it)}" },
            s.costToComplete.takeIf { s.missing > 0 && it > 0 }?.let { "about ${money.format(it)} to finish" + if (s.unpriced > 0) " (${s.unpriced} unpriced)" else "" },
        )
        if (parts.isNotEmpty()) Text(parts.joinToString(" · "), color = Lotus.text2, fontSize = 13.sp)
    }
}

@Composable
private fun SlotTile(s: SetSlot, onClick: () -> Unit) {
    Column(Modifier.clip(RoundedCornerShape(6.dp)).clickable(onClick = onClick)) {
        Box(Modifier.fillMaxWidth().aspectRatio(CARD_ASPECT)) {
            CardImage(s.imageUrl, s.name.orEmpty(), Modifier.fillMaxSize().alpha(if (s.owned) 1f else 0.35f))
            if (s.copies > 0) Text(
                "×${s.copies}", color = Lotus.text, fontSize = 12.sp, fontWeight = FontWeight.Bold,
                modifier = Modifier.align(Alignment.TopEnd).padding(4.dp).clip(RoundedCornerShape(6.dp))
                    .background(Color(0xD90C0D11)).padding(horizontal = 6.dp, vertical = 2.dp),
            )
        }
        Row(Modifier.padding(top = 3.dp, start = 2.dp, end = 2.dp), verticalAlignment = Alignment.CenterVertically) {
            Text("#${s.number ?: "?"}", color = Lotus.muted, fontSize = 11.sp, modifier = Modifier.weight(1f), maxLines = 1)
            if (!s.owned) Text(s.price?.let(::shortMoney) ?: "—", color = Lotus.text2, fontSize = 11.sp)
        }
    }
}
