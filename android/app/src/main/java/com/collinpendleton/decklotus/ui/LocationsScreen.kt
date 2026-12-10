package com.collinpendleton.decklotus.ui

import androidx.compose.foundation.shape.RoundedCornerShape

import androidx.compose.ui.draw.clip

import androidx.compose.foundation.layout.size

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedTextField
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
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.collinpendleton.decklotus.data.CopyDetails
import com.collinpendleton.decklotus.data.InventoryIndex
import com.collinpendleton.decklotus.data.LocatedCopy
import com.collinpendleton.decklotus.data.StorageLocation
import com.collinpendleton.decklotus.data.copiesIn
import com.collinpendleton.decklotus.data.userMessage
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

/** Binders, boxes and deck boxes, with what's in each. From the Collection menu. */
@Composable
fun LocationsScreen() {
    val deps = appDeps()
    val nav = nav
    val copies = deps.copies
    val state by copies.locations.collectAsStateWithLifecycle()
    val settings by copies.settings.collectAsStateWithLifecycle()
    LaunchedEffect(Unit) { copies.loadLocations() }
    var adding by remember { mutableStateOf(false) }
    var turningOn by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    val r = state.response
    val tracking = settings?.trackLocations ?: r?.settings?.trackLocations ?: false
    val locations = remember(r) { CopyDetails.pickerOrder(r?.locations.orEmpty()) }

    LotusScaffold(
            "Storage locations",
            subtitle = r?.let { resp ->
                val put = resp.locations.sumOf { it.copies }
                if (resp.locations.isEmpty()) null else "$put put away · ${resp.unsorted.copies} not"
            },
            onBack = nav::back, large = true, actions = {
            if (tracking) IconButton(onClick = { adding = true }) { Icon(Icons.Default.Add, "New location", tint = Lotus.text) }
        }) {
        // A reload that failed leaves the last list up: say so
        if (r != null && state.error != null) Text(
            "${state.error}. This list may be out of date.", color = Lotus.muted, fontSize = 12.sp,
            modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp),
        )
        when {
            r == null && state.error != null -> ErrorRetry(state.error!!, onRetry = copies::loadLocations)
            r == null -> Loading()
            !tracking -> Column(Modifier.fillMaxWidth().padding(24.dp)) {
                Text("Keep track of where your cards are", color = Lotus.text, fontSize = 17.sp, fontWeight = FontWeight.SemiBold)
                Text(
                    "Name your binders, boxes and deck boxes, then say where each copy is kept from its card page. " +
                        "A deck's pull list then tells you where to find every card.",
                    color = Lotus.text2, fontSize = 14.sp, modifier = Modifier.padding(top = 8.dp, bottom = 16.dp),
                )
                Button(enabled = !turningOn, onClick = {
                    turningOn = true
                    error = null
                    scope.launch {
                        try {
                            copies.setTracking(locations = true)
                        } catch (e: CancellationException) {
                            throw e
                        } catch (e: Exception) {
                            error = e.userMessage("Couldn't turn that on")
                        }
                        turningOn = false
                    }
                }) { Text("Turn on locations") }
                error?.let { Text(it, color = Lotus.danger, fontSize = 13.sp, modifier = Modifier.padding(top = 8.dp)) }
            }
            else -> PullToRefreshBox(isRefreshing = state.loading, onRefresh = copies::loadLocations, modifier = Modifier.fillMaxSize()) {
                LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 32.dp)) {
                    if (locations.isEmpty()) item(key = "empty") {
                        EmptyState("No locations yet", message = "Add a binder or box, then put copies in it from a card's page.", icon = LotusIcons.Box) {
                            Button(onClick = { adding = true }) { Text("New location") }
                        }
                    }
                    items(locations, key = { it.id }) { l ->
                        LocationRow(
                            l.name, if (l.parentId != null) 1 else 0,
                            listOfNotNull(CopyDetails.kindName(l.kind), l.deckName, counts(l.copies, l.cards, l.value)).joinToString(" · "),
                        ) { nav.push(Route.Location(l.id, l.shownLabel)) }
                    }
                    item(key = "none") {
                        val u = r.unsorted
                        LocationRow("Not put away", 0, counts(u.copies, u.cards, u.value)) { nav.push(Route.Location(0, "Not put away")) }
                    }
                }
            }
        }
    }

    if (adding) {
        LocationDialog("New location", locations, onDismiss = { adding = false }) { name, kind, parentId ->
            adding = false
            scope.launch {
                try {
                    copies.createLocation(name, kind, parentId)
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    error = e.userMessage("Couldn't add that location")
                }
            }
        }
    }
    error?.takeIf { tracking }?.let { msg ->
        val snacks = LocalSnacks.current
        LaunchedEffect(msg) { snacks.show(msg); error = null }
    }
}

