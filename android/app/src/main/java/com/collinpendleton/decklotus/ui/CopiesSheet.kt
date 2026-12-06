package com.collinpendleton.decklotus.ui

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
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ArrowDropDown
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.collinpendleton.decklotus.data.CardStack
import com.collinpendleton.decklotus.data.CopyDetails
import com.collinpendleton.decklotus.data.CopySettings
import com.collinpendleton.decklotus.data.OwnedCopy
import com.collinpendleton.decklotus.data.StorageLocation
import com.collinpendleton.decklotus.data.userMessage
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject

/**
 * Your copies of one printing in one finish: how many, their condition and language, and where
 * they're kept, each stack (identical copies kept together) on its own. Changing fewer than all
 * of a stack's copies splits them off. Condition and language, and locations, only show when the
 * account tracks them; the sheet offers to turn them on.
 *
 * [stacks] is every stack of the card (null while loading); [onChanged] reloads them.
 */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
fun CopiesSheet(
    cardId: Int,
    cardName: String,
    copy: OwnedCopy,
    printingIds: Set<Int>,
    stacks: List<CardStack>?,
    stacksError: String?,
    otherFinish: String?,
    onChanged: () -> Unit,
    onFinish: (String) -> Unit,
    onShowPrinting: () -> Unit,
    onDismiss: () -> Unit,
) {
    val deps = appDeps()
    val copies = deps.copies
    val settings by copies.settings.collectAsStateWithLifecycle()
    val locState by copies.locations.collectAsStateWithLifecycle()
    LaunchedEffect(Unit) {
        if (settings == null) copies.loadSettings()
        if (locState.response == null) copies.loadLocations()
    }
    val s = settings ?: CopySettings()
    val locations = remember(locState.response) { CopyDetails.pickerOrder(locState.response?.locations.orEmpty()) }
    val mine = stacks.orEmpty().filter { it.printingId in printingIds && it.finish == copy.finish }
    // Until the stacks load, the card page's count
    val total = if (stacks == null) copy.quantity else mine.sumOf { it.quantity }

    var busy by remember { mutableStateOf(false) }
    var message by remember { mutableStateOf<String?>(null) }
    var confirmRemove by remember { mutableStateOf(false) }
    // A new location for this stack, once it's made
    var newLocationFor by remember { mutableStateOf<CardStack?>(null) }
    val scope = rememberCoroutineScope()

    fun run(block: suspend () -> Unit) {
        if (busy) return
        busy = true
        message = null
        scope.launch {
            try {
                block()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                message = e.userMessage("Couldn't save that")
            }
            busy = false
            onChanged()
        }
    }

    // Every copy gone (removed here, or elsewhere): nothing left to show
    LaunchedEffect(stacks, mine.isEmpty()) { if (stacks != null && mine.isEmpty() && !busy) onDismiss() }

    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true), containerColor = Lotus.surface) {
        if (busy) LinearProgressIndicator(Modifier.fillMaxWidth().padding(horizontal = 16.dp), color = Lotus.gold, trackColor = Lotus.surface2)
        LazyColumn(Modifier.fillMaxWidth(), contentPadding = PaddingValues(start = 16.dp, end = 16.dp, bottom = 24.dp)) {
            item(key = "head") {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    CardImage(copy.imageUrl, cardName, Modifier.width(56.dp).aspectRatio(CARD_ASPECT), corner = 5, small = true)
                    Column(Modifier.weight(1f).padding(start = 12.dp)) {
                        Text(cardName, color = Lotus.text, fontSize = 17.sp, fontWeight = FontWeight.SemiBold, maxLines = 2, overflow = TextOverflow.Ellipsis)
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(
                                listOfNotNull("${copy.setCode.uppercase()} #${copy.collectorNumber ?: "?"}", copy.setName).joinToString(" · "),
                                color = Lotus.muted, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false),
                            )
                            FinishTag(copy.finish)
                        }
                        Text(if (total == 1) "1 copy" else "$total copies", color = Lotus.text2, fontSize = 13.sp)
                    }
                }
                message?.let { Text(it, color = Lotus.danger, fontSize = 13.sp, modifier = Modifier.padding(top = 8.dp)) }
            }
            when {
                stacks == null && stacksError != null -> item(key = "err") { ErrorRetry(stacksError, onRetry = onChanged, modifier = Modifier.fillMaxWidth()) }
                stacks == null -> item(key = "loading") { Loading(Modifier.fillMaxWidth().padding(24.dp)) }
                else -> items(mine, key = { it.id }) { st ->
                    StackEditor(
                        st, s, locations, showHeading = mine.size > 1, enabled = !busy,
                        onQuantity = { q -> run { copies.setStackQuantity(cardId, cardName, st.id, q) } },
                        onChange = { body -> run { copies.updateStack(cardId, cardName, st.id, body) } },
                        onNewLocation = { newLocationFor = st },
                    )
                }
            }
            item(key = "actions") {
                Column(Modifier.padding(top = 8.dp)) {
                    if (settings != null && (!s.trackCondition || !s.trackLocations)) {
                        Text("Also keep track of", color = Lotus.text2, fontSize = 13.sp, modifier = Modifier.padding(top = 8.dp))
                        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            if (!s.trackCondition) FilterChip(selected = false, enabled = !busy, onClick = { run { copies.setTracking(condition = true) } }, label = { Text("Condition and language") })
                            if (!s.trackLocations) FilterChip(selected = false, enabled = !busy, onClick = { run { copies.setTracking(locations = true) } }, label = { Text("Where they're kept") })
                        }
                    }
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(4.dp), modifier = Modifier.padding(top = 8.dp)) {
                        TextButton(onClick = { onDismiss(); onShowPrinting() }) { Text("Show this printing") }
                        // Switching finish re-adds the copies as plain ones, so it's only offered while they are
                        val plain = stacks != null && mine.all { it.condition == "NM" && it.language == "en" && it.locationId == null }
                        if (otherFinish != null && plain) TextButton(onClick = { onFinish(otherFinish) }, enabled = !busy) { Text("Mark all ${finishName(otherFinish).lowercase()}") }
                        TextButton(onClick = { confirmRemove = true }, enabled = !busy && mine.isNotEmpty()) { Text("Remove from collection", color = Lotus.danger) }
                    }
                }
            }
        }
    }

    if (confirmRemove) {
        AlertDialog(
            onDismissRequest = { confirmRemove = false },
            title = { Text(if (total == 1) "Remove this copy?" else "Remove these $total copies?") },
            text = { Text("$cardName (${copy.setCode.uppercase()} #${copy.collectorNumber ?: "?"}) leaves your collection. Decks holding them give them back.") },
            confirmButton = {
                TextButton(onClick = {
                    confirmRemove = false
                    run { mine.forEach { copies.setStackQuantity(cardId, cardName, it.id, 0) } }
                }) { Text("Remove", color = Lotus.danger) }
            },
            dismissButton = { TextButton(onClick = { confirmRemove = false }) { Text("Cancel") } },
        )
    }

    newLocationFor?.let { st ->
        LocationDialog(
            title = "New location",
            locations = locations,
            onDismiss = { newLocationFor = null },
        ) { name, kind, parentId ->
            newLocationFor = null
            run {
                val loc = copies.createLocation(name, kind, parentId)
                CopyDetails.stackChange(st, st.quantity, locationId = loc.id)?.let { copies.updateStack(cardId, cardName, st.id, it) }
            }
        }
    }
}

