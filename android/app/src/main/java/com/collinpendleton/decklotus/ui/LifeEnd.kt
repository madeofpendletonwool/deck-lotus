package com.collinpendleton.decklotus.ui

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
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
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.layout
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil3.compose.AsyncImage
import com.collinpendleton.decklotus.data.GAME_TAGS
import com.collinpendleton.decklotus.data.LOG_GRACE_MS
import com.collinpendleton.decklotus.data.LogExtras
import com.collinpendleton.decklotus.data.LogStatus
import com.collinpendleton.decklotus.data.LoggedGame
import com.collinpendleton.decklotus.data.Table
import com.collinpendleton.decklotus.data.durationText
import com.collinpendleton.decklotus.data.playedMs
import com.collinpendleton.decklotus.data.lifeSeries
import com.collinpendleton.decklotus.data.matchSoFar
import com.collinpendleton.decklotus.data.summarize
import com.collinpendleton.decklotus.data.versus

/** What the end screen does. */
class EndActions(
    val undo: () -> Unit,
    val undoLog: () -> Unit,
    val logNow: () -> Unit,
    val details: (LogExtras) -> Unit,
    val next: () -> Unit,
    val menu: () -> Unit,
    val leave: () -> Unit,
    val openDeck: (Int, String) -> Unit,
)

