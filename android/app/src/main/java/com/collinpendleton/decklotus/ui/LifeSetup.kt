package com.collinpendleton.decklotus.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import coil3.compose.AsyncImage
import com.collinpendleton.decklotus.data.LIFE_PRESETS
import com.collinpendleton.decklotus.data.MAX_SEATS
import com.collinpendleton.decklotus.data.MIN_SEATS
import com.collinpendleton.decklotus.data.PlaySuggestion
import com.collinpendleton.decklotus.data.SeatSetup
import com.collinpendleton.decklotus.data.Setup
import com.collinpendleton.decklotus.data.hasCommander
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay

/** Players, life and options before a game. [myName] names your seat when you leave it blank. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun LifeSetup(setup: Setup, myName: String?, onChange: (Setup) -> Unit, onStart: (Setup) -> Unit, onClose: () -> Unit) {
    val deps = appDeps()
    val decks by deps.decks.list.collectAsStateWithLifecycle()
    LaunchedEffect(Unit) { deps.decks.loadListIfNeeded() }
    var pickDeck by rememberSaveable { mutableStateOf(false) }
    var customLife by rememberSaveable { mutableStateOf(setup.life.takeIf { l -> LIFE_PRESETS.none { it.first == l } }?.toString() ?: "") }
    // The text box being typed in, for its suggestions: seat index and "name" or "deck"
    var focus by remember { mutableStateOf<Pair<Int, String>?>(null) }
    val s = setup
    fun seat(i: Int, f: (SeatSetup) -> SeatSetup) = onChange(s.copy(seats = s.seats.mapIndexed { j, x -> if (j == i) f(x) else x }))

    // Your deck's commander makes the best background for your panel
    LaunchedEffect(s.deckId) {
        val id = s.deckId ?: return@LaunchedEffect
        try {
            val detail = deps.api.deck(id)
            val art = artCrop(detail.cards.firstOrNull { it.commander }?.imageUrl) ?: return@LaunchedEffect
            if (art != s.deckArt) onChange(s.copy(deckArt = art))
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // Offline: the deck's preview art stays
        }
    }

    LotusScaffold(title = "Life counter", subtitle = "Set up the table", onBack = onClose, large = false) {
        LazyColumn(Modifier.weight(1f).fillMaxWidth(), contentPadding = PaddingValues(start = 16.dp, end = 16.dp, bottom = 16.dp)) {
            item(key = "count") {
                FieldLabel("Players", Modifier.padding(top = 4.dp, bottom = 8.dp))
                Segmented((MIN_SEATS..MAX_SEATS).map { it to "$it" }, s.count, { onChange(s.copy(count = it, bestOfThree = s.bestOfThree && it == 2)) })
            }
            item(key = "life") {
                FieldLabel("Starting life", Modifier.padding(top = 18.dp, bottom = 8.dp))
                val preset = LIFE_PRESETS.firstOrNull { it.first == s.life && customLife.isEmpty() }
                Segmented(
                    LIFE_PRESETS.map { it.first to "${it.first}" } + (0 to "Custom"),
                    preset?.first ?: 0,
                    { v ->
                        if (v == 0) {
                            customLife = s.life.toString()
                        } else {
                            customLife = ""
                            // 40 is Commander: commander damage goes with it
                            onChange(s.copy(life = v, commander = if (v == 40) true else if (s.life == 40) false else s.commander))
                        }
                    },
                )
                if (preset == null) {
                    OutlinedTextField(
                        value = customLife, onValueChange = { t ->
                            customLife = t.filter(Char::isDigit).take(3)
                            customLife.toIntOrNull()?.takeIf { it > 0 }?.let { onChange(s.copy(life = it)) }
                        },
                        label = { Text("Life") }, singleLine = true,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                        modifier = Modifier.fillMaxWidth().padding(top = 8.dp),
                    )
                } else {
                    Text(preset.second, color = Lotus.muted, fontSize = 12.sp, modifier = Modifier.padding(top = 6.dp, start = 4.dp))
                }
            }
            item(key = "options") {
                Column(Modifier.padding(top = 14.dp).fillMaxWidth().clip(RoundedCornerShape(18.dp)).background(Lotus.surface)) {
                    SwitchRow("Commander damage", "21 from one commander is lethal", s.commander) { onChange(s.copy(commander = it)) }
                    if (s.count == 2) SwitchRow("Best of three", "Keeps score across games", s.bestOfThree) { onChange(s.copy(bestOfThree = it)) }
                    SwitchRow("Chess clock", "Times each player's turns", s.clock) { onChange(s.copy(clock = it)) }
                }
            }
            item(key = "seats-label") {
                SectionHeader("Seats", hint = "in turn order, around the table")
            }
            items((0 until s.count).toList(), key = { "seat$it" }) { i ->
                SeatRow(
                    i, s, myName, focus,
                    onFocus = { focus = it },
                    onSeat = { f -> seat(i, f) },
                    onMe = { onChange(s.copy(me = if (s.me == i) null else i)) },
                    onPickDeck = { pickDeck = true },
                )
            }
        }
        Button(
            onClick = { onStart(s) },
            modifier = Modifier.fillMaxWidth().navigationBarsPadding().imePadding().padding(16.dp).height(54.dp),
            colors = ButtonDefaults.buttonColors(containerColor = Lotus.gold, contentColor = Lotus.onGold),
        ) { Text("Start game", fontSize = 16.sp) }
    }

    if (pickDeck) {
        ModalBottomSheet(onDismissRequest = { pickDeck = false }, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true), containerColor = Lotus.surface) {
            Text("Your deck", color = Lotus.text, fontSize = 18.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(horizontal = 20.dp))
            Text("Games are logged to it when they end", color = Lotus.muted, fontSize = 13.sp, modifier = Modifier.padding(start = 20.dp, end = 20.dp, bottom = 8.dp))
            LazyColumn(Modifier.fillMaxWidth(), contentPadding = PaddingValues(bottom = 24.dp)) {
                item {
                    DeckOption("No deck", "Nothing gets logged", null, s.deckId == null) {
                        onChange(s.copy(deckId = null, deckName = null, deckArt = null)); pickDeck = false
                    }
                }
                items(decks.decks.filterNot { it.isCube }, key = { it.id }) { d ->
                    DeckOption(d.name, formatLabel(d.format), artCrop(d.previewImage) ?: d.previewImage, s.deckId == d.id) {
                        val commander = hasCommander(d.format)
                        onChange(
                            s.copy(
                                deckId = d.id, deckName = d.name, deckArt = artCrop(d.previewImage) ?: d.previewImage,
                                life = if (commander && customLife.isEmpty()) 40 else s.life,
                                commander = commander || s.commander && s.life == 40,
                            ),
                        )
                        pickDeck = false
                    }
                }
                if (!decks.loaded) item { Text("Loading your decks", color = Lotus.muted, fontSize = 13.sp, modifier = Modifier.padding(20.dp)) }
            }
        }
    }
}

@Composable
private fun SwitchRow(title: String, hint: String, on: Boolean, onChange: (Boolean) -> Unit) {
    Row(Modifier.fillMaxWidth().clickable { onChange(!on) }.padding(start = 16.dp, end = 12.dp, top = 10.dp, bottom = 10.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(title, color = Lotus.text, fontSize = 15.sp)
            Text(hint, color = Lotus.muted, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        Switch(
            checked = on, onCheckedChange = onChange,
            colors = SwitchDefaults.colors(checkedTrackColor = Lotus.gold, checkedThumbColor = Lotus.onGold, uncheckedTrackColor = Lotus.surface3, uncheckedBorderColor = Lotus.borderStrong),
        )
    }
}

@Composable
private fun SeatRow(
    i: Int, s: Setup, myName: String?, focus: Pair<Int, String>?,
    onFocus: (Pair<Int, String>?) -> Unit, onSeat: ((SeatSetup) -> SeatSetup) -> Unit, onMe: () -> Unit, onPickDeck: () -> Unit,
) {
    val seat = s.seats[i]
    val mine = s.me == i
    Column(Modifier.padding(bottom = 10.dp).fillMaxWidth().clip(RoundedCornerShape(18.dp)).background(Lotus.surface).padding(12.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            // Tap the colour for the next one not taken
            Box(
                Modifier.size(40.dp).clip(CircleShape).background(playerColor(seat.color)).clickable {
                    val taken = s.seats.take(s.count).map { it.color }.toSet()
                    val next = (1..PLAYER_COLORS.size).map { (seat.color + it) % PLAYER_COLORS.size }.firstOrNull { it !in taken } ?: (seat.color + 1) % PLAYER_COLORS.size
                    onSeat { it.copy(color = next) }
                },
                Alignment.Center,
            ) { Text("${i + 1}", color = Color.White, fontSize = 15.sp, fontWeight = FontWeight.Bold) }
            OutlinedTextField(
                value = seat.name, onValueChange = { v -> onSeat { it.copy(name = v.take(40)) } },
                placeholder = { Text(if (mine && !myName.isNullOrBlank()) myName else "Player ${i + 1}", maxLines = 1) },
                singleLine = true, keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Words),
                modifier = Modifier.weight(1f).padding(start = 10.dp).onFocusChanged { if (it.isFocused) onFocus(i to "name") else if (focus == i to "name") onFocus(null) },
            )
            Box(
                Modifier.padding(start = 8.dp).height(40.dp).clip(RoundedCornerShape(20.dp))
                    .background(if (mine) Lotus.goldSoft else Lotus.surface2)
                    .border(1.dp, if (mine) Color.Transparent else Lotus.border, RoundedCornerShape(20.dp))
                    .clickable(onClick = onMe).padding(horizontal = 12.dp),
                Alignment.Center,
            ) { Text("Me", color = if (mine) Lotus.gold else Lotus.text2, fontSize = 13.sp, fontWeight = FontWeight.SemiBold) }
        }
        if (focus == i to "name") Suggestions(seat.name, "name") { v -> onSeat { it.copy(name = v.value) } }
        if (mine) {
            Row(
                Modifier.padding(top = 10.dp).fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(Lotus.surface2).clickable(onClick = onPickDeck).padding(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Box(Modifier.size(width = 52.dp, height = 38.dp).clip(RoundedCornerShape(8.dp)).background(Lotus.surface3)) {
                    AsyncImage(model = s.deckArt, contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
                }
                Column(Modifier.weight(1f).padding(start = 10.dp)) {
                    Text(s.deckName ?: "Pick your deck", color = if (s.deckName != null) Lotus.text else Lotus.gold, fontSize = 15.sp, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text(if (s.deckName != null) "Logged here when the game ends" else "To log the game when it ends", color = Lotus.muted, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
                Text("Change", color = Lotus.gold, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(horizontal = 8.dp))
            }
        } else {
            OutlinedTextField(
                value = seat.deck, onValueChange = { v -> onSeat { it.copy(deck = v.take(141), deckColors = "") } },
                placeholder = { Text(if (s.commander) "Commander (optional)" else "Deck (optional)", maxLines = 1) },
                singleLine = true, keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Words),
                modifier = Modifier.fillMaxWidth().padding(top = 8.dp).onFocusChanged { if (it.isFocused) onFocus(i to "deck") else if (focus == i to "deck") onFocus(null) },
            )
            if (focus == i to "deck") Suggestions(seat.deck, "deck") { v -> onSeat { it.copy(deck = v.value, deckColors = v.colors) } }
        }
        if (s.commander) {
            Row(Modifier.padding(top = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                LotusChip(seat.partner, "Two commanders (partners)", { onSeat { it.copy(partner = !it.partner) } })
            }
        }
    }
}

/** Names or decks you've played against before (and commanders), as you type. */
@Composable
private fun Suggestions(query: String, kind: String, onPick: (PlaySuggestion) -> Unit) {
    val api = appDeps().api
    var found by remember(kind) { mutableStateOf<List<PlaySuggestion>>(emptyList()) }
    LaunchedEffect(query, kind) {
        delay(220)
        found = try {
            api.playSuggestions(query, kind)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            emptyList()
        }
    }
    val shown = found.filterNot { it.value.equals(query.trim(), ignoreCase = true) }
    if (shown.isEmpty()) return
    ChipRow(Modifier.padding(top = 8.dp)) {
        items(shown, key = { it.value }) { sug -> LotusChip(false, sug.value, { onPick(sug) }) }
    }
}

@Composable
private fun DeckOption(name: String, sub: String?, art: String?, selected: Boolean, onClick: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().clickable(onClick = onClick).background(if (selected) Lotus.goldSoft else Color.Transparent).padding(horizontal = 20.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(width = 56.dp, height = 40.dp).clip(RoundedCornerShape(8.dp)).background(Lotus.surface2)) {
            if (art != null) AsyncImage(model = art, contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
        }
        Column(Modifier.weight(1f).padding(start = 12.dp)) {
            Text(name, color = if (selected) Lotus.gold else Lotus.text, fontSize = 15.sp, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
            sub?.let { Text(it, color = Lotus.muted, fontSize = 12.sp, maxLines = 1) }
        }
        if (selected) Box(Modifier.width(8.dp).height(8.dp).clip(CircleShape).background(Lotus.gold))
    }
}
