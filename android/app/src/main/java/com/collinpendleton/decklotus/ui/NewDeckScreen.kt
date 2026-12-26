package com.collinpendleton.decklotus.ui

import android.content.Context
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.collinpendleton.decklotus.data.ImportOwnership
import com.collinpendleton.decklotus.data.Precon
import com.collinpendleton.decklotus.data.filterPrecons
import com.collinpendleton.decklotus.data.importMessage
import com.collinpendleton.decklotus.data.userMessage
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private enum class Start(val label: String) { EMPTY("Empty deck"), LIST("List or link"), PRECON("Precon") }

/** The server's limit on a pasted list. */
private const val MAX_LIST = 500_000

/** A long list isn't kept when Android stops the app: saved state that big makes it crash. */
private val listSaver = Saver<MutableState<String>, String>({ if (it.value.length <= 50_000) it.value else "" }, { mutableStateOf(it) })

/** Make a deck: empty, from a pasted list, file or link, or from an official Commander precon. The website's New Deck dialog has the same three. */
@Composable
fun NewDeckScreen(cube: Boolean) {
    val store = appDeps().decks
    val nav = nav
    val snacks = LocalSnacks.current
    var start by rememberSaveable { mutableStateOf(Start.EMPTY) }
    var name by rememberSaveable { mutableStateOf("") }
    var format by rememberSaveable { mutableStateOf(if (cube) "cube" else "") }
    var formatPicked by rememberSaveable { mutableStateOf(cube) }
    var description by rememberSaveable { mutableStateOf("") }
    val list = rememberSaveable(saver = listSaver) { mutableStateOf("") }
    var ownership by rememberSaveable { mutableStateOf(ImportOwnership.COLLECTION) }
    var exact by rememberSaveable { mutableStateOf(false) }
    var preconFile by rememberSaveable { mutableStateOf<String?>(null) }
    var preconName by rememberSaveable { mutableStateOf("") }
    var saving by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    val noun = if (format == "cube") "cube" else "deck"
    // Not picking a format leaves it to the list, link or precon
    val importFormat = format.takeIf { formatPicked }

    fun save() {
        if (saving) return
        saving = true
        error = null
        scope.launch {
            try {
                if (start == Start.EMPTY) {
                    val id = store.create(name.trim(), format, description.trim())
                    nav.replace(Route.Deck(id, name.trim()))
                } else {
                    val typed = name.trim().ifEmpty { null }
                    val r = if (start == Start.LIST) store.import(list.value.trim(), typed, importFormat, ownership, exact)
                    else store.importPrecon(preconFile!!, typed, importFormat, ownership, exact)
                    nav.replace(Route.Deck(r.deck.id, r.deck.name))
                    snacks.show(importMessage(r), long = r.notFound > 0)
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                error = e.userMessage("Couldn't make the $noun")
                saving = false
            }
        }
    }

    LotusScaffold("New $noun", onBack = nav::back) {
        Segmented(Start.entries.map { it to it.label }, start, { start = it; error = null }, Modifier.padding(start = 16.dp, end = 16.dp, bottom = 12.dp))
        if (start == Start.PRECON && preconFile == null) {
            PreconList(Modifier.weight(1f)) { p -> preconFile = p.file; preconName = p.name }
            return@LotusScaffold
        }
        Column(Modifier.fillMaxWidth().weight(1f).verticalScroll(rememberScrollState()).padding(horizontal = 16.dp)) {
            if (start == Start.PRECON) {
                Row(
                    Modifier.fillMaxWidth().padding(bottom = 12.dp).clip(RoundedCornerShape(16.dp)).background(Lotus.surface).padding(start = 16.dp, end = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(preconName, color = Lotus.text, fontSize = 16.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f).padding(vertical = 14.dp))
                    TextButton(onClick = { preconFile = null; error = null }) { Text("Change") }
                }
            }
            if (start == Start.LIST) ListField(list, onError = { error = it }, onFile = { if (name.isBlank()) name = it }, modifier = Modifier.padding(bottom = 12.dp))
            OutlinedTextField(
                value = name, onValueChange = { name = it }, singleLine = true, label = { Text("Name") },
                supportingText = if (start == Start.EMPTY) null else ({ Text("Taken from the deck if left empty") }),
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Words),
                modifier = Modifier.fillMaxWidth(),
            )
            FormatField(
                if (start == Start.PRECON && !formatPicked) "commander" else format,
                onChange = { format = it; formatPicked = true }, modifier = Modifier.fillMaxWidth().padding(top = 8.dp),
            )
            if (start == Start.EMPTY) {
                OutlinedTextField(
                    value = description, onValueChange = { description = it }, label = { Text("Description") },
                    keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
                    minLines = 2, modifier = Modifier.fillMaxWidth().padding(top = 12.dp),
                )
            } else {
                OwnershipField(ownership, { ownership = it }, Modifier.padding(top = 16.dp))
                Row(
                    Modifier.fillMaxWidth().padding(top = 4.dp).clip(RoundedCornerShape(12.dp)).clickable { exact = !exact },
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Checkbox(checked = exact, onCheckedChange = { exact = it })
                    Text("Only count the exact printing and finish as owned", color = Lotus.text2, fontSize = 14.sp)
                }
            }
            error?.let { Text(it, color = Lotus.danger, fontSize = 13.sp, modifier = Modifier.padding(top = 10.dp)) }
        }
        val ready = when (start) {
            Start.EMPTY -> name.isNotBlank()
            Start.LIST -> list.value.isNotBlank()
            Start.PRECON -> true
        }
        FormButton("Make $noun", ready, saving, ::save)
    }
}

