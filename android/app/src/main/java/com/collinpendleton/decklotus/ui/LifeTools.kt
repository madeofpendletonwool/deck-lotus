package com.collinpendleton.decklotus.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.waitForUpOrCancellation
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
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil3.compose.AsyncImage
import com.collinpendleton.decklotus.data.CounterAction
import com.collinpendleton.decklotus.data.CounterKind
import com.collinpendleton.decklotus.data.DayNight
import com.collinpendleton.decklotus.data.GAME_TAGS
import com.collinpendleton.decklotus.data.GameState
import com.collinpendleton.decklotus.data.LifeEvent
import com.collinpendleton.decklotus.data.LogExtras
import com.collinpendleton.decklotus.data.Table
import com.collinpendleton.decklotus.data.clockText
import com.collinpendleton.decklotus.data.commanderKey
import com.collinpendleton.decklotus.data.durationText
import com.collinpendleton.decklotus.data.matchSoFar
import com.collinpendleton.decklotus.data.summarize
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlin.random.Random

// ---------------------------------------------------------------------------------------------
// One player's counters
// ---------------------------------------------------------------------------------------------

/** A player's counters and statuses, turned to face them. */
@Composable
fun PlayerSheet(i: Int, g: GameState, rotation: Int, onAction: (CounterAction) -> Unit, onClose: () -> Unit) {
    val p = g.players.getOrNull(i) ?: return
    var lifeToo by rememberSaveable { mutableStateOf(true) }
    Box(
        Modifier.fillMaxSize().background(Color.Black.copy(alpha = 0.6f))
            .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null, onClick = onClose),
    ) {
        Rotated(rotation) {
            Box(Modifier.fillMaxSize().padding(14.dp), Alignment.Center) {
                Column(
                    Modifier.widthIn(max = 460.dp).fillMaxWidth().clip(RoundedCornerShape(24.dp)).background(Lotus.surface)
                        .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null) {}
                        .verticalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 12.dp),
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Box(Modifier.size(14.dp).clip(CircleShape).background(playerColor(p.color)))
                        Column(Modifier.weight(1f).padding(start = 10.dp)) {
                            Text(p.name, color = Lotus.text, fontSize = 18.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            Text("Life ${p.life}", color = Lotus.muted, fontSize = 13.sp)
                        }
                        IconButton(onClick = onClose) { Icon(Icons.Default.Close, "Close", tint = Lotus.text2) }
                    }

                    if (g.commander && g.players.size > 1) {
                        SheetLabel("Commander damage taken", "21 from one commander is lethal")
                        g.players.forEachIndexed { from, o ->
                            if (from == i) return@forEachIndexed
                            val whiches = if (o.partner) listOf(0, 1) else listOf(0)
                            whiches.forEach { which ->
                                val v = p.commanderDamage[commanderKey(from, which)] ?: 0
                                CountRow(
                                    label = o.name + if (o.partner) (if (which == 0) " · first" else " · partner") else "",
                                    sub = o.deck.takeIf { it.isNotBlank() && which == 0 },
                                    value = v, dot = playerColor(o.color), warn = v >= 15,
                                ) { d -> onAction(CounterAction.CommanderDamage(i, from, which, d, lifeToo)) }
                            }
                        }
                        Row(Modifier.padding(top = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                            LotusChip(lifeToo, "Also take life", { lifeToo = !lifeToo })
                        }
                    }

                    SheetLabel("Counters", null)
                    CounterKind.entries.forEach { k ->
                        val v = p.counter(k)
                        CountRow(
                            label = k.label,
                            sub = when (k) {
                                CounterKind.POISON -> "10 is lethal"
                                CounterKind.TAX -> if (v > 0) "Casts $v · costs {${v * 2}} more" else "Times cast from the command zone"
                                else -> null
                            },
                            value = if (k == CounterKind.TAX) v * 2 else v, warn = k == CounterKind.POISON && v >= 7,
                        ) { d -> onAction(CounterAction.Count(i, k, d)) }
                    }
                    CountRow("The Ring tempts you", if (p.ring > 0) "Level ${p.ring.coerceAtMost(4)}" else "Times tempted", p.ring) { d -> onAction(CounterAction.Ring(i, d)) }

                    SheetLabel("Status", null)
                    @OptIn(ExperimentalLayoutApi::class)
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        LotusChip(g.monarch == i, "The Monarch", { onAction(CounterAction.Monarch(if (g.monarch == i) null else i)) }, leading = LotusIcons.Crown)
                        LotusChip(g.initiative == i, "The Initiative", { onAction(CounterAction.Initiative(if (g.initiative == i) null else i)) }, leading = LotusIcons.Door)
                        LotusChip(p.blessing, "City's blessing", { onAction(CounterAction.Blessing(i, !p.blessing)) })
                    }
                    Spacer(Modifier.height(16.dp))
                    if (p.conceded) {
                        OutlinedButton(onClick = { onAction(CounterAction.Concede(i, false)) }, modifier = Modifier.fillMaxWidth()) { Text("Back in the game") }
                    } else {
                        OutlinedButton(
                            onClick = { onAction(CounterAction.Concede(i)); onClose() }, modifier = Modifier.fillMaxWidth(),
                            colors = ButtonDefaults.outlinedButtonColors(contentColor = Lotus.danger),
                        ) { Text("Concede") }
                    }
                }
            }
        }
    }
}

