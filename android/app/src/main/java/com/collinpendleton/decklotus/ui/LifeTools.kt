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
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.isImeVisible
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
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
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.collinpendleton.decklotus.data.CLOCK_PRESETS
import com.collinpendleton.decklotus.data.CounterAction
import com.collinpendleton.decklotus.data.CounterKind
import com.collinpendleton.decklotus.data.DayNight
import com.collinpendleton.decklotus.data.END_HOWS
import com.collinpendleton.decklotus.data.GameState
import com.collinpendleton.decklotus.data.OutReason
import com.collinpendleton.decklotus.data.key
import com.collinpendleton.decklotus.data.LifeEvent
import com.collinpendleton.decklotus.data.MAX_SEATS
import com.collinpendleton.decklotus.data.MIN_SEATS
import com.collinpendleton.decklotus.data.Setup
import com.collinpendleton.decklotus.data.Table
import com.collinpendleton.decklotus.data.TableFormat
import com.collinpendleton.decklotus.data.clockText
import com.collinpendleton.decklotus.data.commanderKey
import com.collinpendleton.decklotus.data.durationText
import com.collinpendleton.decklotus.data.playedMs
import com.collinpendleton.decklotus.data.matchSoFar
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

// ---------------------------------------------------------------------------------------------
// Sheets that face a player
// ---------------------------------------------------------------------------------------------

/** A card over the table, turned [rotation] to face whoever it's for; tapping outside closes it. */
@Composable
fun FacingSheet(rotation: Int, onClose: () -> Unit, content: @Composable ColumnScope.() -> Unit) {
    Box(
        Modifier.fillMaxSize().background(Color.Black.copy(alpha = 0.6f))
            .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null, onClick = onClose),
    ) {
        // The keyboard only comes upright: while it's up, the sheet turns to face it (and sits above it)
        @OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
        val typing = androidx.compose.foundation.layout.WindowInsets.isImeVisible
        Rotated(if (typing) 0 else rotation, if (typing) Modifier.imePadding() else Modifier) {
            Box(Modifier.fillMaxSize().padding(12.dp), Alignment.Center) {
                Column(
                    Modifier.widthIn(max = 480.dp).fillMaxWidth().clip(RoundedCornerShape(26.dp)).background(Lotus.surface)
                        .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null) {}
                        .verticalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 12.dp),
                    content = content,
                )
            }
        }
    }
}

@Composable
fun SheetHeader(title: String, sub: String?, onClose: () -> Unit, lead: @Composable (() -> Unit)? = null) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        lead?.invoke()
        Column(Modifier.weight(1f).padding(start = if (lead != null) 10.dp else 0.dp)) {
            Text(title, color = Lotus.text, fontSize = 24.sp, style = TableName.copy(shadow = null), maxLines = 1, overflow = TextOverflow.Ellipsis)
            sub?.let { Text(it, color = Lotus.muted, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis) }
        }
        Box(Modifier.size(44.dp).clip(CircleShape).clickable(onClick = onClose), Alignment.Center) { TableIcon(TI.Close, "Close", Lotus.text2, Modifier.size(22.dp)) }
    }
}

@Composable
fun SheetLabel(title: String, hint: String? = null) {
    Row(Modifier.fillMaxWidth().padding(top = 16.dp, bottom = 4.dp), verticalAlignment = Alignment.Bottom) {
        Text(title.uppercase(), color = Lotus.text2, fontSize = 13.sp, letterSpacing = 0.8.sp, style = TableName.copy(shadow = null))
        hint?.let { Text(it, color = Lotus.muted, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(start = 8.dp)) }
    }
}

