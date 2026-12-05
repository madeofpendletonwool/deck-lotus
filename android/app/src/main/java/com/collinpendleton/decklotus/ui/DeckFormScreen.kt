package com.collinpendleton.decklotus.ui

import com.collinpendleton.decklotus.data.userMessage
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExposedDropdownMenuAnchorType
import androidx.compose.material3.ExposedDropdownMenuBox
import androidx.compose.material3.ExposedDropdownMenuDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.collinpendleton.decklotus.data.DECK_FORMATS
import com.collinpendleton.decklotus.data.deckFormat
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

/** Make a deck (empty, or from a pasted list), or change one's name, format and description. */
@Composable
fun DeckFormScreen(route: Route.DeckForm) {
    val store = appDeps().decks
    val nav = nav
    val snacks = LocalSnacks.current
    val editing = route.deckId != 0
    val existing = if (editing) remember(route.deckId) { store.observe(route.deckId) }.collectAsStateWithLifecycle().value.detail else null

    var name by rememberSaveable { mutableStateOf("") }
    var format by rememberSaveable { mutableStateOf(if (route.cube) "cube" else "") }
    var description by rememberSaveable { mutableStateOf("") }
    var list by rememberSaveable { mutableStateOf("") }
    var filled by rememberSaveable { mutableStateOf(!editing) }
    var saving by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()

    // Start from the deck as it is, once it's here
    LaunchedEffect(existing) {
        if (!filled && existing != null) {
            name = existing.name
            format = existing.format.orEmpty()
            description = existing.description.orEmpty()
            filled = true
        }
    }

    val cube = format == "cube"
    val noun = if (cube) "cube" else "deck"
    fun save() {
        if (name.isBlank() || saving) return
        saving = true
        error = null
        scope.launch {
            try {
                when {
                    editing -> {
                        store.update(route.deckId, name.trim(), format, description.trim())
                        nav.back()
                    }
                    list.isNotBlank() -> {
                        val r = store.import(name.trim(), format, list)
                        nav.replace(Route.Deck(r.deck.id, r.deck.name))
                        snacks.show(
                            buildString {
                                append("Added ${r.imported} cards")
                                if (r.notFound > 0) append(". Not found: ${r.missing.take(5).joinToString()}${if (r.notFound > 5) " and ${r.notFound - 5} more" else ""}")
                            },
                            long = r.notFound > 0,
                        )
                    }
                    else -> {
                        val id = store.create(name.trim(), format, description.trim())
                        nav.replace(Route.Deck(id, name.trim()))
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                error = e.userMessage("Couldn't save the $noun")
                saving = false
            }
        }
    }

    Column(Modifier.fillMaxSize().background(Lotus.bg).imePadding()) {
        TopBar(if (editing) "Edit $noun" else "New $noun", onBack = nav::back)
        if (editing && !filled) {
            Loading()
            return@Column
        }
        Column(Modifier.fillMaxWidth().weight(1f).verticalScroll(rememberScrollState()).padding(horizontal = 16.dp)) {
            OutlinedTextField(
                value = name, onValueChange = { name = it }, singleLine = true, label = { Text("Name") },
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Words),
                modifier = Modifier.fillMaxWidth(),
            )
            FormatField(format, onChange = { format = it }, modifier = Modifier.fillMaxWidth().padding(top = 12.dp))
            OutlinedTextField(
                value = description, onValueChange = { description = it }, label = { Text("Description") },
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
                minLines = 2, modifier = Modifier.fillMaxWidth().padding(top = 12.dp),
            )
            if (!editing) {
                Text("Cards", color = Lotus.text2, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(top = 20.dp, bottom = 2.dp))
                Text(
                    "Optional. Paste a list from another site or app, one card per line: \"4 Lightning Bolt\". Lines after \"Sideboard\" go in the sideboard.",
                    color = Lotus.muted, fontSize = 12.sp,
                )
                OutlinedTextField(
                    value = list, onValueChange = { list = it }, placeholder = { Text("4 Lightning Bolt\n4 Counterspell\n\nSideboard\n2 Blood Moon", color = Lotus.muted.copy(alpha = 0.6f)) },
                    minLines = 6, modifier = Modifier.fillMaxWidth().heightIn(max = 360.dp).padding(top = 8.dp),
                )
            }
            error?.let { Text(it, color = Lotus.danger, fontSize = 13.sp, modifier = Modifier.padding(top = 10.dp)) }
        }
        HorizontalDivider(color = Lotus.border)
        Button(onClick = ::save, enabled = name.isNotBlank() && !saving, modifier = Modifier.fillMaxWidth().padding(16.dp)) {
            if (saving) CircularProgressIndicator(Modifier.padding(end = 10.dp).heightIn(max = 18.dp), strokeWidth = 2.dp)
            Text(
                when {
                    editing -> "Save"
                    list.isNotBlank() -> "Make $noun from list"
                    else -> "Make $noun"
                },
            )
        }
    }
}

/** Picks a format, grouped as the website groups them; "" for none. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun FormatField(format: String, onChange: (String) -> Unit, modifier: Modifier = Modifier) {
    var open by remember { mutableStateOf(false) }
    ExposedDropdownMenuBox(expanded = open, onExpandedChange = { open = it }, modifier = modifier) {
        OutlinedTextField(
            value = deckFormat(format)?.label ?: formatLabel(format) ?: "No format",
            onValueChange = {}, readOnly = true, singleLine = true, label = { Text("Format") },
            trailingIcon = { ExposedDropdownMenuDefaults.TrailingIcon(expanded = open) },
            modifier = Modifier.fillMaxWidth().menuAnchor(ExposedDropdownMenuAnchorType.PrimaryNotEditable),
        )
        ExposedDropdownMenu(expanded = open, onDismissRequest = { open = false }, containerColor = Lotus.surface2) {
            DropdownMenuItem(text = { Text("No format") }, onClick = { onChange(""); open = false })
            DECK_FORMATS.groupBy { it.group }.forEach { (group, formats) ->
                Text(group, color = Lotus.muted, fontSize = 12.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(start = 12.dp, top = 10.dp, bottom = 2.dp))
                formats.forEach { f ->
                    DropdownMenuItem(
                        text = { Text(f.label, color = if (f.id == format) Lotus.gold else Lotus.text) },
                        onClick = { onChange(f.id); open = false },
                    )
                }
            }
        }
    }
}