/** Add a pasted list, file or linked deck to a deck you already have. */
@Composable
fun AddListScreen(route: Route.AddList) {
    val store = appDeps().decks
    val nav = nav
    val snacks = LocalSnacks.current
    val list = rememberSaveable(saver = listSaver) { mutableStateOf("") }
    var board by rememberSaveable { mutableStateOf("") }
    var ownership by rememberSaveable { mutableStateOf(ImportOwnership.COLLECTION) }
    var saving by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()

    fun save() {
        if (saving) return
        saving = true
        error = null
        scope.launch {
            try {
                val r = store.addList(route.deckId, list.value.trim(), board.ifEmpty { null }, ownership)
                nav.back()
                snacks.show(importMessage(r), long = r.notFound > 0)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                error = e.userMessage("Couldn't add the cards")
                saving = false
            }
        }
    }

    LotusScaffold("Add a list", subtitle = route.deckName, onBack = nav::back) {
        Column(Modifier.fillMaxWidth().weight(1f).verticalScroll(rememberScrollState()).padding(horizontal = 16.dp)) {
            ListField(list, onError = { error = it })
            FieldLabel("Put them in", Modifier.padding(top = 16.dp, bottom = 6.dp))
            Segmented(listOf("" to "As listed", "mainboard" to "Main", "sideboard" to "Side", "maybeboard" to "Maybe"), board, { board = it })
            OwnershipField(ownership, { ownership = it }, Modifier.padding(top = 16.dp))
            error?.let { Text(it, color = Lotus.danger, fontSize = 13.sp, modifier = Modifier.padding(top = 10.dp)) }
        }
        FormButton("Add cards", list.value.isNotBlank(), saving, ::save)
    }
}

@Composable
private fun FormButton(label: String, enabled: Boolean, saving: Boolean, onClick: () -> Unit) {
    Button(onClick = onClick, enabled = enabled && !saving, modifier = Modifier.fillMaxWidth().padding(16.dp).height(52.dp)) {
        if (saving) CircularProgressIndicator(Modifier.padding(end = 10.dp).heightIn(max = 18.dp), strokeWidth = 2.dp)
        Text(label)
    }
}

@Composable
private fun OwnershipField(value: ImportOwnership, onChange: (ImportOwnership) -> Unit, modifier: Modifier = Modifier) {
    Column(modifier) {
        FieldLabel("Cards", Modifier.padding(bottom = 6.dp))
        Segmented(ImportOwnership.entries.map { it to it.label }, value, onChange)
        Text(value.hint, color = Lotus.muted, fontSize = 12.sp, modifier = Modifier.padding(top = 6.dp))
    }
}