@Composable
private fun SheetLabel(title: String, hint: String?) {
    Row(Modifier.fillMaxWidth().padding(top = 16.dp, bottom = 4.dp), verticalAlignment = Alignment.Bottom) {
        Text(title, color = Lotus.text2, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
        hint?.let { Text(it, color = Lotus.muted, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(start = 8.dp)) }
    }
}

/** A counter with big − and + buttons. [onStep] gets −1 or +1. */
@Composable
private fun CountRow(label: String, sub: String?, value: Int, dot: Color? = null, warn: Boolean = false, onStep: (Int) -> Unit) {
    Row(Modifier.fillMaxWidth().heightIn(min = 54.dp).padding(vertical = 2.dp), verticalAlignment = Alignment.CenterVertically) {
        dot?.let { Box(Modifier.padding(end = 10.dp).size(10.dp).clip(CircleShape).background(it)) }
        Column(Modifier.weight(1f)) {
            Text(label, color = Lotus.text, fontSize = 15.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            sub?.let { Text(it, color = Lotus.muted, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis) }
        }
        RoundStep("−", value > 0) { onStep(-1) }
        Text(
            "$value", color = if (warn) Lotus.danger else Lotus.text, fontSize = 20.sp, fontWeight = FontWeight.Bold,
            textAlign = TextAlign.Center, modifier = Modifier.width(46.dp),
        )
        RoundStep("+", true) { onStep(1) }
    }
}

/** A round − or + button; holding it keeps stepping. */
@Composable
private fun RoundStep(text: String, enabled: Boolean, onClick: () -> Unit) {
    val haptic = LocalHapticFeedback.current
    val scope = rememberCoroutineScope()
    val step by rememberUpdatedState(onClick)
    Box(
        Modifier.size(44.dp).clip(CircleShape).background(Lotus.surface2)
            .pointerInput(enabled) {
                if (!enabled) return@pointerInput
                awaitEachGesture {
                    awaitFirstDown()
                    step()
                    haptic.performHapticFeedback(HapticFeedbackType.VirtualKey)
                    val repeat = scope.launch {
                        delay(400)
                        while (isActive) {
                            step()
                            haptic.performHapticFeedback(HapticFeedbackType.VirtualKey)
                            delay(110)
                        }
                    }
                    waitForUpOrCancellation()
                    repeat.cancel()
                }
            },
        Alignment.Center,
    ) { Text(text, color = if (enabled) Lotus.text else Lotus.muted, fontSize = 22.sp, fontWeight = FontWeight.Medium) }
}

// ---------------------------------------------------------------------------------------------
// The pause menu
// ---------------------------------------------------------------------------------------------

/** What the table menu can do; each closes the menu where that makes sense. */
class TableMenuActions(
    val resume: () -> Unit,
    val undo: () -> Unit,
    val act: (CounterAction) -> Unit,
    val pickFirst: () -> Unit,
    val setClock: (Boolean) -> Unit,
    val newGame: () -> Unit,
    val changePlayers: () -> Unit,
    val leave: () -> Unit,
)

/** The menu behind the middle button: tools, history and ending the game. Upright, for whoever holds the phone. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun TableMenu(table: Table, now: Long, a: TableMenuActions) {
    val g = table.game
    var confirmEnd by rememberSaveable { mutableStateOf(false) }
    Column(Modifier.fillMaxSize().background(Lotus.bg).systemBarsPadding()) {
        Row(Modifier.fillMaxWidth().padding(start = 20.dp, end = 8.dp, top = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text("Paused", color = Lotus.text, fontSize = 24.sp, fontWeight = FontWeight.SemiBold)
                Text(
                    listOfNotNull(
                        "${g.players.size} players",
                        g.round.takeIf { it > 0 }?.let { "round $it" },
                        durationText((((g.endedAt ?: now) - g.startedAt) / 1000)),
                        g.match?.let { "game ${it.game} of ${it.bestOf}" },
                    ).joinToString(" · "),
                    color = Lotus.muted, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis,
                )
            }
            IconButton(onClick = a.resume) { Icon(Icons.Default.Close, "Resume", tint = Lotus.text) }
        }
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(horizontal = 16.dp)) {
            Button(
                onClick = a.resume, modifier = Modifier.fillMaxWidth().padding(top = 12.dp).height(52.dp),
                colors = ButtonDefaults.buttonColors(containerColor = Lotus.gold, contentColor = Lotus.onGold),
            ) { Text(if (g.over) "Back to the table" else "Resume", fontSize = 16.sp) }

            g.match?.let { m ->
                Panel(Modifier.padding(top = 12.dp), padding = androidx.compose.foundation.layout.PaddingValues(14.dp)) {
                    Text("Best of ${m.bestOf}", color = Lotus.text2, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                    Text(
                        g.players.mapIndexed { idx, p -> "${p.name} ${m.wins(idx)}" }.joinToString("  ·  "),
                        color = Lotus.text, fontSize = 16.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis,
                    )
                }
            }

            MenuLabel("Tools")
            Dice()
            FlowRow(Modifier.fillMaxWidth().padding(top = 10.dp), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Tile(LotusIcons.Undo, if (table.canUndo) "Undo" else "Nothing to undo", enabled = table.canUndo, onClick = a.undo)
                if (!g.over) Tile(LotusIcons.Die, if (g.round > 0) "New first player" else "Who goes first", onClick = a.pickFirst)
                Tile(LotusIcons.Timer, if (g.clock) "Clock on" else "Clock off", selected = g.clock) { a.setClock(!g.clock) }
                Tile(
                    when (g.dayNight) { DayNight.NIGHT -> LotusIcons.Moon; else -> LotusIcons.Sun },
                    when (g.dayNight) { null -> "Day / night"; DayNight.DAY -> "It's day"; DayNight.NIGHT -> "It's night" },
                    selected = g.dayNight != null,
                ) {
                    a.act(CounterAction.SetDayNight(when (g.dayNight) { null -> DayNight.DAY; DayNight.DAY -> DayNight.NIGHT; DayNight.NIGHT -> null }))
                }
            }
            if (!g.over) {
                Row(Modifier.fillMaxWidth().padding(top = 12.dp).clip(RoundedCornerShape(16.dp)).background(Lotus.surface).padding(start = 14.dp, end = 6.dp, top = 4.dp, bottom = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text("Storm count", color = Lotus.text, fontSize = 15.sp)
                        Text("Spells cast this turn; resets when the turn passes", color = Lotus.muted, fontSize = 12.sp, maxLines = 2)
                    }
                    Stepper(g.storm, { a.act(CounterAction.Storm(it - g.storm)) }, removable = false, min = 0)
                }
                if (g.round == 0) {
                    MenuLabel("Who goes first")
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        g.players.forEachIndexed { idx, p -> if (p.alive) LotusChip(false, p.name, { a.act(CounterAction.FirstPlayer(idx)); a.resume() }) }
                    }
                }
            }

            MenuLabel("Life history")
            History(g)

            if (!g.over) {
                MenuLabel("End the game")
                if (!confirmEnd) {
                    OutlinedButton(onClick = { confirmEnd = true }, modifier = Modifier.fillMaxWidth()) { Text("Pick a winner or call a draw") }
                } else {
                    Text("Who won?", color = Lotus.text2, fontSize = 13.sp, modifier = Modifier.padding(bottom = 6.dp))
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        g.players.forEachIndexed { idx, p -> if (p.alive) LotusChip(false, p.name, { a.act(CounterAction.End(idx)); a.resume() }) }
                        LotusChip(false, "Draw", { a.act(CounterAction.End(null)); a.resume() })
                    }
                    g.me?.takeIf { g.players[it].alive }?.let { me ->
                        TextButton(onClick = { a.act(CounterAction.Concede(me)); a.resume() }, modifier = Modifier.padding(top = 4.dp)) {
                            Text("I concede", color = Lotus.danger)
                        }
                    }
                }
            }

            MenuLabel("Game")
            Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(Lotus.surface)) {
                MenuRow(if (g.match != null && g.over && g.matchSoFar()?.finished == false) "Next game of the match" else "New game, same players", a.newGame)
                HorizontalDivider(color = Lotus.border)
                MenuRow("Change players or life", a.changePlayers)
                HorizontalDivider(color = Lotus.border)
                MenuRow(if (g.over) "Leave the counter" else "Leave, keep this game for later", a.leave)
            }
            Spacer(Modifier.height(28.dp))
        }
    }
}

@Composable
private fun MenuLabel(text: String) {
    Text(text, color = Lotus.text2, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(top = 22.dp, bottom = 8.dp))
}

@Composable
private fun MenuRow(text: String, onClick: () -> Unit) {
    Text(
        text, color = Lotus.text, fontSize = 15.sp, maxLines = 1, overflow = TextOverflow.Ellipsis,
        modifier = Modifier.fillMaxWidth().clickable(onClick = onClick).padding(horizontal = 16.dp, vertical = 15.dp),
    )
}

@Composable
private fun Tile(icon: ImageVector, label: String, enabled: Boolean = true, selected: Boolean = false, onClick: () -> Unit) {
    Row(
        Modifier.height(44.dp).clip(RoundedCornerShape(14.dp))
            .background(if (selected) Lotus.goldSoft else Lotus.surface)
            .border(1.dp, if (selected) Color.Transparent else Lotus.border, RoundedCornerShape(14.dp))
            .clickable(enabled = enabled, onClick = onClick).padding(horizontal = 14.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        val c = when { !enabled -> Lotus.muted; selected -> Lotus.gold; else -> Lotus.text }
        Icon(icon, null, tint = c, modifier = Modifier.size(20.dp))
        Text(label, color = c, fontSize = 14.sp, fontWeight = FontWeight.Medium, maxLines = 1, modifier = Modifier.padding(start = 8.dp))
    }
}

/** A d6, a d20 and a coin, with a quick roll. */
@Composable
private fun Dice() {
    // What was rolled ("d6", "d20", "coin") and the result; the tumble is a few quick faces
    var kind by rememberSaveable { mutableStateOf<String?>(null) }
    var shown by rememberSaveable { mutableStateOf("") }
    var rolls by rememberSaveable { mutableIntStateOf(0) }
    val haptic = LocalHapticFeedback.current
    fun face(k: String) = when (k) {
        "d6" -> "${Random.nextInt(1, 7)}"
        "d20" -> "${Random.nextInt(1, 21)}"
        else -> if (Random.nextBoolean()) "Heads" else "Tails"
    }
    LaunchedEffect(rolls) {
        val k = kind ?: return@LaunchedEffect
        if (rolls == 0) return@LaunchedEffect
        repeat(6) { shown = face(k); delay(45L + it * 12) }
        shown = face(k)
        haptic.performHapticFeedback(HapticFeedbackType.LongPress)
    }
    Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(Lotus.surface).padding(10.dp), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(64.dp).clip(RoundedCornerShape(14.dp)).background(Lotus.surface2), Alignment.Center) {
            Text(
                shown.ifEmpty { "–" }, color = Lotus.text, fontSize = if (shown.length > 2) 15.sp else 28.sp, fontWeight = FontWeight.Bold,
                maxLines = 1, textAlign = TextAlign.Center,
            )
        }
        Column(Modifier.weight(1f).padding(start = 12.dp)) {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                listOf("d6" to "Roll d6", "d20" to "Roll d20", "coin" to "Flip").forEach { (k, label) ->
                    Box(
                        Modifier.weight(1f).height(40.dp).clip(RoundedCornerShape(12.dp)).background(if (kind == k) Lotus.goldSoft else Lotus.surface2)
                            .clickable { kind = k; rolls++ },
                        Alignment.Center,
                    ) { Text(label, color = if (kind == k) Lotus.gold else Lotus.text, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, maxLines = 1) }
                }
            }
            Text(
                when (kind) { null -> "Dice and a coin"; "coin" -> "Coin flip"; else -> kind!!.uppercase() },
                color = Lotus.muted, fontSize = 12.sp, modifier = Modifier.padding(top = 6.dp),
            )
        }
    }
}