private fun counts(copies: Int, cards: Int, value: Double): String =
    if (copies == 0) "Empty" else listOf(if (copies == 1) "1 copy" else "$copies copies", if (cards == 1) "1 card" else "$cards cards", shortMoney(value)).joinToString(" · ")

@Composable
private fun LocationRow(name: String, depth: Int, detail: String, onClick: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().clickable(onClick = onClick).padding(start = 16.dp + 24.dp * depth, end = 8.dp, top = 10.dp, bottom = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(40.dp).clip(RoundedCornerShape(12.dp)).background(if (depth == 0) Lotus.goldSoft else Lotus.surface2), Alignment.Center) {
            Icon(LotusIcons.Box, null, tint = if (depth == 0) Lotus.gold else Lotus.text2, modifier = Modifier.size(20.dp))
        }
        Column(Modifier.weight(1f).padding(start = 14.dp)) {
            Text(name, color = Lotus.text, fontSize = 15.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(detail, color = Lotus.muted, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, null, tint = Lotus.muted)
    }
}

/** The copies in one location (id 0: not put away anywhere), with rename and delete. */
@Composable
fun LocationScreen(route: Route.Location) {
    val deps = appDeps()
    val nav = nav
    val snacks = LocalSnacks.current
    val copies = deps.copies
    val locState by copies.locations.collectAsStateWithLifecycle()
    val location: StorageLocation? = locState.response?.locations?.firstOrNull { it.id == route.id }
    var index by remember { mutableStateOf<InventoryIndex?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var loadTry by remember { mutableIntStateOf(0) }
    var loading by remember { mutableStateOf(false) }
    var menu by remember { mutableStateOf(false) }
    var renaming by remember { mutableStateOf(false) }
    var deleting by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()

    LaunchedEffect(Unit) { if (locState.response == null) copies.loadLocations() }
    // Again whenever copies move (the locations reload then)
    LaunchedEffect(loadTry, locState.response) {
        loading = true
        error = null
        try {
            index = deps.api.inventoryIndex()
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            error = e.userMessage("Couldn't load these cards")
        }
        loading = false
    }
    val known = remember(locState.response) { locState.response?.locations?.map { it.id }?.toSet() }
    val shown: List<LocatedCopy>? = remember(index, known, route.id) { index?.let { copiesIn(it, route.id.takeIf { id -> id != 0 }, known) } }
    val title = location?.shownLabel ?: route.name

    LotusScaffold(
            title,
            subtitle = shown?.let { list ->
                val n = list.sumOf { it.quantity }
                // The server's value counts played copies for less, as the locations list does
                val value = location?.value ?: locState.response?.unsorted?.value?.takeIf { route.id == 0 } ?: list.sumOf { (it.price ?: 0.0) * it.quantity }
                listOfNotNull(location?.kind?.let(CopyDetails::kindName), if (n == 1) "1 copy" else "$n copies", shortMoney(value)).joinToString(" · ")
            },
            onBack = nav::back, large = true, actions = {
            if (route.id != 0 && location != null) Box {
                IconButton(onClick = { menu = true }) { Icon(Icons.Default.MoreVert, "More", tint = Lotus.text) }
                DropdownMenu(expanded = menu, onDismissRequest = { menu = false }, containerColor = Lotus.surface2, shape = RoundedCornerShape(14.dp)) {
                    DropdownMenuItem(text = { Text("Rename") }, onClick = { menu = false; renaming = true })
                    DropdownMenuItem(text = { Text("Delete location", color = Lotus.danger) }, onClick = { menu = false; deleting = true })
                }
            }
        }) {
        when {
            shown == null && error != null -> ErrorRetry(error!!, onRetry = { loadTry++ })
            shown == null -> SkeletonList()
            else -> PullToRefreshBox(isRefreshing = loading, onRefresh = { loadTry++ }, modifier = Modifier.fillMaxSize()) {
                LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 32.dp)) {
                    if (shown.isEmpty()) item(key = "empty") {
                        EmptyState(
                            if (route.id == 0) "Everything's put away" else "Nothing here yet",
                            message = if (route.id == 0) "Every copy is in a location." else "To put copies here, open a card, tap a copy under Your copies and pick this location.",
                            icon = LotusIcons.Box,
                        )
                    }
                    items(shown, key = { "${it.printingId}-${it.finish}-${it.condition}-${it.language}" }) { c -> LocatedRow(c) { nav.openCard(c.cardId, c.printingId, c.name) } }
                }
            }
        }
    }

    if (renaming && location != null) {
        LocationDialog("Rename location", emptyList(), initialName = location.name, initialKind = location.kind, onDismiss = { renaming = false }) { name, kind, _ ->
            renaming = false
            scope.launch {
                runCatching { copies.updateLocation(location.id, name, kind) }.onFailure { snacks.show(it.userMessage("Couldn't rename it")) }
            }
        }
    }
    if (deleting && location != null) {
        val n = shown?.sumOf { it.quantity } ?: location.copies
        AlertDialog(
            onDismissRequest = { deleting = false },
            title = { Text("Delete ${location.name}?") },
            text = {
                Text(
                    listOfNotNull(
                        if (n > 0) "Its ${if (n == 1) "copy stays" else "$n copies stay"} in your collection, not put away anywhere." else null,
                        if (locState.response?.locations?.any { it.parentId == location.id } == true) "Locations inside it move to the top level." else null,
                    ).joinToString(" ").ifEmpty { "It's empty." },
                )
            },
            confirmButton = {
                TextButton(onClick = {
                    deleting = false
                    scope.launch {
                        try {
                            copies.deleteLocation(location.id)
                            nav.back()
                        } catch (e: CancellationException) {
                            throw e
                        } catch (e: Exception) {
                            snacks.show(e.userMessage("Couldn't delete it"))
                        }
                    }
                }) { Text("Delete", color = Lotus.danger) }
            },
            dismissButton = { TextButton(onClick = { deleting = false }) { Text("Cancel") } },
        )
    }
}