/**
 * The end of a game: who won, the game logging itself (with undo and room for details), life
 * over time, your record against the table, and a rematch one tap away.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun GameOverCard(table: Table, status: LogStatus?, history: List<LoggedGame>, reduced: Boolean, a: EndActions) {
    val g = table.game
    val ending = g.ending ?: return
    val summary = remember(g) { summarize(g) }
    val winner = ending.winner?.let { g.players.getOrNull(it) }
    val title = when {
        ending.draw -> "Draw"
        ending.team.isNotEmpty() -> if (g.me != null && g.me in ending.team) "Your team wins" else "The team wins"
        ending.winner == g.me && g.me != null -> "You win"
        else -> "${winner?.name ?: "Someone"} wins"
    }
    val m = g.match
    val matchWinner = g.matchSoFar()?.winner()
    val mine = g.me?.let { g.players.getOrNull(it) }
    val deckId = g.myDeckId
    var details by rememberSaveable(g.startedAt) { mutableStateOf(false) }
    val rise = remember { Animatable(if (reduced) 0f else 1f) }
    LaunchedEffect(Unit) { rise.animateTo(0f, tween(320, easing = FastOutSlowInEasing)) }

    Box(
        // Dark enough that the totals behind don't read through or over the card
        Modifier.fillMaxSize().background(Color.Black.copy(alpha = 0.82f)).systemBarsPadding()
            .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null) {},
        Alignment.BottomCenter,
    ) {
        Column(
            Modifier.padding(12.dp).widthIn(max = 520.dp).fillMaxWidth()
                .lowered(rise.value)
                .clip(RoundedCornerShape(28.dp)).background(Lotus.surface)
                .verticalScroll(rememberScrollState()).padding(18.dp),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.size(46.dp).clip(CircleShape).background(Color(0xFFFFD36B)), Alignment.Center) {
                    TableIcon(if (ending.draw) TI.EndGame else TI.Trophy, null, Color(0xFF2A2006), Modifier.size(26.dp))
                }
                Column(Modifier.weight(1f).padding(start = 12.dp)) {
                    Text(title, color = Lotus.text, fontSize = 32.sp, lineHeight = 34.sp, style = TableName.copy(shadow = null), maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text(
                        listOfNotNull(
                            g.round.takeIf { it > 0 }?.let { "Round $it" },
                            durationText(g.playedMs(g.endedAt ?: g.startedAt) / 1000),
                            // The match line below says which game
                            g.format.label,
                        ).joinToString(" · "),
                        color = Lotus.muted, fontSize = 13.sp, maxLines = 2, overflow = TextOverflow.Ellipsis,
                    )
                }
                // Takes back the last change and plays on; the log card's Undo is about the log
                if (table.canUndo) {
                    TextButton(onClick = a.undo) {
                        TableIcon(TI.Play, null, Lotus.gold, Modifier.size(18.dp))
                        Text("Reopen", color = Lotus.gold, modifier = Modifier.padding(start = 6.dp))
                    }
                }
            }
            if (m != null) {
                val wins = g.players.mapIndexed { i, p -> p.name to (m.wins(i) + if (ending.winner == i) 1 else 0) }
                Text(
                    (matchWinner?.let { "${g.players[it].name} wins the match · " } ?: "Match · ") + wins.joinToString("  ") { "${it.first} ${it.second}" },
                    color = Lotus.gold, fontSize = 16.sp, style = TableName.copy(shadow = null), modifier = Modifier.padding(top = 10.dp),
                    maxLines = 2, overflow = TextOverflow.Ellipsis,
                )
            }

            // The game logs itself; this says where, with undo and details
            if (summary != null && deckId != null && mine != null) {
                LogCard(table, status, mine.deck.ifBlank { "your deck" }, mine.art, a, onDetails = { details = !details })
                AnimatedVisibility(details, enter = expandVertically() + fadeIn()) {
                    Column { DetailsForm(summary.result, summary.tags, summary.how) { a.details(it); details = false } }
                }
            } else if (g.me != null && deckId == null) {
                Text("Pick your deck on your panel to log games like this one.", color = Lotus.muted, fontSize = 13.sp, modifier = Modifier.padding(top = 12.dp))
            }

            SheetLabel("Life")
            val changed = remember(g) { lifeSeries(g).any { s -> s.any { it.second != s.first().second } } }
            if (changed) LifeChart(table, Modifier.fillMaxWidth().height(130.dp))
            else Text("Nobody's life changed this game.", color = Lotus.muted, fontSize = 13.sp)
            if (changed) FlowRow(Modifier.padding(top = 6.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                g.players.forEach { p ->
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Box(Modifier.size(9.dp).clip(CircleShape).background(chartColor(p.deckColors, g.players.indexOf(p))))
                        Text(p.name, color = Lotus.text2, fontSize = 12.sp, modifier = Modifier.padding(start = 4.dp), maxLines = 1)
                    }
                }
            }

            // Your record against everyone at the table
            val opponents = g.players.filterIndexed { i, p -> i != g.me && p.name != "Player ${i + 1}" }.map { it.name }
            val records = remember(history, opponents) { versus(history, opponents).filter { it.wins + it.losses + it.draws > 0 } }
            if (g.me != null && records.isNotEmpty()) {
                SheetLabel("Your record")
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    records.forEach { r ->
                        Column(Modifier.clip(RoundedCornerShape(14.dp)).background(Lotus.surface2).padding(horizontal = 12.dp, vertical = 6.dp)) {
                            Text("vs ${r.name}", color = Lotus.muted, fontSize = 12.sp, maxLines = 1)
                            Text("${r.wins}–${r.losses}" + if (r.draws > 0) "–${r.draws}" else "", color = Lotus.text, fontSize = 22.sp, style = LifeDigits.copy(shadow = null))
                        }
                    }
                }
            }

            Spacer(Modifier.height(16.dp))
            WideButton(if (m != null && matchWinner == null) "Next game" else "Rematch", TI.Redo, Lotus.gold, filled = true, onClick = a.next)
            Row(Modifier.fillMaxWidth().padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                WideButton("Table", TI.Menu, Lotus.text, modifier = Modifier.weight(1f), onClick = a.menu)
                if (deckId != null && mine != null) WideButton("Deck", TI.Stats, Lotus.text, modifier = Modifier.weight(1f)) { a.openDeck(deckId, mine.deck) }
                WideButton("Done", TI.Close, Lotus.text, modifier = Modifier.weight(1f), onClick = a.leave)
            }
        }
    }
}

/** Slides the card down by [f] of its height (it rises into place as [f] goes to 0). */
private fun Modifier.lowered(f: Float) = this.layout { measurable, constraints ->
    val p = measurable.measure(constraints)
    layout(p.width, p.height) { p.place(0, (p.height * f).toInt()) }
}