/** The life changes so far, newest first. */
@Composable
private fun History(g: GameState) {
    if (g.log.isEmpty()) {
        Text("Nothing yet. Every change to life and counters shows here.", color = Lotus.muted, fontSize = 13.sp)
        return
    }
    Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(Lotus.surface).padding(vertical = 4.dp)) {
        g.log.asReversed().take(60).forEach { e -> HistoryRow(g, e) }
        if (g.log.size > 60) Text("and ${g.log.size - 60} earlier", color = Lotus.muted, fontSize = 12.sp, modifier = Modifier.padding(14.dp, 6.dp))
    }
}

@Composable
private fun HistoryRow(g: GameState, e: LifeEvent) {
    val p = g.players.getOrNull(e.player) ?: return
    Row(Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 7.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(clockText(e.at), color = Lotus.muted, fontSize = 12.sp, modifier = Modifier.width(48.dp))
        Box(Modifier.size(8.dp).clip(CircleShape).background(playerColor(p.color)))
        Text(eventText(g, e), color = Lotus.text, fontSize = 14.sp, maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f).padding(start = 8.dp))
        val good = if (e.kind == "life") e.delta > 0 else e.delta < 0
        Text(
            (if (e.delta > 0) "+" else "−") + kotlin.math.abs(e.delta), color = if (good) Lotus.success else Lotus.danger,
            fontSize = 14.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(start = 8.dp),
        )
    }
}