/** A player's counters, statuses and dice. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun PlayerSheet(i: Int, g: GameState, rotation: Int, onAction: (CounterAction) -> Unit, onRoll: (String) -> Unit, onClose: () -> Unit) {
    val p = g.players.getOrNull(i) ?: return
    var lifeToo by rememberSaveable { mutableStateOf(true) }
    FacingSheet(rotation, onClose) {
        SheetHeader(p.name, "Life ${p.life}" + (p.deckLabel.takeIf { it.isNotBlank() }?.let { " · $it" } ?: ""), onClose)

        // Dice and a coin: the result shows in this panel
        Row(Modifier.fillMaxWidth().padding(top = 10.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            listOf(Triple("d6", TI.D6, "Roll d6"), Triple("d20", TI.D20, "Roll d20"), Triple("coin", TI.Coin, "Flip")).forEach { (k, icon, label) ->
                Row(
                    Modifier.weight(1f).height(46.dp).clip(RoundedCornerShape(14.dp)).background(Lotus.surface2).clickable { onRoll(k) },
                    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.Center,
                ) {
                    TableIcon(icon, null, Lotus.text, Modifier.size(20.dp))
                    Text(label, color = Lotus.text, fontSize = 16.sp, style = TableName.copy(shadow = null), modifier = Modifier.padding(start = 6.dp))
                }
            }
        }

        if (g.commander && g.players.size > 1 && !p.out.let { it != null && g.over }) {
            SheetLabel("Commander damage taken", "21 from one is lethal")
            g.players.forEachIndexed { from, o ->
                if (from == i) return@forEachIndexed
                (if (o.partner) listOf(0, 1) else listOf(0)).forEach { which ->
                    val v = p.commanderDamage[commanderKey(from, which)] ?: 0
                    CountRow(
                        icon = TI.Commander,
                        label = o.name + if (o.partner && o.commanderName(which) == null) (if (which == 0) " · first" else " · partner") else "",
                        sub = o.commanderName(which),
                        value = v, tint = accentFor(if (which == 1 && o.partnerColors.isNotEmpty()) o.partnerColors else o.deckColors), warn = v >= 16,
                    ) { d -> onAction(CounterAction.CommanderDamage(i, from, which, d, lifeToo)) }
                }
            }
            LotusChip(lifeToo, "Also take life", { lifeToo = !lifeToo }, Modifier.padding(top = 4.dp))
        }

        SheetLabel("Counters")
        CounterKind.entries.forEach { k ->
            if (k == CounterKind.TAX2 && !p.partner) return@forEach
            if ((k == CounterKind.TAX || k == CounterKind.TAX2) && !g.commander) return@forEach
            val v = p.counter(k)
            CountRow(
                icon = k.icon(),
                label = k.label,
                sub = when (k) {
                    CounterKind.POISON -> "${g.poisonOut} is lethal"
                    CounterKind.STORM -> "Spells cast this turn"
                    CounterKind.TAX, CounterKind.TAX2 -> if (v > 0) "Cast $v · costs {${v * 2}} more" else "Times cast from the command zone"
                    else -> null
                },
                value = if (k == CounterKind.TAX || k == CounterKind.TAX2) v * 2 else v, warn = k == CounterKind.POISON && v >= g.poisonOut - 3,
            ) { d -> onAction(CounterAction.Count(i, k, d)) }
        }
        p.counter(CounterKind.STORM).takeIf { it > 0 }?.let { v -> LotusChip(false, "Reset storm", { onAction(CounterAction.Count(i, CounterKind.STORM, -v)) }, leading = TI.Storm.vector) }
        CountRow(TI.Ring, "The Ring tempts you", if (p.ring > 0) "Level ${p.ring.coerceAtMost(4)}" else "Times tempted", p.ring) { d -> onAction(CounterAction.Ring(i, d)) }

        SheetLabel("Status")
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            if (p.alive) {
                StatusTile(if (g.monarch == i) TI.MonarchOn else TI.Monarch, "The Monarch", g.monarch == i) { onAction(CounterAction.Monarch(if (g.monarch == i) null else i)); onClose() }
                StatusTile(if (g.initiative == i) TI.InitiativeOn else TI.Initiative, "The Initiative", g.initiative == i) { onAction(CounterAction.Initiative(if (g.initiative == i) null else i)); onClose() }
            }
            if (p.alive && !g.over && !g.tracksTurns) StatusTile(TI.FirstPlayer, "Went first", g.first == i) { onAction(CounterAction.FirstPlayer(i)) }
            StatusTile(if (p.blessing) TI.BlessingOn else TI.Blessing, "City's blessing", p.blessing) { onAction(CounterAction.Blessing(i, !p.blessing)) }
        }
        Spacer(Modifier.height(16.dp))
        if (!g.over) {
            if (!p.alive) {
                WideButton("Bring back", TI.Undo, Lotus.text) { onAction(CounterAction.Revive(i)) }
            } else {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    WideButton("Concede", TI.Concede, Lotus.danger, modifier = Modifier.weight(1f)) { onAction(CounterAction.Concede(i)); onClose() }
                    WideButton("Knock out", TI.Ko, Lotus.danger, modifier = Modifier.weight(1f)) { onAction(CounterAction.KnockOut(i)); onClose() }
                }
            }
        }
    }
}

@Composable
fun WideButton(text: String, icon: TI?, color: Color, filled: Boolean = false, modifier: Modifier = Modifier, onClick: () -> Unit) {
    Row(
        modifier.fillMaxWidth().height(50.dp).clip(RoundedCornerShape(16.dp))
            .background(if (filled) color else Color.Transparent)
            .border(1.dp, if (filled) Color.Transparent else Lotus.borderStrong, RoundedCornerShape(16.dp))
            .clickable(onClick = onClick),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.Center,
    ) {
        val ink = if (filled) Lotus.onGold else color
        icon?.let { TableIcon(it, null, ink, Modifier.padding(end = 8.dp).size(20.dp)) }
        Text(text, color = ink, fontSize = 18.sp, style = TableName.copy(shadow = null), maxLines = 1)
    }
}

@Composable
private fun StatusTile(icon: TI, label: String, on: Boolean, onClick: () -> Unit) {
    Row(
        Modifier.height(44.dp).clip(RoundedCornerShape(14.dp)).background(if (on) Lotus.goldSoft else Lotus.surface2).clickable(onClick = onClick).padding(horizontal = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        TableIcon(icon, null, if (on) Lotus.gold else Lotus.text, Modifier.size(20.dp))
        Text(label, color = if (on) Lotus.gold else Lotus.text, fontSize = 16.sp, style = TableName.copy(shadow = null), modifier = Modifier.padding(start = 8.dp))
    }
}

/** A counter with big − and + buttons. [onStep] gets −1 or +1. */
@Composable
private fun CountRow(icon: TI, label: String, sub: String?, value: Int, tint: Color? = null, warn: Boolean = false, onStep: (Int) -> Unit) {
    Row(Modifier.fillMaxWidth().heightIn(min = 54.dp).padding(vertical = 2.dp), verticalAlignment = Alignment.CenterVertically) {
        TableIcon(icon, null, tint ?: Lotus.text2, Modifier.padding(end = 10.dp).size(22.dp))
        Column(Modifier.weight(1f)) {
            Text(label, color = Lotus.text, fontSize = 15.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            sub?.let { Text(it, color = Lotus.muted, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis) }
        }
        RoundStep(TI.Minus, value > 0) { onStep(-1) }
        Text(
            "$value", color = if (warn) Lotus.danger else Lotus.text, fontSize = 26.sp, style = LifeDigits.copy(shadow = null),
            textAlign = TextAlign.Center, modifier = Modifier.width(48.dp),
        )
        RoundStep(TI.Plus, true) { onStep(1) }
    }
}

/** A round − or + button; holding it keeps stepping. */
@Composable
private fun RoundStep(icon: TI, enabled: Boolean, onClick: () -> Unit) {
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
                    try {
                        waitForUpOrCancellation()
                    } finally {
                        repeat.cancel()
                    }
                }
            },
        Alignment.Center,
    ) { TableIcon(icon, null, if (enabled) Lotus.text else Lotus.muted, Modifier.size(20.dp)) }
}

