package com.collinpendleton.decklotus.ui

import com.collinpendleton.decklotus.data.userMessage
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Clear
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.collinpendleton.decklotus.data.CardSearchHit
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay

/** Find any card by name and open it. */
@Composable
fun CardSearchScreen() {
    val nav = nav
    Column(Modifier.fillMaxSize().background(Lotus.bg)) {
        TopBar("Find a card", onBack = nav::back)
        CardSearch(onPick = { nav.openCard(it.id, it.printingId ?: 0) })
    }
}

/**
 * A name box and its matches, best first. Used wherever a card has to be picked: opening one,
 * and adding one to a deck. [note] puts a word beside a match ("2 in deck").
 */
@Composable
fun CardSearch(
    onPick: (CardSearchHit) -> Unit,
    modifier: Modifier = Modifier,
    placeholder: String = "Card name",
    note: (CardSearchHit) -> String? = { null },
) {
    val api = appDeps().api
    var query by rememberSaveable { mutableStateOf("") }
    var hits by remember { mutableStateOf<List<CardSearchHit>>(emptyList()) }
    var searching by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val focus = remember { FocusRequester() }
    val keyboard = LocalSoftwareKeyboardController.current

    // Only focus an empty box: coming back to results shouldn't throw the keyboard up over them.
    LaunchedEffect(Unit) { if (query.isEmpty()) focus.requestFocus() }
    LaunchedEffect(query) {
        val q = query.trim()
        if (q.length < 2) {
            hits = emptyList(); error = null; searching = false
            return@LaunchedEffect
        }
        delay(250) // a pause in typing
        searching = true
        try {
            hits = api.searchCards(q)
            error = null
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            error = e.userMessage("Search failed")
        }
        searching = false
    }

    Column(modifier.fillMaxSize().imePadding()) {
        OutlinedTextField(
            value = query, onValueChange = { query = it }, singleLine = true,
            placeholder = { Text(placeholder) },
            leadingIcon = { Icon(Icons.Default.Search, null) },
            trailingIcon = { if (query.isNotEmpty()) IconButton(onClick = { query = ""; focus.requestFocus() }) { Icon(Icons.Default.Clear, "Clear") } },
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Words, imeAction = ImeAction.Search),
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp).focusRequester(focus),
        )
        Box(Modifier.fillMaxWidth().padding(top = 6.dp)) {
            if (searching) LinearProgressIndicator(Modifier.fillMaxWidth().padding(horizontal = 16.dp), color = Lotus.gold, trackColor = Lotus.surface2)
        }
        when {
            error != null -> Text(error!!, color = Lotus.danger, fontSize = 13.sp, modifier = Modifier.padding(16.dp))
            query.trim().length < 2 -> Text(
                "Type at least two letters of a card's name.", color = Lotus.muted, fontSize = 14.sp,
                textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth().padding(32.dp),
            )
            hits.isEmpty() && !searching -> Text(
                "No card is called anything like \"${query.trim()}\".", color = Lotus.muted, fontSize = 14.sp,
                textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth().padding(32.dp),
            )
        }
        LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 16.dp)) {
            items(hits, key = { it.id }) { hit ->
                SearchHitRow(hit, note(hit)) { keyboard?.hide(); onPick(hit) }
            }
        }
    }
}

@Composable
private fun SearchHitRow(hit: CardSearchHit, note: String?, onClick: () -> Unit) {
    Row(Modifier.fillMaxWidth().clickable(onClick = onClick).padding(horizontal = 16.dp, vertical = 7.dp), verticalAlignment = Alignment.CenterVertically) {
        CardImage(hit.imageUrl, "", Modifier.width(40.dp).aspectRatio(CARD_ASPECT), corner = 4)
        Column(Modifier.weight(1f).padding(start = 12.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(hit.name, color = Lotus.text, fontSize = 15.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                ManaCost(hit.manaCost, Modifier.padding(start = 6.dp), pip = 14)
            }
            hit.typeLine?.let { Text(it, color = Lotus.muted, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis) }
        }
        note?.let { Text(it, color = Lotus.gold, fontSize = 12.sp, modifier = Modifier.padding(start = 8.dp)) }
    }
}