/** "Bob: life 35", "Bob: 6 from Alice's commander (12)". */
fun eventText(g: GameState, e: LifeEvent): String {
    val who = g.players.getOrNull(e.player)?.name ?: "Player ${e.player + 1}"
    return when (e.kind) {
        "life" -> "$who · life ${e.value}"
        "commander" -> {
            val from = e.from?.let { g.players.getOrNull(it) }
            val whose = from?.let { "${it.name}'s ${if (it.partner && e.which == 1) "partner" else "commander"}" } ?: "a commander"
            "$who · from $whose, ${e.value} total"
        }
        else -> "$who · ${CounterKind.entries.firstOrNull { it.name.lowercase() == e.kind }?.label?.lowercase() ?: e.kind} ${e.value}"
    }
}

// ---------------------------------------------------------------------------------------------
// Game over
// ---------------------------------------------------------------------------------------------

/**
 * Who won, with undo in reach, and the play-log form filled in from the counter: one tap logs
 * it. [deckName] null: nothing to log to.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun GameOverCard(
    table: Table,
    deckName: String?,
    deckArt: String?,
    waiting: Boolean,
    onUndo: () -> Unit,
    onLog: (LogExtras) -> Unit,
    onSkip: () -> Unit,
    onNext: () -> Unit,
    onMenu: () -> Unit,
    onLeave: () -> Unit,
) {
    val g = table.game
    val ending = g.ending ?: return
    val summary = remember(g) { summarize(g) }
    val winner = ending.winner?.let { g.players.getOrNull(it) }
    val title = when {
        ending.draw -> "Draw"
        ending.winner == g.me && g.me != null -> "You win"
        else -> "${winner?.name ?: "Someone"} wins"
    }
    val m = g.match
    val matchWinner = g.matchSoFar()?.winner()
    Box(
        Modifier.fillMaxSize().background(Color.Black.copy(alpha = 0.55f)).systemBarsPadding()
            .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null) {},
        Alignment.Center,
    ) {
        Column(
            Modifier.padding(16.dp).widthIn(max = 480.dp).fillMaxWidth().clip(RoundedCornerShape(26.dp)).background(Lotus.surface)
                .verticalScroll(rememberScrollState()).padding(18.dp),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                winner?.let { Box(Modifier.size(14.dp).clip(CircleShape).background(playerColor(it.color))) }
                Column(Modifier.weight(1f).padding(start = if (winner != null) 10.dp else 0.dp)) {
                    Text(title, color = Lotus.text, fontSize = 26.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text(
                        listOfNotNull(
                            g.round.takeIf { it > 0 }?.let { "Round $it" },
                            durationText(((g.endedAt ?: g.startedAt) - g.startedAt) / 1000),
                            m?.let { "game ${it.game}" },
                        ).joinToString(" · "),
                        color = Lotus.muted, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis,
                    )
                }
                if (table.canUndo) {
                    TextButton(onClick = onUndo) {
                        Icon(LotusIcons.Undo, null, Modifier.size(18.dp))
                        Text("Undo", modifier = Modifier.padding(start = 6.dp))
                    }
                }
            }
            if (m != null) {
                val wins = g.players.mapIndexed { i, p -> p.name to (m.wins(i) + if (ending.winner == i) 1 else 0) }
                Text(
                    (matchWinner?.let { "${g.players[it].name} wins the match · " } ?: "Match · ") + wins.joinToString("  ") { "${it.first} ${it.second}" },
                    color = Lotus.gold, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(top = 8.dp),
                    maxLines = 2, overflow = TextOverflow.Ellipsis,
                )
            }

            if (summary != null && deckName != null) {
                HorizontalDivider(color = Lotus.border, modifier = Modifier.padding(vertical = 14.dp))
                if (table.logHandled) {
                    Text(
                        when {
                            !table.logged -> "Not logged"
                            waiting -> "Saved on the phone. It goes to $deckName's play log when you're back online."
                            else -> "Logged to $deckName"
                        },
                        color = if (table.logged && !waiting) Lotus.success else Lotus.text2, fontSize = 14.sp,
                    )
                } else {
                    LogForm(summary.result, summary.tags, summary.how, deckName, deckArt, table.logged, onLog, onSkip, opponents = summary.opponents.size, seat = summary.seat, turns = summary.turns)
                }
            }

            Row(Modifier.fillMaxWidth().padding(top = 16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                val nextLabel = when {
                    m != null && matchWinner == null -> "Next game"
                    else -> "Rematch"
                }
                Button(
                    onClick = onNext, modifier = Modifier.weight(1f).height(48.dp),
                    colors = ButtonDefaults.buttonColors(containerColor = if (summary != null && deckName != null && !table.logHandled) Lotus.surface3 else Lotus.gold, contentColor = if (summary != null && deckName != null && !table.logHandled) Lotus.text else Lotus.onGold),
                ) { Text(nextLabel, maxLines = 1) }
                OutlinedButton(onClick = onMenu, modifier = Modifier.height(48.dp)) { Text("Menu") }
                OutlinedButton(onClick = onLeave, modifier = Modifier.height(48.dp)) { Text("Done") }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ColumnScope.LogForm(
    result0: String, tags0: List<String>, how0: String, deckName: String, deckArt: String?, loggedBefore: Boolean,
    onLog: (LogExtras) -> Unit, onSkip: () -> Unit, opponents: Int, seat: Int?, turns: Int?,
) {
    var result by rememberSaveable { mutableStateOf(result0) }
    var tags by rememberSaveable { mutableStateOf(tags0) }
    var how by rememberSaveable { mutableStateOf(how0) }
    var more by rememberSaveable { mutableStateOf(false) }
    var mulligans by rememberSaveable { mutableStateOf<Int?>(null) }
    var mvp by rememberSaveable { mutableStateOf("") }
    var notes by rememberSaveable { mutableStateOf("") }

    Row(verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(44.dp).clip(RoundedCornerShape(10.dp)).background(Lotus.surface2)) {
            AsyncImage(model = deckArt, contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
        }
        Column(Modifier.weight(1f).padding(start = 12.dp)) {
            Text("Log to $deckName", color = Lotus.text, fontSize = 16.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(
                listOfNotNull(
                    if (opponents == 1) "1 opponent" else "$opponents opponents",
                    seat?.let { "seat $it" },
                    turns?.let { "turn $it" },
                ).joinToString(" · "),
                color = Lotus.muted, fontSize = 12.sp,
            )
        }
    }
    Segmented(listOf("win" to "Win", "loss" to "Loss", "draw" to "Draw"), result, { result = it }, Modifier.padding(top = 12.dp))
    FlowRow(Modifier.padding(top = 10.dp), horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        // The tags the counter picked first, then the rest when asked for
        val shown = if (more) GAME_TAGS else GAME_TAGS.filter { it.first in tags || it.first in setOf("combat", "combo", "commander-damage") }
        shown.forEach { (id, label) ->
            LotusChip(id in tags, label, { tags = if (id in tags) tags - id else tags + id })
        }
    }
    if (more) {
        OutlinedTextField(
            value = how, onValueChange = { how = it.take(500) }, label = { Text("How it ended") }, singleLine = true,
            modifier = Modifier.fillMaxWidth().padding(top = 10.dp),
        )
        Row(Modifier.fillMaxWidth().padding(top = 10.dp), verticalAlignment = Alignment.CenterVertically) {
            Text("Mulligans", color = Lotus.text, fontSize = 15.sp, modifier = Modifier.weight(1f))
            if (mulligans == null) TextButton(onClick = { mulligans = 0 }) { Text("Add") }
            else Stepper(mulligans!!, { mulligans = it.coerceIn(0, 7) }, removable = false, min = 0, max = 7)
        }
        OutlinedTextField(
            value = mvp, onValueChange = { mvp = it }, label = { Text("MVP cards") }, placeholder = { Text("Comma between cards") }, singleLine = true,
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Words),
            modifier = Modifier.fillMaxWidth().padding(top = 6.dp),
        )
        OutlinedTextField(
            value = notes, onValueChange = { notes = it }, label = { Text("Notes") }, minLines = 2,
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
            modifier = Modifier.fillMaxWidth().padding(top = 6.dp),
        )
    } else {
        Text(
            how, color = Lotus.text2, fontSize = 13.sp, maxLines = 2, overflow = TextOverflow.Ellipsis,
            modifier = Modifier.padding(top = 8.dp),
        )
    }
    if (loggedBefore) Text("This game was logged once already; saving logs it again.", color = Lotus.gold, fontSize = 12.sp, modifier = Modifier.padding(top = 8.dp))
    Row(Modifier.fillMaxWidth().padding(top = 12.dp), verticalAlignment = Alignment.CenterVertically) {
        TextButton(onClick = { more = !more }) { Text(if (more) "Fewer details" else "More details") }
        Spacer(Modifier.weight(1f))
        TextButton(onClick = onSkip) { Text("Skip", color = Lotus.text2) }
        Button(
            onClick = { onLog(LogExtras(result, tags, how, mulligans, mvp.split(',', '\n').map { it.trim() }.filter { it.isNotEmpty() }, notes)) },
            colors = ButtonDefaults.buttonColors(containerColor = Lotus.gold, contentColor = Lotus.onGold), modifier = Modifier.height(44.dp),
        ) { Text("Save game") }
    }
}