@Composable
private fun LocatedRow(c: LocatedCopy, onClick: () -> Unit) {
    Row(Modifier.fillMaxWidth().clickable(onClick = onClick).padding(horizontal = 16.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        CardImage(c.imageUrl, "", Modifier.width(36.dp).aspectRatio(CARD_ASPECT), corner = 4, small = true)
        Column(Modifier.weight(1f).padding(start = 10.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(c.name, color = Lotus.text, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                FinishTag(c.finish)
            }
            Text(
                listOfNotNull(
                    "${c.setCode.uppercase()} #${c.number ?: "?"}",
                    c.condition.takeIf { it != "NM" },
                    c.language.takeIf { it != "en" }?.let(CopyDetails::languageName),
                    c.price?.let(money::format),
                ).joinToString(" · "),
                color = Lotus.muted, fontSize = 12.sp, maxLines = 1,
            )
        }
        Text("×${c.quantity}", color = Lotus.text, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
    }
}

/**
 * Name and kind for a location, and for a new one, optionally a top-level location to put it in.
 * [locations] are the ones it can go in (empty: no parent choice).
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun LocationDialog(
    title: String,
    locations: List<StorageLocation>,
    initialName: String = "",
    initialKind: String = "binder",
    onDismiss: () -> Unit,
    onSave: (name: String, kind: String, parentId: Int?) -> Unit,
) {
    var name by rememberSaveable { mutableStateOf(initialName) }
    var kind by rememberSaveable { mutableStateOf(initialKind) }
    var parentId by rememberSaveable { mutableStateOf<Int?>(null) }
    val parents = locations.filter { it.parentId == null }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(title) },
        text = {
            Column {
                OutlinedTextField(name, { name = it.take(80) }, label = { Text("Name") }, placeholder = { Text("Binder 1") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.padding(top = 8.dp)) {
                    CopyDetails.KINDS.forEach { (k, label) -> LotusChip(kind == k, label, { kind = k }) }
                }
                if (parents.isNotEmpty()) {
                    Text("Inside", color = Lotus.text2, fontSize = 12.sp, modifier = Modifier.padding(top = 8.dp, bottom = 4.dp))
                    Picker(
                        parents.firstOrNull { it.id == parentId }?.name ?: "Nothing (top level)", true,
                        listOf("Nothing (top level)" to { parentId = null }) + parents.map { p -> p.name to { parentId = p.id } },
                    )
                }
            }
        },
        confirmButton = { TextButton(onClick = { onSave(name.trim(), kind, parentId) }, enabled = name.isNotBlank()) { Text("Save") } },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
    )
}