// ---------------------------------------------------------------------------------------------
// The hub's menu
// ---------------------------------------------------------------------------------------------

/** What the table menu can do. */
class TableMenuActions(
    val resume: () -> Unit,
    val undo: () -> Unit,
    val act: (CounterAction) -> Unit,
    val pickFirst: () -> Unit,
    /** A die or coin for the table ("d6", "d20", "coin"), or "everyone" for a d20 each. */
    val roll: (String) -> Unit,
    val setRandomFirst: (Boolean) -> Unit,
    val rematch: () -> Unit,
    /** Deals a fresh table from a changed setup (players, format, clock, variants). */
    val deal: (Setup) -> Unit,
    val leave: () -> Unit,
)

/** The menu behind the hub: the table (players, format, clock, variants), tools, history and ending. Upright. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun TableMenu(table: Table, setup: Setup, a: TableMenuActions) {
    val g = table.game
    val now = rememberNow(running = true)
    var confirmEnd by rememberSaveable { mutableStateOf(false) }
    var how by rememberSaveable { mutableStateOf("alt-win") }
    // The table as it'll be dealt next; changes deal a fresh game when applied
    var draft by remember(setup.copy(randomFirst = true)) { mutableStateOf(setup.copy(count = if (setup.format == TableFormat.TWO_HEADED) setup.count else g.players.size)) }
    val changed = draft.normalized().copy(randomFirst = setup.randomFirst) != setup.normalized()
    Column(Modifier.fillMaxSize().background(Lotus.bg).systemBarsPadding()) {
        Row(Modifier.fillMaxWidth().padding(start = 20.dp, end = 8.dp, top = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text("Table", color = Lotus.text, fontSize = 30.sp, style = TableName.copy(shadow = null))
                Text(
                    listOfNotNull(
                        g.format.label,
                        "${g.players.size * g.teamSize} players",
                        durationText(g.playedMs(g.endedAt ?: now) / 1000),
                        g.match?.let { "game ${it.game} of ${it.bestOf}" },
                    ).joinToString(" · "),
                    color = Lotus.muted, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis,
                )
            }
            Box(Modifier.size(48.dp).clip(CircleShape).clickable(onClick = a.resume), Alignment.Center) { TableIcon(TI.Close, "Back to the table", Lotus.text, Modifier.size(24.dp)) }
        }
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(horizontal = 16.dp)) {
            WideButton(if (g.over) "Back to the table" else "Back to the game", TI.Play, Lotus.gold, filled = true, modifier = Modifier.padding(top = 12.dp), onClick = a.resume)

            // Quick tools
            FlowRow(Modifier.fillMaxWidth().padding(top = 14.dp), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Tile(TI.Undo, if (table.canUndo) "Undo" else "Nothing to undo", enabled = table.canUndo, onClick = a.undo)
                if (!g.over) Tile(TI.FirstPlayer, if (g.first != null) "New first player" else "Who goes first", onClick = a.pickFirst)
                Tile(TI.Random, "Random first player", selected = setup.randomFirst) { a.setRandomFirst(!setup.randomFirst) }
                if (!g.over) {
                    Tile(TI.D6, "Roll d6") { a.roll("d6") }
                    Tile(TI.D20, "Roll d20") { a.roll("d20") }
                    Tile(TI.Coin, "Flip a coin") { a.roll("coin") }
                    Tile(TI.D20, "Everyone d20") { a.roll("everyone") }
                }
                Tile(
                    when (g.dayNight) { DayNight.NIGHT -> TI.NightOn; DayNight.DAY -> TI.DayOn; null -> TI.Day },
                    when (g.dayNight) { null -> "Day / night"; DayNight.DAY -> "It's day"; DayNight.NIGHT -> "It's night" },
                    selected = g.dayNight != null,
                ) { a.act(CounterAction.SetDayNight(when (g.dayNight) { null -> DayNight.DAY; DayNight.DAY -> DayNight.NIGHT; DayNight.NIGHT -> null })) }
            }
            TableSettings(draft, g.players.size) { draft = it }
            if (changed) {
                WideButton(
                    if (g.untouched || g.over) "Deal this table" else "Deal this table (ends this game)", TI.Players, Lotus.gold, filled = true,
                    modifier = Modifier.padding(top = 12.dp),
                ) { a.deal(draft.copy(randomFirst = setup.randomFirst)) }
            }

            SheetLabel("History")
            History(g)

            if (!g.over) {
                SheetLabel("End the game")
                if (!confirmEnd) {
                    WideButton("Pick a winner or call a draw", TI.EndGame, Lotus.text) { confirmEnd = true }
                } else {
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        END_HOWS.forEach { (id, label) -> LotusChip(how == id, label, { how = id }) }
                    }
                    Text("Who won?", color = Lotus.text2, fontSize = 13.sp, modifier = Modifier.padding(bottom = 6.dp))
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        g.players.forEachIndexed { idx, p -> LotusChip(false, p.name, { a.act(CounterAction.End(idx, how)); a.resume() }) }
                        LotusChip(false, "Draw", { a.act(CounterAction.End(null)); a.resume() })
                    }
                }
            }

            SheetLabel("Game")
            Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(Lotus.surface)) {
                MenuRow(TI.Redo, if (g.match != null && g.over && g.matchSoFar()?.finished == false) "Next game of the match" else "Rematch: same table, fresh totals", a.rematch)
                HorizontalDivider(color = Lotus.border)
                MenuRow(TI.Close, if (g.over) "Leave the counter" else "Leave, keep this game for later", a.leave)
            }
            Spacer(Modifier.height(28.dp))
        }
    }
}

/** Players, format, life, clocks and variants for the next deal. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun TableSettings(s: Setup, current: Int, onChange: (Setup) -> Unit) {
    SheetLabel("Players")
    val twoHg = s.format == TableFormat.TWO_HEADED
    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        if (twoHg) {
            (2..4).forEach { n -> LotusChip(s.count == n, "$n teams of 2", { onChange(s.copy(count = n)) }, leading = TI.Team.vector) }
        } else {
            (MIN_SEATS..MAX_SEATS).forEach { n -> LotusChip(s.count == n, "$n", { onChange(s.copy(count = n)) }) }
        }
    }
    SheetLabel("Format")
    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        TableFormat.entries.forEach { f -> LotusChip(s.format == f, f.label, { onChange(s.withFormat(f).copy(count = if (f == TableFormat.TWO_HEADED) 2 else if (twoHg) 4 else s.count)) }) }
    }
    SheetLabel("Starting life")
    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        listOf(20, 25, 30, 40).forEach { l -> LotusChip(s.life == l, "$l", { onChange(s.copy(life = l)) }) }
        Stepper(s.life, { onChange(s.copy(life = it)) }, removable = false, min = 1, max = 999)
    }
    SheetLabel("Clock")
    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        LotusChip(s.chessMinutes == null, "No clock", { onChange(s.copy(chessMinutes = null, chessIncrementSec = 0)) })
        CLOCK_PRESETS.forEach { c ->
            val on = s.chessMinutes == c.minutes && s.chessIncrementSec == c.incrementSec
            LotusChip(on, c.label, { onChange(s.copy(chessMinutes = c.minutes, chessIncrementSec = c.incrementSec)) }, leading = (if (c.minutes <= 5) TI.Blitz else TI.ChessClock).vector)
        }
    }
    if (s.chessMinutes != null) SwitchRow("Out when time runs out", "Otherwise the clock just turns red", s.timeout) { onChange(s.copy(timeout = it)) }
    SheetLabel("Variants")
    if (s.count == 2 && !twoHg) SwitchRow("Best of three", "Game wins are kept; the loser goes first next", s.bestOfThree) { onChange(s.copy(bestOfThree = it)) }
    SwitchRow("Planechase", "A shared plane deck and the planar die", s.planechase) { onChange(s.copy(planechase = it)) }
    if (!twoHg) {
        SwitchRow("Archenemy", "One player on 40 with a scheme deck, against the rest as a team", s.archenemy != null) { on ->
            onChange(s.copy(archenemy = if (on) 0 else null))
        }
        if (s.archenemy != null) {
            FlowRow(Modifier.padding(top = 4.dp), horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                (0 until s.count).forEach { i ->
                    LotusChip(s.archenemy == i, s.seats.getOrNull(i)?.name?.ifBlank { null } ?: "Seat ${i + 1}", { onChange(s.copy(archenemy = i)) }, leading = TI.Archenemy.vector)
                }
            }
        }
    }
}

@Composable
private fun SwitchRow(title: String, hint: String, on: Boolean, onChange: (Boolean) -> Unit) {
    Row(Modifier.fillMaxWidth().clickable { onChange(!on) }.padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(title, color = Lotus.text, fontSize = 15.sp)
            Text(hint, color = Lotus.muted, fontSize = 12.sp)
        }
        Switch(on, onChange, colors = SwitchDefaults.colors(checkedTrackColor = Lotus.gold, checkedThumbColor = Lotus.onGold))
    }
}

@Composable
private fun MenuRow(icon: TI, text: String, onClick: () -> Unit) {
    Row(Modifier.fillMaxWidth().clickable(onClick = onClick).padding(horizontal = 16.dp, vertical = 15.dp), verticalAlignment = Alignment.CenterVertically) {
        TableIcon(icon, null, Lotus.text2, Modifier.size(20.dp))
        Text(text, color = Lotus.text, fontSize = 15.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(start = 12.dp))
    }
}

@Composable
private fun Tile(icon: TI, label: String, enabled: Boolean = true, selected: Boolean = false, onClick: () -> Unit) {
    Row(
        Modifier.height(46.dp).clip(RoundedCornerShape(14.dp))
            .background(if (selected) Lotus.goldSoft else Lotus.surface)
            .border(1.dp, if (selected) Color.Transparent else Lotus.border, RoundedCornerShape(14.dp))
            .clickable(enabled = enabled, onClick = onClick).padding(horizontal = 14.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        val c = when { !enabled -> Lotus.muted; selected -> Lotus.gold; else -> Lotus.text }
        TableIcon(icon, null, c, Modifier.size(20.dp))
        Text(label, color = c, fontSize = 16.sp, style = TableName.copy(shadow = null), maxLines = 1, modifier = Modifier.padding(start = 8.dp))
    }
}

/** What has happened so far, newest first. */
@Composable
private fun History(g: GameState) {
    if (g.log.isEmpty()) {
        Text("Nothing yet. Every change to life and counters shows here.", color = Lotus.muted, fontSize = 13.sp)
        return
    }
    Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(Lotus.surface).padding(vertical = 4.dp)) {
        g.log.asReversed().take(60).forEach { e -> HistoryRow(g, e) }
        if (g.log.size > 60) Text("and ${g.log.size - 60} earlier", color = Lotus.muted, fontSize = 12.sp, modifier = Modifier.padding(PaddingValues(14.dp, 6.dp)))
    }
}