private fun finishName(f: String) = when (f) {
    "foil" -> "Foil"
    "etched" -> "Etched"
    else -> "Nonfoil"
}

/** One stack: its size, and (when tracked) condition, language and location. */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
private fun StackEditor(
    st: CardStack,
    s: CopySettings,
    locations: List<StorageLocation>,
    showHeading: Boolean,
    enabled: Boolean,
    onQuantity: (Int) -> Unit,
    onChange: (JsonObject) -> Unit,
    onNewLocation: () -> Unit,
) {
    // How many of the stack a change applies to; fewer than all splits them off
    var count by remember(st.id, st.quantity) { mutableIntStateOf(st.quantity) }
    Column(
        Modifier.fillMaxWidth().padding(top = 12.dp).clip(RoundedCornerShape(10.dp)).border(1.dp, Lotus.border, RoundedCornerShape(10.dp)).padding(12.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(
                    if (showHeading) CopyDetails.summary(st, s).ifEmpty { "Copies" } else "Copies",
                    color = Lotus.text, fontSize = 14.sp, fontWeight = FontWeight.Medium,
                )
                st.valueEach?.let { Text("${money.format(it)} each", color = Lotus.muted, fontSize = 12.sp) }
            }
            Stepper(st.quantity, onChange = { if (enabled) onQuantity(it) })
        }
        if (s.trackCondition) {
            Label("Condition")
            FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                CopyDetails.CONDITIONS.forEach { c ->
                    FilterChip(
                        selected = st.condition == c, enabled = enabled,
                        onClick = { CopyDetails.stackChange(st, count, condition = c)?.let(onChange) },
                        label = { Text(c) },
                    )
                }
            }
            Text(CopyDetails.CONDITION_NAMES[st.condition].orEmpty(), color = Lotus.muted, fontSize = 12.sp)
            Label("Language")
            Picker(
                CopyDetails.languageName(st.language), enabled,
                CopyDetails.LANGUAGES.map { (code, name) -> name to { CopyDetails.stackChange(st, count, language = code)?.let(onChange); Unit } },
            )
        }
        if (s.trackLocations) {
            Label("Kept in")
            Picker(
                st.location ?: "Not put away", enabled,
                listOf("Not put away" to { CopyDetails.stackChange(st, count, locationId = null)?.let(onChange); Unit }) +
                    locations.map { l -> (if (l.parentId != null) "    ${l.name}" else l.name) to { CopyDetails.stackChange(st, count, locationId = l.id)?.let(onChange); Unit } } +
                    listOf("New location…" to onNewLocation),
            )
        }
        if (st.quantity > 1 && s.any) {
            Row(Modifier.padding(top = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                Text("Changes apply to", color = Lotus.text2, fontSize = 13.sp)
                Box(Modifier.padding(horizontal = 8.dp)) { Stepper(count, onChange = { count = it }, removable = false, min = 1, max = st.quantity) }
                Text("of ${st.quantity}", color = Lotus.text2, fontSize = 13.sp)
            }
            if (count < st.quantity) Text("They'll become their own stack.", color = Lotus.muted, fontSize = 12.sp)
        }
    }
}

@Composable
private fun Label(text: String) {
    Text(text, color = Lotus.text2, fontSize = 12.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(top = 10.dp, bottom = 2.dp))
}

/** A button showing the current choice that opens a menu of the others. */
@Composable
fun Picker(current: String, enabled: Boolean, options: List<Pair<String, () -> Unit>>, modifier: Modifier = Modifier) {
    var open by remember { mutableStateOf(false) }
    Box(modifier) {
        Row(
            Modifier.clip(RoundedCornerShape(8.dp)).border(1.dp, Lotus.border, RoundedCornerShape(8.dp)).background(Lotus.surface2)
                .clickable(enabled = enabled) { open = true }.padding(start = 12.dp, end = 6.dp, top = 8.dp, bottom = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(current, color = if (enabled) Lotus.text else Lotus.muted, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
            Icon(Icons.Default.ArrowDropDown, null, tint = Lotus.text2, modifier = Modifier.size(22.dp))
        }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }, containerColor = Lotus.surface2) {
            options.forEach { (label, action) ->
                DropdownMenuItem(text = { Text(label) }, onClick = { open = false; action() })
            }
        }
    }
}