/** Where a list is pasted, or read from a file. [onFile] gets the file's name without its ending. */
@Composable
private fun ListField(list: MutableState<String>, onError: (String?) -> Unit, modifier: Modifier = Modifier, onFile: (String) -> Unit = {}) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) scope.launch {
            try {
                val (name, text) = withContext(Dispatchers.IO) { readList(context, uri) }
                if (text == null) onError("That file is too big to be a deck list")
                else {
                    list.value = text
                    onError(null)
                    name?.let(onFile)
                }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                onError("Couldn't read that file")
            }
        }
    }
    Column(modifier) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("Deck list or link", color = Lotus.text2, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
            // Phones disagree on what type a CSV is
            TextButton(onClick = { picker.launch(arrayOf("text/*", "application/csv", "application/vnd.ms-excel", "application/octet-stream")) }) { Text("Choose file") }
        }
        Text(
            "A list from Moxfield, Arena, MTGO, plain text or a CSV (CubeCobra too), or a link to a public deck on Archidekt, Moxfield, MTGGoldfish or TappedOut.",
            color = Lotus.muted, fontSize = 12.sp,
        )
        OutlinedTextField(
            value = list.value, onValueChange = { list.value = it; onError(null) },
            placeholder = { Text("1 Sol Ring (CMR) 472\n4 Counterspell [DMR]\n1 Lightning Bolt *F*\n\nSideboard\n2 Blood Moon", color = Lotus.muted.copy(alpha = 0.6f)) },
            minLines = 7, modifier = Modifier.fillMaxWidth().heightIn(max = 320.dp).padding(top = 8.dp),
        )
    }
}

/** A picked file's name without its ending, and its text (null when it's far too big). */
private fun readList(context: Context, uri: Uri): Pair<String?, String?> {
    val name = context.contentResolver.query(uri, arrayOf(android.provider.OpenableColumns.DISPLAY_NAME), null, null, null)
        ?.use { if (it.moveToFirst()) it.getString(0) else null }?.substringBeforeLast('.')
    val text = context.contentResolver.openInputStream(uri)!!.bufferedReader().use { r ->
        val out = StringBuilder()
        val buffer = CharArray(8192)
        while (out.length <= MAX_LIST) {
            val n = r.read(buffer)
            if (n < 0) break
            out.append(buffer, 0, n)
        }
        out.toString().takeIf { it.length <= MAX_LIST }
    }
    return name to text
}

/** Every official Commander precon, newest first, to search and pick from. */
@Composable
private fun PreconList(modifier: Modifier, onPick: (Precon) -> Unit) {
    val api = appDeps().decks
    var text by rememberSaveable { mutableStateOf("") }
    var precons by remember { mutableStateOf<List<Precon>?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var attempt by remember { mutableIntStateOf(0) }
    LaunchedEffect(attempt) {
        error = null
        try {
            precons = api.precons()
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            error = e.userMessage("Couldn't load the precons")
        }
    }
    Column(modifier.fillMaxWidth()) {
        SearchField(text, { text = it }, "Search precons, sets or a year", Modifier.padding(start = 16.dp, end = 16.dp, bottom = 10.dp))
        val all = precons
        val shown = remember(all, text) { all?.let { filterPrecons(it, text) }.orEmpty() }
        when {
            error != null -> InlineError(error!!, onRetry = { attempt++ })
            all == null -> SkeletonList(rows = 8, thumb = 0.dp)
            shown.isEmpty() -> EmptyState(title = "No precon matches \"${text.trim()}\"", message = null, icon = LotusIcons.Decks, modifier = Modifier.fillMaxSize()) {}
            else -> LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 24.dp)) {
                items(shown, key = { it.file }) { p ->
                    Column(Modifier.fillMaxWidth().clickable { onPick(p) }.padding(horizontal = 16.dp, vertical = 12.dp)) {
                        Text(p.name, color = Lotus.text, fontSize = 16.sp, fontWeight = FontWeight.Medium)
                        Text(p.subtitle, color = Lotus.muted, fontSize = 13.sp)
                    }
                }
            }
        }
    }
}