@Composable
private fun HistoryRow(g: GameState, e: LifeEvent) {
    val p = g.players.getOrNull(e.player)
    Row(Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 7.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(clockText(e.at), color = Lotus.muted, fontSize = 13.sp, style = LifeDigits.copy(shadow = null), modifier = Modifier.width(48.dp))
        Box(Modifier.size(8.dp).clip(CircleShape).background(accentFor(p?.deckColors.orEmpty())))
        Text(eventText(g, e), color = Lotus.text, fontSize = 14.sp, maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f).padding(start = 8.dp))
        if (e.delta == 0) return@Row
        val good = if (e.kind == "life") e.delta > 0 else e.delta < 0
        Text(
            (if (e.delta > 0) "+" else "−") + kotlin.math.abs(e.delta), color = if (good) Lotus.success else Lotus.danger,
            fontSize = 16.sp, style = LifeDigits.copy(shadow = null), modifier = Modifier.padding(start = 8.dp),
        )
    }
}

/** "Bob · life 35", "Bob · from Alice's commander, 12 total". */
fun eventText(g: GameState, e: LifeEvent): String {
    val who = g.players.getOrNull(e.player)?.name ?: "Player ${e.player + 1}"
    fun held(what: String, nobody: String) = if (e.player < 0) nobody else "$who $what"
    return when (e.kind) {
        "first" -> "$who goes first"
        "out" -> "$who is out: ${OutReason.entries.firstOrNull { it.key == e.note }?.let { if (it == OutReason.MANUAL) "knocked out" else it.label } ?: e.note}"
        "back" -> "$who is back in"
        "monarch" -> held("became the Monarch", "Nobody is the Monarch")
        "initiative" -> held("took the Initiative", "Nobody has the Initiative")
        "blessing" -> "$who ${if (e.value == 1) "got" else "lost"} the city's blessing"
        "daynight" -> e.note?.let { "It became $it" } ?: "Day and night ended"
        "swap" -> "$who and ${e.from?.let { g.players.getOrNull(it) }?.name} swapped seats"
        "end" -> if (e.player < 0) "Game ended in a draw" else "Game ended: $who won"
        "life" -> "$who · life ${e.value}"
        "commander" -> {
            val from = e.from?.let { g.players.getOrNull(it) }
            val which = if (from?.partner == true && e.which == 1) 1 else 0
            val whose = from?.let { f -> f.commanderName(which)?.let { "${f.name}'s $it" } ?: "${f.name}'s ${if (which == 1) "partner" else "commander"}" } ?: "a commander"
            "$who · from $whose, ${e.value} total"
        }
        else -> "$who · ${CounterKind.entries.firstOrNull { it.name.lowercase() == e.kind }?.label?.lowercase() ?: e.kind} ${e.value}"
    }
}
