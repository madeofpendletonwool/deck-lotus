package com.collinpendleton.decklotus.ui

import com.collinpendleton.decklotus.data.COMMANDER_OUT
import androidx.compose.foundation.layout.BoxWithConstraintsScope
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.SizeTransform
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.waitForUpOrCancellation
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.animation.core.snap
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.collinpendleton.decklotus.data.CounterAction
import com.collinpendleton.decklotus.data.CounterKind
import com.collinpendleton.decklotus.data.DayNight
import com.collinpendleton.decklotus.data.GameState
import com.collinpendleton.decklotus.data.LifeEvent
import com.collinpendleton.decklotus.data.LifeStep
import com.collinpendleton.decklotus.data.OutReason
import com.collinpendleton.decklotus.data.Player
import com.collinpendleton.decklotus.data.Table
import com.collinpendleton.decklotus.data.clockText
import com.collinpendleton.decklotus.data.hubY
import com.collinpendleton.decklotus.data.koLine
import com.collinpendleton.decklotus.data.lifeHistory
import com.collinpendleton.decklotus.data.tableLayout
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.sin
import kotlin.random.Random

/**
 * Lays [content] out turned [rotation] degrees clockwise, filling the space: turned sideways, it
 * gets the height as its width. Taps land where they look like they land.
 */
@Composable
fun Rotated(rotation: Int, modifier: Modifier = Modifier, content: @Composable () -> Unit) {
    Layout(content, modifier.clipToBounds()) { measurables, c ->
        val w = c.maxWidth
        val h = c.maxHeight
        val sideways = rotation % 180 != 0
        val inner = if (sideways) Constraints.fixed(h, w) else Constraints.fixed(w, h)
        val placeables = measurables.map { it.measure(inner) }
        layout(w, h) {
            placeables.forEach { p ->
                p.placeWithLayer((w - p.width) / 2, (h - p.height) / 2) { rotationZ = rotation.toFloat() }
            }
        }
    }
}

/** A die roll or coin flip shown in the roller's panel. */
@Immutable
data class Roll(val kind: String, val result: String, val id: Long, /** The highest when everyone rolled. */ val best: Boolean = false)

/** Where a roll that's nobody's in particular shows: the middle of the table. */
const val TABLE_ROLL = -1

/** Commander damage being entered: this panel's commander is hitting [target]. */
@Immutable
data class CmdSource(val target: Int, val targetName: String, val damage: Int, val which: Int)

/** What the board's controls do. */
class BoardActions(
    val act: (CounterAction) -> Unit,
    val undo: () -> Unit,
    /** The player's counters and tools. */
    val counters: (Int) -> Unit,
    /** The player's name, deck and art. */
    val seat: (Int) -> Unit,
    val menu: () -> Unit,
    val pickFirst: () -> Unit,
    val plane: () -> Unit,
    val scheme: () -> Unit,
    /** Starts entering commander damage to this player, or stops. */
    val cmd: (Int) -> Unit,
    /** Which of a partner pair (0 or 1) this player hits with. */
    val cmdWhich: (Int, Int) -> Unit,
)

/** Everything one panel draws, so a panel whose player didn't change skips recomposing. */
@Immutable
data class PanelModel(
    val i: Int,
    val p: Player,
    val rotation: Int,
    val active: Boolean,
    val over: Boolean,
    val won: Boolean,
    val monarch: Boolean,
    val initiative: Boolean,
    val archenemy: Boolean,
    val history: List<LifeStep>,
    /** The latest change to this player's life (a burst of taps is one). */
    val burst: LifeEvent?,
    /** The latest commander hit, for the flash from the dealer's side. */
    val hit: LifeEvent?,
    val startedAt: Long,
    val ko: String,
    val commander: Boolean,
    val poisonOut: Int,
    val canRevive: Boolean,
    val turnStartedAt: Long?,
    val chessMs: Long?,
    val timeout: Boolean,
    val paused: Boolean,
    val team: Boolean,
    val mine: Boolean,
    /** Commander damage is being entered: from this player, or to them. */
    val cmd: CmdSource?,
    val cmdTarget: Boolean,
)