/** Where the finished game went: logging in a moment, logged, or waiting for a connection. */
@Composable
private fun LogCard(table: Table, status: LogStatus?, deckName: String, art: String?, a: EndActions, onDetails: () -> Unit) {
    val soon = status as? LogStatus.Soon
    val logged = table.logged
    Row(
        Modifier.fillMaxWidth().padding(top = 14.dp).clip(RoundedCornerShape(18.dp)).background(Lotus.surface2).padding(10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(48.dp).clip(RoundedCornerShape(12.dp)).background(Lotus.surface3)) {
            if (art != null) AsyncImage(model = art, contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
        }
        Column(Modifier.weight(1f).padding(start = 12.dp)) {
            val (text, color) = when {
                soon != null -> "Logging to $deckName…" to Lotus.text
                status is LogStatus.Refused -> "Not logged: ${status.message}" to Lotus.danger
                logged && status is LogStatus.Queued -> "Saved to $deckName · sends when online" to Lotus.text
                logged -> "Logged to $deckName" to Lotus.success
                table.logHandled -> "Not logged" to Lotus.muted
                else -> "Logging to $deckName…" to Lotus.text
            }
            Row(verticalAlignment = Alignment.CenterVertically) {
                if (logged && status !is LogStatus.Queued) TableIcon(TI.Check, null, Lotus.success, Modifier.padding(end = 4.dp).size(18.dp))
                Text(text, color = color, fontSize = 17.sp, style = TableName.copy(shadow = null), maxLines = 2, overflow = TextOverflow.Ellipsis)
            }
            if (soon != null) {
                // The grace period running down
                val left = remember(soon.ref) { Animatable(((soon.at - System.currentTimeMillis()).toFloat() / LOG_GRACE_MS).coerceIn(0f, 1f)) }
                LaunchedEffect(soon.ref) { left.animateTo(0f, tween(((soon.at - System.currentTimeMillis()).coerceAtLeast(0)).toInt(), easing = androidx.compose.animation.core.LinearEasing)) }
                LinearProgressIndicator(progress = { left.value }, color = Lotus.gold, trackColor = Lotus.surface3, modifier = Modifier.fillMaxWidth().padding(top = 6.dp))
            }
            Row(Modifier.padding(top = 2.dp)) {
                when {
                    soon != null -> {
                        LinkText("Log now", a.logNow)
                        LinkText("Don't log", a.undoLog)
                    }
                    logged -> {
                        LinkText("Add details", onDetails)
                        LinkText("Undo", a.undoLog)
                    }
                    table.logHandled -> LinkText("Log it", a.logNow)
                }
            }
        }
    }
}

@Composable
private fun LinkText(text: String, onClick: () -> Unit) {
    Text(
        text, color = Lotus.gold, fontSize = 16.sp, style = TableName.copy(shadow = null),
        modifier = Modifier.clip(RoundedCornerShape(8.dp)).clickable(onClick = onClick).padding(horizontal = 6.dp, vertical = 6.dp),
    )
}

/** A colour per player on the chart: their tones' accent, or a spread for players with none. */
private fun chartColor(colors: String, i: Int): Color =
    if (colors.isNotBlank()) accentFor(colors) else listOf(Color(0xFFFFD36B), Color(0xFF82B1FF), Color(0xFFFF8A80), Color(0xFFB9F6CA), Color(0xFFE1BEE7), Color(0xFF80DEEA), Color(0xFFFFCC80), Color(0xFFCFD8DC))[i % 8]

/** Life over the game, a line per player. */
@Composable
private fun LifeChart(table: Table, modifier: Modifier) {
    val g = table.game
    val series = remember(g) { lifeSeries(g) }
    val colors = g.players.mapIndexed { i, p -> chartColor(p.deckColors, i) }
    val grid = Lotus.border
    Canvas(modifier.clip(RoundedCornerShape(14.dp)).background(Lotus.surface2).padding(10.dp)) {
        val end = series.maxOf { s -> s.maxOf { it.first } }.coerceAtLeast(1)
        val top = series.maxOf { s -> s.maxOf { it.second } }.coerceAtLeast(1)
        val low = series.minOf { s -> s.minOf { it.second } }.coerceAtMost(0)
        fun x(t: Long) = size.width * t / end
        fun y(v: Int) = size.height * (1f - (v - low).toFloat() / (top - low))
        drawLine(grid, Offset(0f, y(0)), Offset(size.width, y(0)), strokeWidth = 2f)
        series.forEachIndexed { i, pts ->
            val path = Path()
            pts.forEachIndexed { k, (t, v) ->
                if (k == 0) path.moveTo(x(t), y(v)) else {
                    // Steps: life holds until it changes
                    path.lineTo(x(t), y(pts[k - 1].second))
                    path.lineTo(x(t), y(v))
                }
            }
            drawPath(path, colors[i], style = Stroke(width = 5f, cap = StrokeCap.Round, join = StrokeJoin.Round))
        }
    }
}

/** Result, tags, how it ended, mulligans, MVP cards and notes, added to the logged game. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ColumnScope.DetailsForm(result0: String, tags0: List<String>, how0: String, onSave: (LogExtras) -> Unit) {
    var result by rememberSaveable { mutableStateOf(result0) }
    var tags by rememberSaveable { mutableStateOf(tags0) }
    var how by rememberSaveable { mutableStateOf(how0) }
    var mulligans by rememberSaveable { mutableStateOf<Int?>(null) }
    var mvp by rememberSaveable { mutableStateOf("") }
    var notes by rememberSaveable { mutableStateOf("") }
    Segmented(listOf("win" to "Win", "loss" to "Loss", "draw" to "Draw"), result, { result = it }, Modifier.padding(top = 12.dp))
    FlowRow(Modifier.padding(top = 10.dp), horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        GAME_TAGS.forEach { (id, label) -> LotusChip(id in tags, label, { tags = if (id in tags) tags - id else tags + id }) }
    }
    OutlinedTextField(how, { how = it.take(500) }, label = { Text("How it ended") }, singleLine = true, modifier = Modifier.fillMaxWidth().padding(top = 10.dp))
    Row(Modifier.fillMaxWidth().padding(top = 10.dp), verticalAlignment = Alignment.CenterVertically) {
        Text("Mulligans", color = Lotus.text, fontSize = 15.sp, modifier = Modifier.weight(1f))
        if (mulligans == null) TextButton(onClick = { mulligans = 0 }) { Text("Add") }
        else Stepper(mulligans!!, { mulligans = it.coerceIn(0, 7) }, removable = false, min = 0, max = 7)
    }
    OutlinedTextField(
        mvp, { mvp = it }, label = { Text("MVP cards") }, placeholder = { Text("Comma between cards") }, singleLine = true,
        keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Words), modifier = Modifier.fillMaxWidth().padding(top = 6.dp),
    )
    OutlinedTextField(
        notes, { notes = it }, label = { Text("Notes") }, minLines = 2,
        keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences), modifier = Modifier.fillMaxWidth().padding(top = 6.dp),
    )
    WideButton("Save details", TI.Check, Lotus.gold, filled = true, modifier = Modifier.padding(top = 10.dp)) {
        onSave(LogExtras(result, tags, how, mulligans, mvp.split(',', '\n').map { it.trim() }.filter { it.isNotEmpty() }, notes))
    }
}

