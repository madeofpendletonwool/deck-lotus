package com.collinpendleton.decklotus.ui

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import coil3.compose.AsyncImage
import com.collinpendleton.decklotus.data.CardSearchHit
import com.collinpendleton.decklotus.data.GameState
import com.collinpendleton.decklotus.data.KnownOpponent
import com.collinpendleton.decklotus.data.PlaySuggestion
import com.collinpendleton.decklotus.data.costColors
import com.collinpendleton.decklotus.data.hasCommander
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** What the seat sheet changes. */
class SeatActions(
    val rename: (Int, String) -> Unit,
    /** An opponent's deck (a commander's name, say), its colors and maybe art. */
    val deck: (Int, String, String, String?) -> Unit,
    /** Your seat plays one of your decks. */
    val myDeck: (id: Int, name: String, commander: Boolean) -> Unit,
    /** Art behind the panel; null for the deck's color tones. */
    val art: (Int, String?) -> Unit,
    val partner: (Int, Boolean) -> Unit,
    val swap: (Int, Int) -> Unit,
)

/**
 * A seat in place: the player's name (with people you've played before), what they're playing
 * (your decks for your seat; a commander for anyone else, with its art), the art behind the
 * panel, partner commanders, and swapping seats. Faces the player.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun SeatSheet(i: Int, g: GameState, rotation: Int, known: List<KnownOpponent>, a: SeatActions, onClose: () -> Unit) {
    val p = g.players.getOrNull(i) ?: return
    val deps = appDeps()
    val mine = i == g.me
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var name by remember(i) { mutableStateOf(if (p.name == "Player ${i + 1}") "" else p.name) }
    val commit by rememberUpdatedState {
        val n = name.trim()
        if (n.isNotEmpty() && n != p.name) a.rename(i, n)
    }
    val close = { commit(); onClose() }
    val photo = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
        if (uri != null) scope.launch { deps.table.savePhoto(context, uri)?.let { a.art(i, it) } }
    }

    FacingSheet(rotation, close) {
        SheetHeader(if (mine) "Your seat" else "Seat ${i + 1}", p.deck.ifBlank { null }, close) {
            Box(Modifier.size(width = 64.dp, height = 46.dp).clip(RoundedCornerShape(10.dp)).background(toneBrush(p.deckColors))) {
                if (p.art != null) AsyncImage(model = p.art, contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
            }
        }

        // Name
        OutlinedTextField(
            value = name, onValueChange = { name = it.take(40) }, singleLine = true,
            placeholder = { Text("Player ${i + 1}") }, label = { Text("Name") },
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Words, imeAction = ImeAction.Done),
            keyboardActions = KeyboardActions(onDone = { commit() }),
            modifier = Modifier.fillMaxWidth().padding(top = 10.dp),
        )
        if (!mine) {
            val q = name.trim()
            val local = known.filter { k -> q.isEmpty() || k.name.contains(q, ignoreCase = true) }.filterNot { it.name.equals(q, true) }.take(8)
            val remote = remoteSuggestions(q, "name").filterNot { s -> s.value.equals(q, true) || local.any { it.name.equals(s.value, true) } }
            if (local.isNotEmpty() || remote.isNotEmpty()) {
                FlowRow(Modifier.padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    local.forEach { k ->
                        LotusChip(false, k.name, {
                            name = k.name
                            a.rename(i, k.name)
                            // Their usual deck comes with them
                            k.decks.firstOrNull()?.let { d -> a.deck(i, d, k.colors[d].orEmpty(), k.art[d]) }
                        }, count = k.games.takeIf { it > 0 })
                    }
                    remote.take(6).forEach { s -> LotusChip(false, s.value, { name = s.value; a.rename(i, s.value) }) }
                }
            }
        }

        // What they're playing
        if (mine) {
            val list by deps.decks.list.collectAsStateWithLifecycle()
            LaunchedEffect(Unit) { deps.decks.loadListIfNeeded() }
            SheetLabel("Your deck", "logged games go to it")
            val decks = list.decks.filterNot { it.isCube }
            Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(Lotus.surface2)) {
                decks.take(30).forEach { d ->
                    val on = d.id == p.deckId
                    Row(
                        Modifier.fillMaxWidth().clickable { a.myDeck(d.id, d.name, hasCommander(d.format)) }.background(if (on) Lotus.goldSoft else Color.Transparent).padding(horizontal = 12.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Box(Modifier.size(width = 48.dp, height = 34.dp).clip(RoundedCornerShape(7.dp)).background(Lotus.surface3)) {
                            d.previewImage?.let { AsyncImage(model = artCrop(it) ?: it, contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize()) }
                        }
                        Text(d.name, color = if (on) Lotus.gold else Lotus.text, fontSize = 16.sp, style = TableName.copy(shadow = null), maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f).padding(start = 10.dp))
                        Text(formatLabel(d.format).orEmpty(), color = Lotus.muted, fontSize = 12.sp, maxLines = 1)
                    }
                }
                if (decks.isEmpty()) Text(if (list.loaded) "No decks yet" else "Loading decks…", color = Lotus.muted, fontSize = 13.sp, modifier = Modifier.padding(14.dp))
            }
        } else {
            // Their usual decks first
            val theirs = known.firstOrNull { it.name.equals(name.trim(), true) }
            if (theirs != null && theirs.decks.isNotEmpty()) {
                SheetLabel("${theirs.name} plays")
                FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    theirs.decks.forEach { d -> LotusChip(d.equals(p.deck, true), d, { a.deck(i, d, theirs.colors[d].orEmpty(), theirs.art[d]) }) }
                }
            }
        }

        SheetLabel(if (mine) "Art" else "Commander", if (mine) "any card's art behind your panel" else "search a card: its name, colors and art")
        CardArtSearch(initial = if (mine) "" else p.deck) { hit ->
            val art = artCrop(hit.imageUrl) ?: hit.imageUrl
            if (mine) a.art(i, art) else a.deck(i, hit.name, costColors(hit.colors ?: hit.manaCost), art)
        }
        Row(Modifier.fillMaxWidth().padding(top = 10.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            SmallAction(TI.Art, "Photo", Modifier.weight(1f)) { photo.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) }
            SmallAction(TI.Close, "No art", Modifier.weight(1f), enabled = p.art != null) { a.art(i, null) }
        }

        if (g.commander) {
            Row(Modifier.fillMaxWidth().padding(top = 12.dp).clickable { a.partner(i, !p.partner) }, verticalAlignment = Alignment.CenterVertically) {
                TableIcon(TI.Partner, null, Lotus.text2, Modifier.size(22.dp))
                Column(Modifier.weight(1f).padding(start = 10.dp)) {
                    Text("Partner commanders", color = Lotus.text, fontSize = 15.sp)
                    Text("Damage and tax counted for each", color = Lotus.muted, fontSize = 12.sp)
                }
                Switch(p.partner, { a.partner(i, it) }, colors = SwitchDefaults.colors(checkedTrackColor = Lotus.gold, checkedThumbColor = Lotus.onGold))
            }
        }

        if (g.players.size > 1) {
            SheetLabel("Swap seats with")
            FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                g.players.forEachIndexed { j, o -> if (j != i) LotusChip(false, o.name, { commit(); a.swap(i, j); onClose() }, leading = TI.Swap.vector) }
            }
        }
        Spacer(Modifier.height(14.dp))
        WideButton("Done", TI.Check, Lotus.gold, filled = true, onClick = close)
    }
}

@Composable
private fun SmallAction(icon: TI, label: String, modifier: Modifier, enabled: Boolean = true, onClick: () -> Unit) {
    Row(
        modifier.height(44.dp).clip(RoundedCornerShape(14.dp)).border(1.dp, Lotus.border, RoundedCornerShape(14.dp)).clickable(enabled = enabled, onClick = onClick),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.Center,
    ) {
        val c = if (enabled) Lotus.text else Lotus.muted
        TableIcon(icon, null, c, Modifier.size(18.dp))
        Text(label, color = c, fontSize = 16.sp, style = TableName.copy(shadow = null), modifier = Modifier.padding(start = 6.dp))
    }
}

/** Opponent names or decks from your play log matching [query]. */
@Composable
private fun remoteSuggestions(query: String, kind: String): List<PlaySuggestion> {
    val api = appDeps().api
    var found by remember(kind) { mutableStateOf<List<PlaySuggestion>>(emptyList()) }
    LaunchedEffect(query, kind) {
        if (query.length < 2) {
            found = emptyList()
            return@LaunchedEffect
        }
        delay(220)
        found = try {
            api.playSuggestions(query, kind)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            emptyList()
        }
    }
    return found
}

