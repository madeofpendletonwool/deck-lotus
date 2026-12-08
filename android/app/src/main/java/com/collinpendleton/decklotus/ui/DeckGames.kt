package com.collinpendleton.decklotus.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.collinpendleton.decklotus.data.Change
import com.collinpendleton.decklotus.data.LoggedGame
import com.collinpendleton.decklotus.data.OpponentSummary
import com.collinpendleton.decklotus.data.durationText
import com.collinpendleton.decklotus.data.record
import kotlinx.coroutines.CancellationException
import java.time.LocalDateTime
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.roundToInt

/**
 * The deck's record and its last few games, from its play log, with any logged at the table
 * and still waiting to be sent. [onPlay] opens the life counter with this deck.
 */
@Composable
fun DeckGamesCard(deckId: Int, onPlay: () -> Unit) {
    val deps = appDeps()
    val pendingAll by deps.table.pending.collectAsStateWithLifecycle()
    val pending = remember(pendingAll, deckId) { deps.table.pendingFor(pendingAll, deckId) }
    var games by remember(deckId) { mutableStateOf<List<LoggedGame>?>(null) }
    var failed by remember(deckId) { mutableStateOf(false) }
    var reload by remember { mutableIntStateOf(0) }
    LaunchedEffect(deckId) {
        deps.changes.events.collect { if (it is Change.Deck && (it.deckId == null || it.deckId == deckId)) reload++ }
    }
    LaunchedEffect(deckId, reload, pending.size) {
        try {
            games = deps.api.deckGames(deckId)
            failed = false
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            failed = true
        }
    }
    val list = games
    // An older server without play logs, or no connection before anything loaded: say nothing
    if (list == null && pending.isEmpty()) return

    Column(Modifier.fillMaxWidth().padding(top = 12.dp).clip(RoundedCornerShape(10.dp)).background(Lotus.surface).padding(14.dp)) {
        val r = record(list.orEmpty())
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text("Games", color = Lotus.text, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
                Text(
                    if (r.games == 0) "None logged yet" else "${r.wins}–${r.losses}" + (if (r.draws > 0) "–${r.draws}" else "") + " · " + plural(r.games, "game"),
                    color = Lotus.muted, fontSize = 12.sp,
                )
            }
            r.winRate?.let {
                Column(horizontalAlignment = Alignment.End) {
                    Text("${(it * 100).roundToInt()}%", color = Lotus.gold, fontSize = 22.sp, fontWeight = FontWeight.SemiBold)
                    Text("won", color = Lotus.muted, fontSize = 11.sp)
                }
            }
        }
        pending.forEach { p -> GameRow(p.result, p.opponents, "Waiting to send", p.turns, waiting = true) }
        list.orEmpty().take(5).forEach { g ->
            val line = listOfNotNull(
                dateLabel(g.playedAt),
                g.turns?.let { "turn $it" },
                g.durationSeconds?.takeIf { it > 0 }?.let { durationText(it) },
                g.gameNumber?.takeIf { g.matchId != null }?.let { "game $it of a match" },
            )
            GameRow(g.result, g.opponents, line.joinToString(" · "), turns = null)
        }
        if (failed && list == null) Text("Can't reach the server for this deck's games.", color = Lotus.muted, fontSize = 12.sp, modifier = Modifier.padding(top = 8.dp))
        TextButton(onClick = onPlay, modifier = Modifier.padding(top = 4.dp)) { Text("Play this deck") }
    }
}

@Composable
private fun GameRow(result: String, opponents: List<OpponentSummary>, date: String, turns: Int?, waiting: Boolean = false) {
    val (letter, color) = when (result) {
        "win" -> "W" to Lotus.success
        "loss" -> "L" to Lotus.danger
        else -> "D" to Lotus.text2
    }
    Row(Modifier.fillMaxWidth().padding(top = 10.dp), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(28.dp).clip(RoundedCornerShape(8.dp)).background(color.copy(alpha = if (waiting) 0.08f else 0.16f)), Alignment.Center) {
            Text(letter, color = if (waiting) color.copy(alpha = 0.6f) else color, fontSize = 13.sp, fontWeight = FontWeight.Bold, textAlign = TextAlign.Center)
        }
        Column(Modifier.weight(1f).padding(start = 10.dp)) {
            Text(
                opponents.joinToString(", ") { it.deck.ifBlank { it.name } }.ifEmpty { "No opponents named" },
                color = Lotus.text, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis,
            )
            Text(
                listOfNotNull(date, turns?.let { "turn $it" }).joinToString(" · "),
                color = if (waiting) Lotus.gold else Lotus.muted, fontSize = 12.sp, maxLines = 1,
            )
        }
    }
}

private fun plural(n: Int, word: String) = if (n == 1) "1 $word" else "$n ${word}s"

private val dateOut = DateTimeFormatter.ofPattern("MMM d", Locale.US)

/** "Dec 3" from the server's UTC "2026-12-03 19:30:00", in the phone's time zone. */
private fun dateLabel(playedAt: String?): String = try {
    LocalDateTime.parse(playedAt!!.replace(' ', 'T')).atOffset(ZoneOffset.UTC).atZoneSameInstant(ZoneId.systemDefault()).format(dateOut)
} catch (_: Exception) {
    ""
}
