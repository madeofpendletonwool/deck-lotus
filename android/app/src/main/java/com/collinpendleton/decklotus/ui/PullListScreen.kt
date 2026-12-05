package com.collinpendleton.decklotus.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Check
import androidx.compose.material3.Button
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
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.collinpendleton.decklotus.data.Change
import com.collinpendleton.decklotus.data.OfflineCache
import com.collinpendleton.decklotus.data.PullGroup
import com.collinpendleton.decklotus.data.PullLine
import com.collinpendleton.decklotus.data.PullList
import com.collinpendleton.decklotus.data.PullMissing
import com.collinpendleton.decklotus.data.isOffline
import com.collinpendleton.decklotus.data.pullDetails
import com.collinpendleton.decklotus.data.pullProgress
import com.collinpendleton.decklotus.data.reconcilePullTicks
import com.collinpendleton.decklotus.data.userMessage
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

/**
 * A deck's pull list: the copies of yours it holds and where each one is, by storage location,
 * then set and number, to tick off as you pull them. "Put away" is the reverse, for taking a deck
 * apart. Ticks are kept on the phone per deck.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PullListScreen(route: Route.PullList) {
    val deps = appDeps()
    val nav = nav
    val snacks = LocalSnacks.current
    val scope = rememberCoroutineScope()
    var putAway by rememberSaveable { mutableStateOf(false) }
    var list by remember { mutableStateOf<PullList?>(null) }
    var savedAt by remember { mutableStateOf<Long?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var loading by remember { mutableStateOf(true) }
    var refreshing by remember { mutableStateOf(false) }
    var attempt by remember { mutableIntStateOf(0) }
    var ticks by remember(putAway) { mutableStateOf(deps.pullTicks.get(route.deckId, putAway)) }

    fun setTicks(t: Set<String>) {
        ticks = t
        deps.pullTicks.set(route.deckId, putAway, t)
    }

    LaunchedEffect(putAway, attempt) {
        loading = true
        error = null
        try {
            val l = deps.api.pullList(route.deckId, putAway)
            list = l
            savedAt = null
            if (!putAway) deps.cache.save(OfflineCache.pull(route.deckId), PullList.serializer(), l)
            setTicks(reconcilePullTicks(ticks, l))
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            val saved = if (e.isOffline && !putAway) deps.cache.load(OfflineCache.pull(route.deckId), PullList.serializer()) else null
            if (saved != null) {
                list = saved.value
                savedAt = saved.at
            } else {
                error = e.userMessage("Couldn't load the list")
            }
        }
        loading = false
        refreshing = false
    }
    // Copies put in or taken out of the deck change the list
    LaunchedEffect(Unit) {
        deps.changes.events.collect { c ->
            if ((c is Change.Deck && (c.deckId == null || c.deckId == route.deckId)) || (c is Change.Collection && c.cards == null)) attempt++
        }
    }

    val l = list
    Column(Modifier.fillMaxSize().background(Lotus.bg)) {
        TopBar(if (putAway) "Put away" else "Pull list", subtitle = route.deckName, onBack = nav::back)
        // Put away only means something once copies have places to go back to
        if (l != null && (!l.unsorted || putAway)) {
            LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp), contentPadding = PaddingValues(horizontal = 16.dp), modifier = Modifier.padding(bottom = 4.dp)) {
                item { FilterChip(selected = !putAway, onClick = { if (putAway) { putAway = false; list = null } }, label = { Text("Pull") }) }
                item { FilterChip(selected = putAway, onClick = { if (!putAway) { putAway = true; list = null } }, label = { Text("Put away") }) }
            }
        }
        savedAt?.let { OfflineNote(it, onRetry = { attempt++ }) }
        when {
            l == null && loading -> Loading()
            l == null -> ErrorRetry(error ?: "Couldn't load the list", onRetry = { attempt++ })
            else -> PullToRefreshBox(isRefreshing = refreshing, onRefresh = { refreshing = true; attempt++ }, modifier = Modifier.fillMaxSize()) {
                PullBody(
                    l, ticks, putAway,
                    onToggle = { line -> setTicks(if (line.key in ticks) ticks - line.key else ticks + line.key) },
                    onClear = { setTicks(emptySet()) },
                    onOpen = { id, name -> nav.openCard(id, name = name) },
                    onPutIn = {
                        scope.launch {
                            val text = try {
                                val n = deps.decks.claimFree(route.deckId)
                                if (n > 0) "Put ${if (n == 1) "1 copy" else "$n copies"} in the deck" else "No free copies to put in"
                            } catch (e: CancellationException) {
                                throw e
                            } catch (e: Exception) {
                                e.userMessage("That didn't work")
                            }
                            snacks.show(text)
                        }
                    },
                )
            }
        }
    }
}

@Composable
private fun PullBody(
    list: PullList, ticks: Set<String>, putAway: Boolean,
    onToggle: (PullLine) -> Unit, onClear: () -> Unit, onOpen: (Int, String) -> Unit, onPutIn: () -> Unit,
) {
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 24.dp)) {
        item(key = "summary") { Summary(list, ticks, putAway, onClear) }
        if (list.groups.isEmpty()) item(key = "empty") {
            Column(Modifier.fillMaxWidth().padding(32.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                Text(
                    "This deck doesn't hold any of your copies yet.",
                    color = Lotus.muted, fontSize = 15.sp, textAlign = TextAlign.Center,
                )
                if (!putAway && list.missing.any { it.short > 0 }) {
                    Text(
                        "Copies of yours that no deck is using can go in first.",
                        color = Lotus.muted, fontSize = 13.sp, textAlign = TextAlign.Center, modifier = Modifier.padding(top = 6.dp),
                    )
                    Button(onClick = onPutIn, modifier = Modifier.padding(top = 12.dp)) { Text("Put in free copies") }
                }
            }
        }
        list.groups.forEachIndexed { i, g ->
            item(key = "g-$i") { GroupHeader(g, list, putAway) }
            items(g.lines, key = { "l-${it.key}" }) { line ->
                PullRow(line, done = line.key in ticks, putAway, onToggle = { onToggle(line) }, onOpen = { onOpen(line.cardId, line.name) })
            }
        }
        if (!putAway && list.missing.isNotEmpty()) {
            item(key = "missing-h") {
                Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 20.dp, bottom = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text("Not from your collection", color = Lotus.text, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
                    Text("${list.totals.short + list.totals.proxies}", color = Lotus.muted, fontSize = 13.sp)
                }
            }
            items(list.missing, key = { "m-${it.cardId}-${it.board}" }) { m -> MissingLine(m) { onOpen(m.cardId, m.name) } }
        }
    }
}

@Composable
private fun Summary(list: PullList, ticks: Set<String>, putAway: Boolean, onClear: () -> Unit) {
    val (done, all) = pullProgress(list, ticks)
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp).clip(RoundedCornerShape(10.dp)).background(Lotus.surface).padding(start = 14.dp, end = 14.dp, top = 4.dp, bottom = 14.dp)) {
        // Fixed height, so "Clear ticks" appearing doesn't move the rows under your finger
        Row(Modifier.heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
            val verb = if (putAway) "put away" else "pulled"
            Text(
                when {
                    all == 0 -> "Nothing to ${if (putAway) "put away" else "pull"}"
                    done == all -> "All $all $verb"
                    else -> "$done of $all $verb"
                },
                color = if (all > 0 && done == all) Lotus.success else Lotus.text, fontSize = 15.sp, fontWeight = FontWeight.Medium,
                modifier = Modifier.weight(1f),
            )
            if (ticks.isNotEmpty()) TextButton(onClick = onClear) { Text("Clear ticks") }
        }
        if (all > 0) LinearProgressIndicator(
            progress = { done.toFloat() / all },
            color = if (done == all) Lotus.success else Lotus.gold, trackColor = Lotus.surface2, drawStopIndicator = {},
            modifier = Modifier.fillMaxWidth().padding(bottom = 8.dp).height(6.dp).clip(RoundedCornerShape(3.dp)),
        )
        val t = list.totals
        Text(
            if (putAway) {
                "${copies(t.copies)} to put back" + (if (t.homeless > 0) ", ${t.homeless} with no place yet" else "")
            } else {
                listOfNotNull(
                    "${t.copies} of ${t.listed} cards from your collection",
                    t.proxies.takeIf { it > 0 }?.let { "$it proxied" },
                    t.short.takeIf { it > 0 }?.let { "$it missing" },
                ).joinToString(" · ")
            },
            color = Lotus.text2, fontSize = 13.sp,
        )
        if (list.unsorted && list.groups.isNotEmpty()) {
            Text(
                "Sorted by set and number. Storage locations, if you use them, are set up on the web.",
                color = Lotus.muted, fontSize = 11.sp, lineHeight = 15.sp, modifier = Modifier.padding(top = 4.dp),
            )
        }
    }
}

private fun copies(n: Int) = if (n == 1) "1 copy" else "$n copies"

@Composable
private fun GroupHeader(g: PullGroup, list: PullList, putAway: Boolean) {
    val loc = g.location
    val (title, hint) = when {
        list.unsorted && !putAway -> "Your collection" to null
        loc == null && putAway -> "No place yet" to "nothing like these is stored anywhere"
        loc == null -> "Not put away anywhere" to null
        !putAway && loc.deckId == list.deck.id -> loc.label to "already in this deck's box"
        putAway && g.lines.any { it.suggested } -> loc.label to "includes suggestions"
        else -> loc.label to kindLabel(loc.kind)
    }
    Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 16.dp, bottom = 4.dp), verticalAlignment = Alignment.Bottom) {
        Column(Modifier.weight(1f)) {
            Text(title, color = Lotus.gold, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
            hint?.let { Text(it, color = Lotus.muted, fontSize = 12.sp) }
        }
        Text("${g.copies}", color = Lotus.muted, fontSize = 13.sp)
    }
}

private fun kindLabel(kind: String) = when (kind) {
    "binder" -> "binder"
    "box" -> "box"
    "deck_box" -> "deck box"
    else -> null
}

@Composable
private fun PullRow(line: PullLine, done: Boolean, putAway: Boolean, onToggle: () -> Unit, onOpen: () -> Unit) {
    Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min).clickable(onClick = onOpen).padding(end = 16.dp), verticalAlignment = Alignment.CenterVertically) {
        // The tick, the row's full height
        Box(Modifier.width(56.dp).fillMaxHeight().clickable(onClick = onToggle, onClickLabel = if (done) "Untick" else "Tick off"), Alignment.Center) {
            Box(
                Modifier.size(26.dp).clip(CircleShape)
                    .background(if (done) Lotus.gold else Color.Transparent)
                    .border(2.dp, if (done) Lotus.gold else Lotus.muted, CircleShape),
                Alignment.Center,
            ) {
                if (done) Icon(Icons.Default.Check, "Done", tint = Color.Black, modifier = Modifier.size(18.dp))
            }
        }
        Row(Modifier.weight(1f).alpha(if (done) 0.45f else 1f).padding(vertical = 7.dp), verticalAlignment = Alignment.CenterVertically) {
            CardImage(line.imageUrl, "", Modifier.width(34.dp).aspectRatio(CARD_ASPECT), corner = 3)
            Column(Modifier.weight(1f).padding(start = 10.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("${line.quantity}×", color = Lotus.gold, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(end = 6.dp))
                    Text(
                        line.name, color = Lotus.text, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis,
                        textDecoration = if (done) TextDecoration.LineThrough else null,
                    )
                }
                val notes = listOfNotNull(
                    pullDetails(line).joinToString(" · ").takeIf { it.isNotEmpty() },
                    line.listed?.let { "deck lists ${it.setCode.uppercase()} #${it.number ?: "?"}" },
                    line.from?.takeIf { putAway && it.id != line.locationId }?.let { "from ${it.label}" },
                )
                if (notes.isNotEmpty()) Text(notes.joinToString(" · "), color = Lotus.muted, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            Column(horizontalAlignment = Alignment.End, modifier = Modifier.padding(start = 8.dp)) {
                Text(line.setCode.uppercase(), color = Lotus.text, fontSize = 13.sp, fontWeight = FontWeight.Medium)
                Text("#${line.number ?: "?"}", color = Lotus.muted, fontSize = 12.sp)
            }
        }
    }
    HorizontalDivider(color = Lotus.border, modifier = Modifier.padding(start = 56.dp, end = 16.dp))
}

@Composable
private fun MissingLine(m: PullMissing, onOpen: () -> Unit) {
    Row(Modifier.fillMaxWidth().clickable(onClick = onOpen).padding(start = 16.dp, end = 16.dp, top = 7.dp, bottom = 7.dp), verticalAlignment = Alignment.CenterVertically) {
        Text("${m.short + m.proxies}×", color = Lotus.muted, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.width(40.dp))
        Column(Modifier.weight(1f)) {
            Text(m.name, color = Lotus.text2, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(
                listOfNotNull(
                    m.proxies.takeIf { it > 0 }?.let { "$it proxied" },
                    m.short.takeIf { it > 0 }?.let { "$it missing" },
                    "sideboard".takeIf { m.board == "sideboard" },
                ).joinToString(" · "),
                color = if (m.short > 0) Lotus.danger else Lotus.muted, fontSize = 12.sp,
            )
        }
        m.setCode?.let { Text("${it.uppercase()} #${m.number ?: "?"}", color = Lotus.muted, fontSize = 12.sp) }
    }
}
