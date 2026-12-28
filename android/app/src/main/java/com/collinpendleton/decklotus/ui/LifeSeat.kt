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
import coil3.request.ImageRequest
import coil3.request.crossfade
import com.collinpendleton.decklotus.data.CardSearchHit
import com.collinpendleton.decklotus.data.CommanderPick
import com.collinpendleton.decklotus.data.Player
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
    /** An opponent's commander (or deck): its name, colors and art, and a partner if it came as a pair. */
    val deck: (Int, CommanderPick) -> Unit,
    /** The second of partner commanders; null takes it away. */
    val second: (Int, CommanderPick?) -> Unit,
    /** Your seat plays one of your decks. */
    val myDeck: (id: Int, name: String, commander: Boolean) -> Unit,
    /** Art behind the panel; null for the deck's color tones. */
    val art: (Int, String?) -> Unit,
    val partner: (Int, Boolean) -> Unit,
    val swap: (Int, Int) -> Unit,
)

/**
 * Commanders most played at tables everywhere, for picking one before typing. Names only: their
 * art comes from the card search.
 */
val POPULAR_COMMANDERS = listOf(
    "Atraxa, Praetors' Voice", "Edgar Markov", "The Ur-Dragon", "Yuriko, the Tiger's Shadow", "Krenko, Mob Boss",
    "Kenrith, the Returned King", "Miirym, Sentinel Wyrm", "Lathril, Blade of the Elves", "Meren of Clan Nel Toth",
    "Prosper, Tome-Bound", "Chulane, Teller of Tales", "Korvold, Fae-Cursed King", "Giada, Font of Hope", "Muldrotha, the Gravetide",
)

/**
 * A seat in place, facing the player. For anyone else, what they're playing comes first: a
 * commander picker with the people they are (their usual commanders) and popular ones before you
 * type, a second picker for partners, then their name. Your own seat starts with your decks.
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
    val theirs = known.firstOrNull { it.name.equals(name.trim(), true) }
    val applyName = { n: String ->
        a.rename(i, n)
        // Someone you've played sits down with what they played last, unless the seat has a commander already
        if (!mine && p.deck.isBlank()) known.firstOrNull { it.name.equals(n, true) }?.usual?.let { a.deck(i, it) }
    }
    val commit by rememberUpdatedState {
        val n = name.trim()
        if (n.isNotEmpty() && n != p.name) applyName(n)
    }
    val close = { commit(); onClose() }
    val photo = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
        if (uri != null) scope.launch { deps.table.savePhoto(context, uri)?.let { a.art(i, it) } }
    }
    val what = if (g.commander) "Commander" else "Deck"

    FacingSheet(rotation, close) {
        SheetHeader(if (mine) "Your seat" else p.name, p.deckLabel.ifBlank { null }, close) {
            SeatArt(p, Modifier.size(width = 64.dp, height = 46.dp).clip(RoundedCornerShape(10.dp)))
        }

        if (mine) {
            MyDecks(p, a)
        } else {
            // Theirs before anything else: the usual ones for this name, then the table's favorites
            val usual = theirs?.decks.orEmpty().map { theirs!!.pick(it) }
            SheetLabel(what, if (g.commander) "legendary creatures first" else "a deck name or its key card")
            CommanderPicker(
                current = p.deck, focus = p.deck.isBlank(), legendary = g.commander,
                usual = usual, usualLabel = theirs?.let { "${it.name} played" },
                popular = g.commander,
                onPick = { a.deck(i, it) },
            )
            if (g.commander) {
                Row(Modifier.fillMaxWidth().padding(top = 12.dp).clickable { a.partner(i, !p.partner) }, verticalAlignment = Alignment.CenterVertically) {
                    TableIcon(TI.Partner, null, Lotus.text2, Modifier.size(22.dp))
                    Column(Modifier.weight(1f).padding(start = 10.dp)) {
                        Text("Partners", color = Lotus.text, fontSize = 15.sp)
                        Text("Two commanders: damage and tax counted for each", color = Lotus.muted, fontSize = 12.sp)
                    }
                    Switch(p.partner, { a.partner(i, it) }, colors = SwitchDefaults.colors(checkedTrackColor = Lotus.gold, checkedThumbColor = Lotus.onGold))
                }
                if (p.partner) {
                    SheetLabel("Second commander")
                    CommanderPicker(
                        current = p.partnerDeck, focus = false, legendary = true,
                        usual = usual.mapNotNull { it.partner }.distinctBy { it.name }, usualLabel = theirs?.let { "${it.name}'s partners" },
                        popular = false, clearable = p.partnerDeck.isNotBlank(),
                        onPick = { a.second(i, it.copy(partner = null)) }, onClear = { a.second(i, null) },
                    )
                }
            }
        }

        // Name
        SheetLabel("Name")
        OutlinedTextField(
            value = name, onValueChange = { name = it.take(40) }, singleLine = true,
            placeholder = { Text("Player ${i + 1}") },
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Words, imeAction = ImeAction.Done),
            keyboardActions = KeyboardActions(onDone = { commit() }),
            modifier = Modifier.fillMaxWidth(),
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
                            // Their usual commander comes with them
                            k.usual?.let { a.deck(i, it) }
                        }, count = k.games.takeIf { it > 0 })
                    }
                    remote.take(6).forEach { s -> LotusChip(false, s.value, { name = s.value; applyName(s.value) }) }
                }
            }
        }

        // The panel's background
        SheetLabel("Background", if (mine) "any card's art behind your panel" else "the commander's art, any card's, or a photo")
        CardArtSearch { hit -> a.art(i, artCrop(hit.imageUrl) ?: hit.imageUrl) }
        Row(Modifier.fillMaxWidth().padding(top = 10.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            SmallAction(TI.Art, "Photo", Modifier.weight(1f)) { photo.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) }
            SmallAction(TI.Close, "No art", Modifier.weight(1f), enabled = p.art != null) { a.art(i, null) }
        }

        if (mine && g.commander) {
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

/** A seat's art: the commander's, split down the middle for partners, or its colors. */
@Composable
fun SeatArt(p: Player, modifier: Modifier, colorFilter: androidx.compose.ui.graphics.ColorFilter? = null, crossfade: Boolean = true) {
    val context = LocalContext.current
    Box(modifier.background(toneBrush(p.identity))) {
        val second = p.partnerArt.takeIf { p.partner && p.art != null && it != null && it != p.art }
        Row(Modifier.fillMaxSize()) {
            listOfNotNull(p.art, second).forEach { url ->
                AsyncImage(
                    model = remember(url) { ImageRequest.Builder(context).data(url).crossfade(crossfade).build() },
                    contentDescription = null, contentScale = ContentScale.Crop, colorFilter = colorFilter,
                    modifier = Modifier.weight(1f).fillMaxSize(),
                )
            }
        }
        if (second != null) Box(Modifier.align(Alignment.Center).width(2.dp).fillMaxSize().background(Color.Black.copy(alpha = 0.55f)))
    }
}