/** "Choose commander": a quiet pill under an empty seat's name, opening the picker. */
@Composable
private fun ChooseHint(label: String, icon: TI, small: Boolean) {
    Row(
        Modifier.padding(top = 4.dp).clip(RoundedCornerShape(14.dp)).background(Color.Black.copy(alpha = 0.34f))
            .border(1.dp, Color.White.copy(alpha = 0.28f), RoundedCornerShape(14.dp)).padding(horizontal = 9.dp, vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        TableIcon(icon, null, Color.White.copy(alpha = 0.9f), Modifier.size(if (small) 14.dp else 16.dp))
        Text(label, color = Color.White.copy(alpha = 0.92f), fontSize = if (small) 12.sp else 14.sp, maxLines = 1, style = TableName.copy(shadow = null), modifier = Modifier.padding(start = 5.dp))
    }
}

fun panelModels(table: Table, hitting: Int? = null, which: Map<Int, Int> = emptyMap()): List<PanelModel> {
    val g = table.game
    val seats = tableLayout(g.players.size)
    val before = table.undo.lastOrNull()?.game
    return g.players.mapIndexed { i, p ->
        PanelModel(
            i = i, p = p, rotation = seats[i].rotation,
            active = g.active == i && !g.over, over = g.over, won = g.ending?.won(i) == true,
            monarch = g.monarch == i, initiative = g.initiative == i, archenemy = g.archenemy == i,
            history = lifeHistory(g, i),
            burst = g.log.lastOrNull { it.player == i && (it.kind == "life" || it.kind == "commander") },
            hit = g.log.lastOrNull { it.player == i && it.kind == "commander" },
            startedAt = g.startedAt + g.pausedMs,
            ko = koLine(g, i),
            commander = g.commander, poisonOut = g.poisonOut,
            canRevive = !p.alive && before?.players?.getOrNull(i)?.alive == true,
            turnStartedAt = g.turnStartedAt, chessMs = g.chessMs, timeout = g.timeout,
            paused = table.pausedAt != null, team = g.teamSize > 1, mine = g.me == i,
            cmd = hitting?.takeIf { it != i }?.let { t -> (which[i] ?: 0).let { w -> CmdSource(t, g.players[t].name, g.players[t].damageFrom(i, w), w) } },
            cmdTarget = hitting == i,
        )
    }
}

private val Gutter = 5.dp
private val PanelShape = RoundedCornerShape(22.dp)
private val Ink = Color(0xFF09090B)

/**
 * The table: one panel per player, each facing its seat, with the hub in the middle. [highlight]
 * lights one panel (picking who goes first); [rolls] are dice and coins shown in their roller's panel.
 * While commander damage to [hitting] is entered, the other panels are the commanders to hit with.
 */
@Composable
fun LifeBoard(table: Table, highlight: Int?, rolls: Map<Int, Roll>, reduced: Boolean, a: BoardActions, hitting: Int? = null, which: Map<Int, Int> = emptyMap()) {
    val g = table.game
    val n = g.players.size
    val seats = remember(n) { tableLayout(n) }
    val models = panelModels(table, hitting, which)
    BoxWithConstraints(Modifier.fillMaxSize().background(Ink)) {
        val density = LocalDensity.current
        val w = constraints.maxWidth.toFloat()
        val h = constraints.maxHeight.toFloat()
        val centers = remember(n, w, h) { seats.map { Offset((it.x + it.w / 2) * w, (it.y + it.h / 2) * h) } }
        Layout(
            content = {
                models.forEachIndexed { i, m ->
                    Rotated(m.rotation, Modifier.padding(Gutter / 2)) {
                        PlayerPanel(m, highlight == i, rolls[i], reduced, a, hitFrom = { from -> localDirection(centers, i, from, m.rotation) })
                    }
                }
            },
            modifier = Modifier.fillMaxSize().padding(Gutter / 2),
        ) { measurables, c ->
            val cw = c.maxWidth
            val ch = c.maxHeight
            val placed = measurables.mapIndexed { i, m ->
                val s = seats[i]
                val x = (s.x * cw).toInt()
                val y = (s.y * ch).toInt()
                Triple(m.measure(Constraints.fixed(((s.x + s.w) * cw).toInt() - x, ((s.y + s.h) * ch).toInt() - y)), x, y)
            }
            layout(cw, ch) { placed.forEach { (p, x, y) -> p.place(x, y) } }
        }
        val hubCenter = Offset(w / 2, h * hubY(n))
        if (!reduced) {
            // The crown and the door fly to whoever takes them; the turn light runs to the next seat
            Flight(g.monarch, centers, hubCenter, TI.MonarchOn, Color(0xFFFFD36B))
            Flight(g.initiative, centers, hubCenter, TI.InitiativeOn, Color(0xFFFFB38A))
            Flight(g.active.takeIf { !g.over }, centers, hubCenter, null, Color.White)
        }
        Hub(
            g, table.canUndo, a,
            Modifier.offset { IntOffset(0, (hubCenter.y - with(density) { HUB.toPx() } / 2).toInt()) }.align(Alignment.TopCenter),
        )
        rolls[TABLE_ROLL]?.let { RollShow(it, reduced, Modifier.align(Alignment.Center)) }
    }
}

/** The direction (unit, in [i]'s own upright frame) toward player [from]. */
private fun localDirection(centers: List<Offset>, i: Int, from: Int, rotation: Int): Offset {
    val a = centers.getOrNull(i) ?: return Offset.Zero
    val b = centers.getOrNull(from) ?: return Offset.Zero
    val d = b - a
    val len = hypot(d.x, d.y).takeIf { it > 0f } ?: return Offset(0f, -1f)
    val rad = Math.toRadians(-rotation.toDouble())
    val x = d.x / len
    val y = d.y / len
    return Offset((x * cos(rad) - y * sin(rad)).toFloat(), (x * sin(rad) + y * cos(rad)).toFloat())
}

/**
 * Something moving from the panel that had it to the one that has it now: the crown, the
 * Initiative's door, or (no [icon]) the soft light of whose turn it is.
 */
@Composable
private fun Flight(holder: Int?, centers: List<Offset>, hub: Offset, icon: TI?, tint: Color) {
    var from by remember { mutableStateOf<Int?>(holder) }
    val progress = remember { Animatable(1f) }
    var start by remember { mutableStateOf(Offset.Zero) }
    var end by remember { mutableStateOf(Offset.Zero) }
    LaunchedEffect(holder) {
        val to = holder
        val old = from
        from = to
        if (to == null || to == old || to !in centers.indices) return@LaunchedEffect
        start = old?.let { centers.getOrNull(it) } ?: hub
        end = centers[to]
        progress.snapTo(0f)
        progress.animateTo(1f, tween(if (icon == null) 380 else 620, easing = FastOutSlowInEasing))
    }
    val t = progress.value
    if (t >= 1f) return
    val density = LocalDensity.current
    val pos = start + (end - start) * t
    // Rises off the table and lands
    val lift = 1f + 0.5f * sin(Math.PI * t).toFloat()
    val size = if (icon == null) 120.dp else 44.dp
    val px = with(density) { size.toPx() }
    Box(
        Modifier.offset { IntOffset((pos.x - px / 2).toInt(), (pos.y - px / 2).toInt()) }.size(size)
            .graphicsLayer { scaleX = lift; scaleY = lift; alpha = if (icon == null) (1f - t) * 0.9f else 1f - (t - 0.85f).coerceAtLeast(0f) * 6f },
        Alignment.Center,
    ) {
        if (icon == null) {
            Box(Modifier.fillMaxSize().background(Brush.radialGradient(listOf(tint.copy(alpha = 0.55f), Color.Transparent)), CircleShape))
        } else {
            Box(Modifier.size(44.dp).background(Brush.radialGradient(listOf(tint.copy(alpha = 0.45f), Color.Transparent)), CircleShape))
            TableIcon(icon, null, tint, Modifier.size(30.dp))
        }
    }
}

private val HUB = 64.dp

/** The round hub in the middle: the menu, with undo and who-goes-first beside it. */
@Composable
private fun Hub(g: GameState, canUndo: Boolean, a: BoardActions, modifier: Modifier) {
    Box(modifier.size(HUB * 3 + 24.dp, HUB), Alignment.Center) {
        Box(
            Modifier.size(HUB).clip(CircleShape).background(Ink).border(1.5.dp, Color.White.copy(alpha = 0.16f), CircleShape).clickable(onClick = a.menu),
            Alignment.Center,
        ) {
            TableIcon(TI.Menu, "Table menu", Color.White, Modifier.size(26.dp))
        }
        if (canUndo && !g.over) HubButton(TI.Undo, "Undo", a.undo, Modifier.align(Alignment.CenterStart).padding(start = 8.dp))
        val right = Modifier.align(Alignment.CenterEnd).padding(end = 8.dp)
        val dn = g.dayNight
        when {
            g.over -> Unit
            g.first == null -> HubButton(TI.FirstPlayer, "Pick who goes first", a.pickFirst, right, tint = Color(0xFFFFD36B))
            g.planechase -> HubButton(TI.Planechase, "Planechase", a.plane, right, badge = g.planarRolls.takeIf { it > 0 }?.let { "{$it}" })
            g.archenemy != null -> HubButton(TI.Scheme, "Schemes", a.scheme, right)
            dn != null -> HubButton(
                if (dn == DayNight.DAY) TI.DayOn else TI.NightOn, if (dn == DayNight.DAY) "Day" else "Night",
                { a.act(CounterAction.SetDayNight(if (dn == DayNight.DAY) DayNight.NIGHT else DayNight.DAY)) }, right,
                tint = if (dn == DayNight.DAY) Color(0xFFFFD36B) else Color(0xFFB9C6FF),
            )
        }
        // The match so far, under the hub
        g.match?.let { m ->
            val score = g.players.indices.joinToString("–") { "${m.wins(it)}" }
            Text(
                "G${m.game} · $score", color = Color.White.copy(alpha = 0.85f), fontSize = 12.sp, style = TableName.copy(shadow = null),
                modifier = Modifier.align(Alignment.BottomCenter).offset(y = 22.dp).clip(RoundedCornerShape(10.dp)).background(Ink).padding(horizontal = 8.dp, vertical = 1.dp),
            )
        }
    }
}

@Composable
private fun HubButton(icon: TI, label: String, onClick: () -> Unit, modifier: Modifier, tint: Color = Color.White, badge: String? = null) {
    Box(modifier) {
        Box(
            Modifier.size(44.dp).clip(CircleShape).background(Ink).border(1.dp, Color.White.copy(alpha = 0.14f), CircleShape).clickable(onClick = onClick),
            Alignment.Center,
        ) { TableIcon(icon, label, tint, Modifier.size(22.dp)) }
        badge?.let {
            Text(it, color = Color.Black, fontSize = 10.sp, style = TableName.copy(shadow = null), modifier = Modifier.align(Alignment.TopEnd).clip(CircleShape).background(Color(0xFFFFD36B)).padding(horizontal = 4.dp))
        }
    }
}

/**
 * One player's panel, upright for them: full-bleed art under a scrim, the life total, recent
 * changes, counters in a corner. Tapping the left half takes a life, the right half gives one;
 * holding moves ten at a time.
 */
@Composable
private fun PlayerPanel(m: PanelModel, lit: Boolean, roll: Roll?, reduced: Boolean, a: BoardActions, hitFrom: (Int) -> Offset) {
    val p = m.p
    val out = !p.alive
    val sink by animateFloatAsState(if (out && !m.over) 0.94f else 1f, if (reduced) tween(0) else spring(dampingRatio = 0.7f, stiffness = Spring.StiffnessMediumLow), label = "sink")
    val glow by animateFloatAsState(if (lit) 1f else if (m.active) 0.9f else 0f, tween(if (reduced) 0 else 260), label = "turn")
    val accent = accentFor(p.identity)
    BoxWithConstraints(
        Modifier.fillMaxSize().graphicsLayer { scaleX = sink; scaleY = sink }.clip(PanelShape),
    ) {
        val small = maxHeight < 150.dp || maxWidth < 170.dp
        val sideways = m.rotation % 180 != 0
        val nameMax = (maxWidth / 2 - HUB * 1.75f).coerceAtLeast(90.dp)
        // The commander's art (both, side by side, for partners) or the deck's color tones
        SeatArt(p, Modifier.fillMaxSize(), colorFilter = if (out) ColorFilter.colorMatrix(Desaturate) else null, crossfade = !reduced)
        // Scrim and vignette, so white type reads on any art
        Box(Modifier.fillMaxSize().background(Brush.verticalGradient(listOf(Color.Black.copy(alpha = 0.45f), Color.Black.copy(alpha = 0.26f), Color.Black.copy(alpha = 0.52f)))))
        Box(Modifier.fillMaxSize().background(Brush.radialGradient(listOf(Color.Transparent, Color.Black.copy(alpha = 0.5f)), radius = maxOf(constraints.maxWidth, constraints.maxHeight) * 0.75f)))
        if (lit) Box(Modifier.fillMaxSize().background(Color.White.copy(alpha = 0.22f)))

        // Life, with the tap halves under everything else
        val cmd = m.cmd
        LifeTouch(m.i, enabled = !m.over && !m.cmdTarget && (p.alive || cmd != null)) { d ->
            a.act(if (cmd != null) CounterAction.CommanderDamage(cmd.target, m.i, cmd.which, d) else CounterAction.Life(m.i, d))
        }
        CommanderFlash(m.hit, m.startedAt, hitFrom, reduced)
        // Entering commander damage, this panel shows the damage instead
        if (cmd == null) LifeNumber(m, Modifier.align(Alignment.Center), maxWidth, maxHeight, reduced)
        if (p.alive && !m.over) {
            TableIcon(TI.Minus, null, Color.White.copy(alpha = 0.32f), Modifier.align(Alignment.CenterStart).padding(start = 12.dp).size(if (small) 20.dp else 26.dp))
            TableIcon(TI.Plus, null, Color.White.copy(alpha = 0.32f), Modifier.align(Alignment.CenterEnd).padding(end = 12.dp).size(if (small) 20.dp else 26.dp))
        }
        if (m.cmdTarget) CmdTarget(small) { a.cmd(m.i) }
        if (cmd != null) CmdPanel(m, cmd, small, a)
        val entering = m.cmdTarget || cmd != null
        if (!small && m.history.isNotEmpty() && p.alive && !entering) {
            History(m.history, Modifier.align(Alignment.CenterStart).padding(start = 46.dp))
        }

        // Name (tap: name, deck and art) and the counters button along the top
        if (!entering) Row(
            // A side panel's top edge is the middle of the table: both ends stay clear of the hub
            Modifier.fillMaxWidth().align(Alignment.TopCenter).padding(start = if (sideways) 48.dp else 10.dp, end = if (sideways) 44.dp else 6.dp, top = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (m.monarch) Badge(TI.MonarchOn, "Monarch", Color(0xFFFFD36B))
            if (m.initiative) Badge(TI.InitiativeOn, "Initiative", Color(0xFFFFB38A))
            if (m.archenemy) Badge(TI.Archenemy, "Archenemy", Color(0xFFFF8A80))
            if (m.team) Badge(TI.Team, "Team", Color.White)
            Column(
                // Two players: the hub sits mid-edge, so the name keeps to its half
                (if (sideways) Modifier.weight(1f) else Modifier.widthIn(max = nameMax))
                    .clip(RoundedCornerShape(10.dp)).clickable { a.seat(m.i) }.padding(horizontal = 6.dp, vertical = 2.dp),
            ) {
                Text(p.name, color = Color.White, fontSize = if (small) 17.sp else 20.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, style = TableName)
                if (p.deck.isNotBlank() && !small) {
                    Text(p.deckLabel, color = Color.White.copy(alpha = 0.7f), fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, style = TableName)
                }
                // Nothing chosen yet: say so, right where they'll look
                if (p.deck.isBlank() && !m.over && p.alive) ChooseHint(if (m.mine) "Choose deck" else if (m.commander) "Choose commander" else "Choose deck", if (m.mine) TI.Deck else TI.Commander, small)
            }
            if (!sideways) Spacer(Modifier.weight(1f))
            Box(Modifier.size(44.dp).clip(CircleShape).clickable { a.counters(m.i) }, Alignment.Center) {
                Box(Modifier.size(34.dp).clip(CircleShape).background(Color.Black.copy(alpha = 0.3f)), Alignment.Center) {
                    TableIcon(TI.Settings, "Counters for ${p.name}", Color.White, Modifier.size(19.dp))
                }
            }
        }

        // Commander damage and counters that aren't zero in the corner; the chess clock along the bottom
        if (!entering) Row(
            Modifier.fillMaxWidth().align(Alignment.BottomCenter).padding(horizontal = 10.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Counters(m, small, Modifier.weight(1f), onCmd = { a.cmd(m.i) }) { a.counters(m.i) }
            if (m.active) TurnPill(m, small, a.act)
            else if (m.chessMs != null) ClockText(m.chessMs - p.clockMs, warn = m.chessMs - p.clockMs < 60_000)
        }

        // Turn light round the edge
        if (glow > 0f) Box(Modifier.fillMaxSize().border(3.dp, accent.copy(alpha = glow), PanelShape))

        roll?.let { RollShow(it, reduced, Modifier.align(Alignment.Center)) }

        AnimatedVisibility(out && !m.over && !entering, enter = fadeIn(tween(if (reduced) 0 else 220)), exit = fadeOut(tween(120))) {
            KnockedOut(m, small, a)
        }
        if (m.won) Winner(reduced, small)
    }
}

/** The tap halves: left takes a life, right gives one, holding repeats by ten. */
@Composable
private fun LifeTouch(i: Int, enabled: Boolean, step: (Int) -> Unit) {
    val scope = rememberCoroutineScope()
    val haptic = LocalHapticFeedback.current
    val current by rememberUpdatedState(step)
    Box(
        Modifier.fillMaxSize().pointerInput(i, enabled) {
            if (!enabled) return@pointerInput
            awaitEachGesture {
                val down = awaitFirstDown()
                val sign = if (down.position.x < size.width / 2f) -1 else 1
                var held = false
                val repeat: Job = scope.launch {
                    delay(420)
                    held = true
                    while (isActive) {
                        current(10 * sign)
                        haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                        delay(520)
                    }
                }
                // The repeat lives in the panel's scope, so it has to stop however this gesture
                // ends, including the player being knocked out mid-hold (which restarts this block)
                val up = try {
                    waitForUpOrCancellation()
                } finally {
                    repeat.cancel()
                }
                if (up != null && !held) {
                    up.consume()
                    current(sign)
                    haptic.performHapticFeedback(HapticFeedbackType.VirtualKey)
                }
            }
        },
    )
}

/** Age of a log entry made at [at] (ms into a game started at [startedAt]). */
private fun age(startedAt: Long, at: Long) = System.currentTimeMillis() - (startedAt + at)

/** A red wash from the side of the table the commander damage came from. */
@Composable
private fun CommanderFlash(hit: LifeEvent?, startedAt: Long, hitFrom: (Int) -> Offset, reduced: Boolean) {
    val alpha = remember { Animatable(0f) }
    LaunchedEffect(hit?.at, hit?.value) {
        if (hit == null || hit.delta <= 0 || age(startedAt, hit.at) > 3_500) return@LaunchedEffect
        alpha.snapTo(if (reduced) 0.5f else 0.85f)
        alpha.animateTo(0f, tween(if (reduced) 400 else 900))
    }
    val from = hit?.from ?: return
    if (alpha.value <= 0f) return
    val dir = hitFrom(from)
    Box(
        Modifier.fillMaxSize().drawBehind {
            val c = Offset(size.width / 2, size.height / 2)
            val reach = hypot(size.width, size.height) / 2
            drawRect(Brush.linearGradient(listOf(DamageRed.copy(alpha = alpha.value), Color.Transparent), start = c + dir * reach, end = c - dir * reach * 0.1f))
        },
    )
}

/** The life total, as big as the panel allows: digits roll, it pops, glows red or green, and the running change floats above. */
@Composable
private fun LifeNumber(m: PanelModel, modifier: Modifier, w: Dp, h: Dp, reduced: Boolean) {
    val p = m.p
    val density = LocalDensity.current
    val digits = p.life.toString().length.coerceAtLeast(2)
    val size = with(density) { minOf(h * 0.56f, w * (0.78f / digits)).toSp() }
    val burst = m.burst
    val change = burst?.let { if (it.kind == "commander") -it.delta else it.delta }
    var showDelta by remember { mutableStateOf(false) }
    val pop = remember { Animatable(1f) }
    val wash = remember { Animatable(0f) }
    LaunchedEffect(burst?.at, burst?.delta, burst?.kind) {
        if (burst == null) return@LaunchedEffect
        val left = 2_600 - age(m.startedAt, burst.at)
        if (left <= 0) {
            showDelta = false
            return@LaunchedEffect
        }
        showDelta = true
        if (!reduced) {
            launch { pop.snapTo(1.07f); pop.animateTo(1f, spring(dampingRatio = 0.45f, stiffness = Spring.StiffnessMedium)) }
            launch { wash.snapTo(1f); wash.animateTo(0f, tween(700, easing = LinearEasing)) }
        }
        delay(left)
        showDelta = false
    }
    val washColor = if ((change ?: 0) < 0) DamageRed else HealGreen
    Box(modifier, Alignment.Center) {
        // Read in the draw phase only, so the glow fading out redraws without recomposing
        Box(
            Modifier.size(w * 0.9f, h * 0.7f).drawBehind {
                val a = wash.value
                if (a > 0f) drawRect(Brush.radialGradient(listOf(washColor, Color.Transparent)), alpha = a * 0.55f)
            },
        )
        val style = LifeDigits.copy(fontSize = size, lineHeight = size, color = Color.White)
        Box(Modifier.graphicsLayer { scaleX = pop.value; scaleY = pop.value; alpha = if (p.alive || m.over) 1f else 0.12f }) {
            if (reduced) Text("${p.life}", style = style, maxLines = 1) else RollingNumber(p.life, style)
        }
        AnimatedVisibility(
            showDelta && change != null && change != 0,
            enter = fadeIn(tween(90)) + scaleIn(tween(120), initialScale = 0.7f), exit = fadeOut(tween(200)),
            modifier = Modifier.align(Alignment.TopCenter).offset(y = with(density) { -(size.toDp() * 0.34f) }),
        ) {
            val c = change ?: 0
            Text(
                if (c > 0) "+$c" else "−${-c}", color = if (c > 0) HealGreen else Color(0xFFFF8A8A), fontSize = 22.sp,
                style = LifeDigits,
            )
        }
    }
}

/** A number whose digits roll up or down to their new value. */
@Composable
fun RollingNumber(value: Int, style: TextStyle) {
    var last by remember { mutableStateOf(value) }
    val up = value > last
    LaunchedEffect(value) { last = value }
    val text = value.toString()
    Row {
        // Keyed from the right, so a total going 10 → 9 rolls the ones and drops the tens
        text.forEachIndexed { idx, ch ->
            val place = text.length - idx
            androidx.compose.runtime.key(place) {
                AnimatedContent(
                    ch,
                    transitionSpec = {
                        val dir = if (up) 1 else -1
                        (slideInVertically(tween(160)) { it * dir / 2 } + fadeIn(tween(120))) togetherWith
                            (slideOutVertically(tween(160)) { -it * dir / 2 } + fadeOut(tween(100))) using SizeTransform(clip = false) { _, _ -> snap() }
                    },
                    label = "digit",
                ) { c -> Text(c.toString(), style = style, maxLines = 1) }
            }
        }
    }
}

/** The last few totals, struck through, with the change that followed each. */
@Composable
private fun History(steps: List<LifeStep>, modifier: Modifier) {
    Column(modifier, verticalArrangement = Arrangement.spacedBy(1.dp)) {
        steps.forEachIndexed { idx, s ->
            val fade = 0.3f + 0.45f * (idx + 1) / steps.size
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    "${s.from}", color = Color.White.copy(alpha = fade), fontSize = 14.sp,
                    style = LifeDigits.copy(shadow = null, textDecoration = TextDecoration.LineThrough),
                )
                Text(
                    if (s.delta > 0) " +${s.delta}" else " −${-s.delta}",
                    color = (if (s.delta > 0) HealGreen else Color(0xFFFF8A8A)).copy(alpha = fade), fontSize = 12.sp, style = LifeDigits.copy(shadow = null),
                )
            }
        }
    }
}

@Composable
private fun Badge(icon: TI, label: String, tint: Color) {
    Box(Modifier.padding(end = 4.dp).size(28.dp).clip(CircleShape).background(Color.Black.copy(alpha = 0.35f)), Alignment.Center) {
        TableIcon(icon, label, tint, Modifier.size(18.dp))
    }
}

/** A pill per counter that isn't zero (icon and number), in the panel's corner. */
@Composable
private fun Counters(m: PanelModel, small: Boolean, modifier: Modifier, onCmd: () -> Unit, onClick: () -> Unit) {
    val p = m.p
    val items = buildList {
        if (p.poison > 0) add(Triple(TI.PoisonOn, "${p.poison}", p.poison >= m.poisonOut - 3))
        if (p.counter(CounterKind.TAX) > 0) add(Triple(TI.Tax, "+${p.counter(CounterKind.TAX) * 2}", false))
        if (p.counter(CounterKind.TAX2) > 0) add(Triple(TI.Partner, "+${p.counter(CounterKind.TAX2) * 2}", false))
        listOf(CounterKind.ENERGY, CounterKind.EXPERIENCE, CounterKind.RAD, CounterKind.STORM).forEach { k -> p.counter(k).takeIf { it > 0 }?.let { add(Triple(k.icon(), "$it", false)) } }
        if (p.ring > 0) add(Triple(TI.RingOn, "${p.ring.coerceAtMost(4)}", false))
        if (p.blessing) add(Triple(TI.BlessingOn, "", false))
    }
    Row(modifier, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        // Always there: tapping it is how commander damage goes in
        if (m.commander && !m.over) Row(
            Modifier.height(30.dp).clip(RoundedCornerShape(15.dp)).background(if (p.worstCommander >= COMMANDER_OUT - 5) Color(0xCC9A1F1F) else Color.Black.copy(alpha = 0.38f))
                .clickable(onClick = onCmd).padding(horizontal = 9.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            TableIcon(if (p.worstCommander > 0) TI.CommanderOn else TI.Commander, "Commander damage to ${p.name}", Color.White, Modifier.size(18.dp))
            if (p.worstCommander > 0) Text("${p.worstCommander}", color = Color.White, fontSize = 15.sp, style = LifeDigits.copy(shadow = null), modifier = Modifier.padding(start = 3.dp))
        }
        val max = if (small) 2 else 4
        items.take(max).forEach { (icon, text, warn) ->
            Row(
                Modifier.height(26.dp).clip(RoundedCornerShape(13.dp)).background(if (warn) Color(0xCC9A1F1F) else Color.Black.copy(alpha = 0.38f))
                    .clickable(onClick = onClick).padding(horizontal = 7.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                TableIcon(icon, null, Color.White, Modifier.size(15.dp))
                if (text.isNotEmpty()) Text(text, color = Color.White, fontSize = 15.sp, style = LifeDigits.copy(shadow = null), modifier = Modifier.padding(start = 3.dp))
            }
        }
        if (items.size > max) Text("+${items.size - max}", color = Color.White.copy(alpha = 0.8f), fontSize = 13.sp, style = TableName)
    }
}

/** With the chess clock: the time left and the button to pass it on. Ticks on its own, so the board doesn't. */
@Composable
private fun TurnPill(m: PanelModel, small: Boolean, act: (CounterAction) -> Unit) {
    val haptic = LocalHapticFeedback.current
    val now = rememberNow(running = !m.paused)
    val turn = m.turnStartedAt?.let { (now - it).coerceAtLeast(0) } ?: 0
    val chessLeft = m.chessMs?.let { it - m.p.clockMs - turn }
    // Out of time: out of the game, when the table plays with timeouts
    if (chessLeft != null && chessLeft <= 0 && m.timeout && !m.paused) {
        LaunchedEffect(m.i, m.turnStartedAt) { act(CounterAction.TimeOut(m.i)) }
    }
    Row(
        Modifier.height(if (small) 34.dp else 40.dp).clip(RoundedCornerShape(20.dp)).background(Color.White)
            .clickable { haptic.performHapticFeedback(HapticFeedbackType.LongPress); act(CounterAction.PassTurn) }
            .padding(horizontal = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        val ink = Color(0xFF141519)
        when {
            chessLeft != null -> {
                TableIcon(TI.ChessClock, null, if (chessLeft < 60_000) Color(0xFFC62828) else ink, Modifier.size(16.dp))
                Text(clockText(chessLeft.coerceAtLeast(0)), color = if (chessLeft < 60_000) Color(0xFFC62828) else ink, fontSize = 17.sp, style = LifeDigits.copy(shadow = null), modifier = Modifier.padding(start = 4.dp))
                Box(Modifier.padding(horizontal = 8.dp).width(1.dp).height(14.dp).background(ink.copy(alpha = 0.2f)))
            }
        }
        Text("Pass", color = ink, fontSize = 17.sp, style = TableName.copy(shadow = null), maxLines = 1)
        TableIcon(TI.Play, null, ink, Modifier.padding(start = 3.dp).size(14.dp))
    }
}

@Composable
private fun ClockText(left: Long, warn: Boolean) {
    Row(
        Modifier.clip(RoundedCornerShape(12.dp)).background(Color.Black.copy(alpha = 0.38f)).padding(horizontal = 8.dp, vertical = 2.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        TableIcon(TI.ChessClock, null, Color.White.copy(alpha = 0.8f), Modifier.size(14.dp))
        Text(
            clockText(left.coerceAtLeast(0)), color = if (warn) Color(0xFFFF8A8A) else Color.White.copy(alpha = 0.85f), fontSize = 15.sp,
            style = LifeDigits.copy(shadow = null), modifier = Modifier.padding(start = 4.dp),
        )
    }
}

/** The player commander damage is going to: what to do, and the way out. */
@Composable
private fun CmdTarget(small: Boolean, onDone: () -> Unit) {
    // Taps between the words do nothing; the total stays readable behind
    Column(Modifier.fillMaxSize().background(Color(0x66801616)).padding(10.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.SpaceBetween) {
        Text(
            "Tap the panel that hit you", color = Color.White, fontSize = if (small) 14.sp else 16.sp,
            textAlign = TextAlign.Center, style = TableName, maxLines = 1, modifier = Modifier.padding(top = 4.dp, start = 36.dp, end = 36.dp),
        )
        PillButton("Done", TI.Check, onDone)
    }
}

/** A commander to hit with: the damage it has done to the target so far; tap left and right to change it. */
@Composable
private fun BoxWithConstraintsScope.CmdPanel(m: PanelModel, cmd: CmdSource, small: Boolean, a: BoardActions) {
    Box(Modifier.fillMaxSize().background(Color.Black.copy(alpha = 0.66f)))
    Column(Modifier.align(Alignment.Center), horizontalAlignment = Alignment.CenterHorizontally) {
        Text("to ${cmd.targetName}", color = Color.White.copy(alpha = 0.8f), fontSize = if (small) 14.sp else 16.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, style = TableName)
        Text("${cmd.damage}", color = if (cmd.damage >= COMMANDER_OUT - 5) Color(0xFFFF8A8A) else Color.White, fontSize = if (small) 48.sp else 72.sp, lineHeight = if (small) 50.sp else 74.sp, style = LifeDigits)
        if (m.p.partner) {
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                listOf(0, 1).forEach { w ->
                    val on = cmd.which == w
                    Text(
                        m.p.commanderName(w)?.substringBefore(',') ?: if (w == 0) "First" else "Partner", color = if (on) Color(0xFF15171D) else Color.White,
                        fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, style = TableName.copy(shadow = null),
                        modifier = Modifier.widthIn(max = 104.dp).clip(RoundedCornerShape(14.dp)).background(if (on) Color.White else Color.White.copy(alpha = 0.18f))
                            .clickable { a.cmdWhich(m.i, w) }.padding(horizontal = 10.dp, vertical = 6.dp),
                    )
                }
            }
        } else {
            Text(m.p.commanderName(0)?.substringBefore(',') ?: m.p.name, color = Color.White.copy(alpha = 0.8f), fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, style = TableName)
        }
    }
    TableIcon(TI.Minus, null, Color.White.copy(alpha = 0.7f), Modifier.align(Alignment.CenterStart).padding(start = 12.dp).size(26.dp))
    TableIcon(TI.Plus, null, Color.White.copy(alpha = 0.7f), Modifier.align(Alignment.CenterEnd).padding(end = 12.dp).size(26.dp))
}

/** Out of the game: a cheeky line, and the way back in reach. */
@Composable
private fun KnockedOut(m: PanelModel, small: Boolean, a: BoardActions) {
    Box(
        Modifier.fillMaxSize().background(Color.Black.copy(alpha = 0.55f))
            .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null) {},
        Alignment.Center,
    ) {
        Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.padding(horizontal = 16.dp)) {
            TableIcon(if (m.p.out == OutReason.CONCEDED) TI.Concede else TI.Ko, null, Color.White.copy(alpha = 0.7f), Modifier.size(if (small) 22.dp else 30.dp))
            Text(
                m.ko, color = Color.White, fontSize = if (small) 24.sp else 34.sp, textAlign = TextAlign.Center, style = TableName,
                maxLines = 2, overflow = TextOverflow.Ellipsis, lineHeight = if (small) 26.sp else 36.sp,
            )
            Text(m.p.name, color = Color.White.copy(alpha = 0.65f), fontSize = 15.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, style = TableName)
            Row(Modifier.padding(top = 10.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                if (m.canRevive) PillButton("Undo", TI.Undo, a.undo)
                else PillButton("Bring back", TI.Undo) { a.act(CounterAction.Revive(m.i)) }
                PillButton("Counters", null) { a.counters(m.i) }
            }
        }
    }
}

@Composable
fun PillButton(text: String, icon: TI? = null, onClick: () -> Unit) {
    Row(
        Modifier.height(40.dp).clip(RoundedCornerShape(20.dp)).background(Color.White).clickable(onClick = onClick).padding(horizontal = 16.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        icon?.let { TableIcon(it, null, Color(0xFF15171D), Modifier.padding(end = 6.dp).size(18.dp)) }
        Text(text, color = Color(0xFF15171D), fontSize = 17.sp, style = TableName.copy(shadow = null), maxLines = 1)
    }
}

/** The winner's panel: a trophy and a short burst of confetti. */
@Composable
private fun Winner(reduced: Boolean, small: Boolean) {
    val t = remember { Animatable(if (reduced) 1f else 0f) }
    LaunchedEffect(Unit) { t.animateTo(1f, tween(1600, easing = LinearEasing)) }
    val pieces = remember {
        val r = Random(7)
        List(46) { Triple(r.nextFloat(), r.nextFloat() * 0.6f + 0.4f, r.nextInt(5)) }
    }
    val colors = listOf(Color(0xFFFFD36B), Color(0xFFFF8A80), Color(0xFF82B1FF), Color(0xFFB9F6CA), Color.White)
    Box(Modifier.fillMaxSize(), Alignment.TopCenter) {
        if (t.value < 1f) {
            Canvas(Modifier.fillMaxSize()) {
                pieces.forEachIndexed { k, (x, speed, c) ->
                    val y = (t.value * speed * 1.4f - 0.15f) * size.height
                    val sway = sin((t.value * 8 + k) * 1.3f) * 14f
                    drawRect(colors[c].copy(alpha = 1f - t.value), topLeft = Offset(x * size.width + sway, y), size = androidx.compose.ui.geometry.Size(9f, 14f))
                }
            }
        }
        // Along the bottom edge, clear of the total on any shape of panel
        Row(
            Modifier.align(Alignment.BottomCenter).padding(bottom = if (small) 8.dp else 12.dp).clip(RoundedCornerShape(16.dp)).background(Color(0xFFFFD36B)).padding(horizontal = 12.dp, vertical = 3.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            TableIcon(TI.Trophy, null, Color(0xFF2A2006), Modifier.size(18.dp))
            Text("Winner", color = Color(0xFF2A2006), fontSize = 17.sp, style = TableName.copy(shadow = null), modifier = Modifier.padding(start = 5.dp))
        }
    }
}

/** A die or coin tumbling in the roller's panel, then the result, facing them. */
@Composable
private fun RollShow(roll: Roll, reduced: Boolean, modifier: Modifier) {
    // Who goes first shows as it is; the light has already run round the table
    val still = reduced || roll.kind == "first"
    var face by remember(roll.id) { mutableStateOf(if (still) roll.result else "") }
    val spin = remember(roll.id) { Animatable(if (still) 1f else 0f) }
    LaunchedEffect(roll.id) {
        if (still) return@LaunchedEffect
        launch { spin.animateTo(1f, tween(650, easing = FastOutSlowInEasing)) }
        val faces = when (roll.kind) {
            "d6" -> (1..6).map { "$it" }
            "d20" -> (1..20).map { "$it" }
            else -> listOf("Heads", "Tails")
        }
        repeat(8) { face = faces.random(); delay(40L + it * 10) }
        face = roll.result
    }
    val icon = when (roll.kind) { "d6" -> TI.D6; "d20" -> TI.D20; "first" -> TI.FirstPlayer; else -> TI.Coin }
    Box(
        modifier.widthIn(min = 150.dp).clip(RoundedCornerShape(24.dp)).background(Color.Black.copy(alpha = 0.72f)).padding(horizontal = 22.dp, vertical = 12.dp),
        Alignment.Center,
    ) {
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            TableIcon(
                icon, null, Color.White.copy(alpha = 0.85f),
                Modifier.size(34.dp).graphicsLayer {
                    rotationZ = spin.value * 720f
                    // A coin flips over
                    if (roll.kind == "coin") scaleX = abs(cos(spin.value * Math.PI.toFloat() * 4))
                },
            )
            Text(face, color = if (roll.best) Color(0xFFFFD36B) else Color.White, maxLines = 1, fontSize = if (face.length > 6) 26.sp else if (face.length > 2) 34.sp else 56.sp, style = LifeDigits, lineHeight = 58.sp)
        }
    }
}

/** A ticking clock while [running]: the time now, every second. */
@Composable
fun rememberNow(running: Boolean): Long {
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(running) {
        while (running) {
            now = System.currentTimeMillis()
            delay(1000 - now % 1000)
        }
        now = System.currentTimeMillis()
    }
    return now
}