/** Card search with art: a strip of art crops to pick from. */
@Composable
private fun CardArtSearch(initial: String, onPick: (CardSearchHit) -> Unit) {
    val api = appDeps().api
    var q by remember { mutableStateOf(initial) }
    var hits by remember { mutableStateOf<List<CardSearchHit>>(emptyList()) }
    var failed by remember { mutableStateOf(false) }
    LaunchedEffect(q) {
        if (q.trim().length < 2) {
            hits = emptyList()
            return@LaunchedEffect
        }
        delay(250)
        try {
            hits = api.searchCards(q, 24).filter { it.imageUrl != null }.distinctBy { it.name }
            failed = false
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            failed = true
        }
    }
    SearchField(q, { q = it }, "Search a card", words = true)
    if (failed) Text("Can't search cards right now", color = Lotus.muted, fontSize = 12.sp, modifier = Modifier.padding(top = 6.dp))
    if (hits.isNotEmpty()) {
        androidx.compose.foundation.lazy.LazyRow(Modifier.fillMaxWidth().padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            items(hits.size, key = { hits[it].id }) { k ->
                val h = hits[k]
                Column(Modifier.width(132.dp).clip(RoundedCornerShape(12.dp)).clickable { onPick(h) }) {
                    AsyncImage(
                        model = artCrop(h.imageUrl) ?: h.imageUrl, contentDescription = h.name, contentScale = ContentScale.Crop,
                        modifier = Modifier.fillMaxWidth().aspectRatio(1.37f).clip(RoundedCornerShape(12.dp)).background(Lotus.surface3),
                    )
                    Text(h.name, color = Lotus.text, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(top = 3.dp))
                }
            }
        }
    }
}