@Composable
private fun MyDecks(p: Player, a: SeatActions) {
    val deps = appDeps()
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

/** Card art found by name, kept for the session so suggestions show their art at once. */
private object CardArt {
    val found = androidx.compose.runtime.mutableStateMapOf<String, CardSearchHit>()
    val missing = mutableSetOf<String>()
}

/** Looks up each of [names] (exact card names) once, for their art and colors. */
@Composable
private fun rememberCards(names: List<String>) {
    val api = appDeps().api
    LaunchedEffect(names) {
        names.filter { it !in CardArt.found && it !in CardArt.missing }.forEach { n ->
            launch {
                try {
                    val hit = api.searchCards(n, 5).firstOrNull { it.name.equals(n, true) && it.imageUrl != null }
                    if (hit != null) CardArt.found[n] = hit else CardArt.missing += n
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                }
            }
        }
    }
}

private fun CardSearchHit.toPick() = CommanderPick(name, costColors(colors ?: manaCost), artCrop(imageUrl) ?: imageUrl)

/**
 * Pick a commander: before typing, [usual] (what this player brought before) then [popular];
 * typing searches cards, legendary ones first when [legendary]. The search takes the keyboard
 * straight away when [focus] (an empty seat).
 */
@Composable
private fun CommanderPicker(
    current: String, focus: Boolean, legendary: Boolean, usual: List<CommanderPick>, usualLabel: String?, popular: Boolean,
    clearable: Boolean = false, onClear: () -> Unit = {}, onPick: (CommanderPick) -> Unit,
) {
    val api = appDeps().api
    var q by remember { mutableStateOf("") }
    var hits by remember { mutableStateOf<List<CardSearchHit>>(emptyList()) }
    var failed by remember { mutableStateOf(false) }
    val focuser = remember { androidx.compose.ui.focus.FocusRequester() }
    LaunchedEffect(focus) {
        if (focus) {
            delay(250)
            runCatching { focuser.requestFocus() }
        }
    }
    LaunchedEffect(q) {
        if (q.trim().length < 2) {
            hits = emptyList()
            return@LaunchedEffect
        }
        delay(250)
        try {
            val first = if (legendary) api.searchCards(q, 24, type = "Legendary") else emptyList()
            val rest = if (first.size < 12) api.searchCards(q, 24) else emptyList()
            hits = (first + rest).filter { it.imageUrl != null }.distinctBy { it.name }
            failed = false
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            failed = true
        }
    }
    // Enter takes the best match; offline, the name as typed (its art comes when there's a connection)
    val enter = {
        val typed = q.trim()
        val best = hits.firstOrNull { it.name.equals(typed, true) } ?: hits.firstOrNull()
        if (best != null) onPick(best.toPick()) else if (typed.length >= 2) onPick(CommanderPick(typed, "", null))
        q = ""
    }
    SearchField(
        q, { q = it }, if (current.isBlank()) "Search commanders" else "Change from $current", words = true, focusRequester = focuser, onSearch = enter,
        trailing = if (clearable && q.isEmpty()) ({ Box(Modifier.size(44.dp).clip(CircleShape).clickable(onClick = onClear), Alignment.Center) { TableIcon(TI.Close, "Remove", Lotus.text2, Modifier.size(18.dp)) } }) else null,
    )
    if (failed) Text("Can't search cards right now", color = Lotus.muted, fontSize = 12.sp, modifier = Modifier.padding(top = 6.dp))
    if (q.trim().length >= 2) {
        if (hits.isNotEmpty()) PickStrip(null, hits.map { it.toPick() }, current, onPick)
        return
    }
    if (usual.isNotEmpty()) {
        // Remembered from the play log, where there's no art: look it up, so a pick has it
        rememberCards((usual + usual.mapNotNull { it.partner }).filter { it.art == null }.map { it.name })
        fun filled(pk: CommanderPick): CommanderPick {
            if (pk.art != null) return pk
            val found = CardArt.found[pk.name]?.toPick() ?: return pk
            return pk.copy(art = found.art, colors = pk.colors.ifEmpty { found.colors })
        }
        PickStrip(usualLabel, usual.map { filled(it).copy(partner = it.partner?.let(::filled)) }, current, onPick)
    }
    if (popular) {
        // The server's most played (kept on the phone for offline), or a short list of our own
        val store = appDeps().table
        val served by store.popular.collectAsStateWithLifecycle()
        LaunchedEffect(Unit) { store.loadPopular() }
        val fallback = if (served.isEmpty()) POPULAR_COMMANDERS else emptyList()
        rememberCards(fallback)
        val picks = served.ifEmpty { fallback.map { n -> CardArt.found[n]?.toPick() ?: CommanderPick(n, "", null) } }
            .filterNot { pk -> usual.any { it.name.equals(pk.name, true) } }
        PickStrip("Most played", picks, current, onPick)
    }
}

/** A row of commanders with their art; a pair shows both. */
@Composable
private fun PickStrip(label: String?, picks: List<CommanderPick>, current: String, onPick: (CommanderPick) -> Unit) {
    label?.let { Text(it, color = Lotus.muted, fontSize = 12.sp, modifier = Modifier.padding(top = 10.dp)) }
    androidx.compose.foundation.lazy.LazyRow(Modifier.fillMaxWidth().padding(top = 6.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        items(picks.size, key = { k -> picks[k].name + (picks[k].partner?.name ?: "") }) { k ->
            val pk = picks[k]
            val on = pk.name.equals(current, true)
            Column(Modifier.width(124.dp).clip(RoundedCornerShape(12.dp)).clickable { onPick(pk) }) {
                Row(
                    Modifier.fillMaxWidth().aspectRatio(1.37f).clip(RoundedCornerShape(12.dp)).background(toneBrush(pk.colors))
                        .then(if (on) Modifier.border(2.dp, Lotus.gold, RoundedCornerShape(12.dp)) else Modifier),
                ) {
                    listOfNotNull(pk.art, pk.partner?.art).forEach { url ->
                        AsyncImage(model = url, contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.weight(1f).fillMaxSize())
                    }
                }
                Text(
                    pk.partner?.let { "${pk.name.substringBefore(',')} & ${it.name.substringBefore(',')}" } ?: pk.name,
                    color = if (on) Lotus.gold else Lotus.text, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(top = 3.dp),
                )
            }
        }
    }
}

/** Card search with art: a strip of art crops to pick from. */
@Composable
private fun CardArtSearch(onPick: (CardSearchHit) -> Unit) {
    val api = appDeps().api
    var q by remember { mutableStateOf("") }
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
    SearchField(q, { q = it }, "Search any card's art", words = true)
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
