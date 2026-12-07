package com.collinpendleton.decklotus.ui

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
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
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shadow
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil3.compose.AsyncImage
import com.collinpendleton.decklotus.data.CounterAction
import com.collinpendleton.decklotus.data.CounterKind
import com.collinpendleton.decklotus.data.DayNight
import com.collinpendleton.decklotus.data.GameState
import com.collinpendleton.decklotus.data.OutReason
import com.collinpendleton.decklotus.data.Player
import com.collinpendleton.decklotus.data.Table
import com.collinpendleton.decklotus.data.clockText
import com.collinpendleton.decklotus.data.hubY
import com.collinpendleton.decklotus.data.tableLayout
import com.collinpendleton.decklotus.data.turnTime
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

/** Bold player colours, readable with white text on top in either theme. */
val PLAYER_COLORS = listOf(
    Color(0xFFC8423F), // red
    Color(0xFF2D6FD6), // blue
    Color(0xFF1F9459), // green
    Color(0xFFC77A12), // amber
    Color(0xFF7D4FD8), // violet
    Color(0xFF138D8D), // teal
    Color(0xFFC94487), // pink
    Color(0xFF4C5A70), // slate
)

fun playerColor(i: Int) = PLAYER_COLORS[i.mod(PLAYER_COLORS.size)]

private val Shade = Shadow(Color.Black.copy(alpha = 0.45f), blurRadius = 8f)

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

/**
 * The table: one panel per player, each facing its seat, with the menu button in the middle.
 * [highlight] lights one panel (picking who goes first).
 */
@Composable
fun LifeBoard(
    table: Table,
    now: Long,
    highlight: Int?,
    onAction: (CounterAction) -> Unit,
    onUndo: () -> Unit,
    onPlayerMenu: (Int) -> Unit,
    onMenu: () -> Unit,
    onPickFirst: () -> Unit,
) {
    val g = table.game
    val seats = remember(g.players.size) { tableLayout(g.players.size) }
    val gap = 3.dp
    Box(Modifier.fillMaxSize().background(if (Lotus.isDark) Color.Black else Lotus.surface3)) {
        Layout(
            content = {
                g.players.forEachIndexed { i, p ->
                    Rotated(seats[i].rotation, Modifier.padding(gap / 2)) {
                        // Undo on a knocked-out panel only when undoing brings this player back
                        val revives = !p.alive && table.undo.lastOrNull()?.game?.players?.getOrNull(i)?.alive == true
                        PlayerPanel(i, p, g, now, seats[i].rotation, highlight == i, canUndo = revives, onAction = onAction, onUndo = onUndo, onMenu = { onPlayerMenu(i) })
                    }
                }
            },
            modifier = Modifier.fillMaxSize().padding(gap / 2),
        ) { measurables, c ->
            val w = c.maxWidth
            val h = c.maxHeight
            val placed = measurables.mapIndexed { i, m ->
                val s = seats[i]
                val x = (s.x * w).toInt()
                val y = (s.y * h).toInt()
                val pw = ((s.x + s.w) * w).toInt() - x
                val ph = ((s.y + s.h) * h).toInt() - y
                Triple(m.measure(Constraints.fixed(pw, ph)), x, y)
            }
            layout(w, h) { placed.forEach { (p, x, y) -> p.place(x, y) } }
        }
        // Where panels meet, near the middle
        val y = remember(g.players.size) { hubY(g.players.size) }
        BoxWithConstraints(Modifier.fillMaxSize()) {
            val cy = maxHeight * y
            Hub(
                g, table.canUndo, onMenu, onUndo, onPickFirst, { onAction(CounterAction.SetDayNight(it)) },
                Modifier.align(Alignment.TopCenter).offset(y = cy - HUB / 2),
            )
        }
    }
}

private val HUB = 60.dp

/** The round number (or a menu mark) in the middle of the table; opens the menu. */
@Composable
private fun Hub(g: GameState, canUndo: Boolean, onMenu: () -> Unit, onUndo: () -> Unit, onPickFirst: () -> Unit, onDayNight: (DayNight) -> Unit, modifier: Modifier) {
    Box(modifier.size(HUB * 3, HUB), Alignment.Center) {
        Box(
            Modifier.size(HUB).clip(CircleShape).background(Color(0xFF101114)).border(2.dp, Color.White.copy(alpha = 0.14f), CircleShape)
                .clickable(onClick = onMenu),
            Alignment.Center,
        ) {
            if (g.round > 0) {
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    Text("${g.round}", color = Color.White, fontSize = 22.sp, fontWeight = FontWeight.Bold, lineHeight = 22.sp)
                    Text("ROUND", color = Color.White.copy(alpha = 0.6f), fontSize = 8.sp, fontWeight = FontWeight.SemiBold, letterSpacing = 0.8.sp, lineHeight = 9.sp)
                }
            } else {
                Icon(LotusIcons.Menu, "Menu", tint = Color.White, modifier = Modifier.size(26.dp))
            }
        }
        // Undo sits beside the menu: one tap away from a mis-tap
        if (canUndo && !g.over) {
            SmallRound(LotusIcons.Undo, "Undo", onUndo, Modifier.align(Alignment.CenterStart).padding(start = HUB / 2 - 4.dp))
        }
        val right = Modifier.align(Alignment.CenterEnd).padding(end = HUB / 2 - 4.dp)
        val dn = g.dayNight
        when {
            g.over -> Unit
            g.round == 0 -> SmallRound(LotusIcons.Die, "Pick who goes first", onPickFirst, right)
            // Day or night, once it's begun: tap to flip
            dn != null -> SmallRound(
                if (dn == DayNight.DAY) LotusIcons.Sun else LotusIcons.Moon, if (dn == DayNight.DAY) "Day" else "Night",
                { onDayNight(if (dn == DayNight.DAY) DayNight.NIGHT else DayNight.DAY) }, right,
                tint = if (dn == DayNight.DAY) Color(0xFFFFD36B) else Color(0xFFB9C6FF),
            )
        }
    }
}

@Composable
private fun SmallRound(icon: ImageVector, label: String, onClick: () -> Unit, modifier: Modifier, tint: Color = Color.White) {
    Box(
        modifier.size(40.dp).clip(CircleShape).background(Color(0xFF101114)).border(1.5.dp, Color.White.copy(alpha = 0.14f), CircleShape).clickable(onClick = onClick),
        Alignment.Center,
    ) { Icon(icon, label, tint = tint, modifier = Modifier.size(20.dp)) }
}

/**
 * One player's panel, drawn upright for them: name, life, and their counters. Tapping the left
 * half takes a life, the right half gives one; holding moves ten at a time.
 */
@Composable
private fun PlayerPanel(
    i: Int, p: Player, g: GameState, now: Long, rotation: Int, lit: Boolean, canUndo: Boolean,
    onAction: (CounterAction) -> Unit, onUndo: () -> Unit, onMenu: () -> Unit,
) {
    val base = playerColor(p.color)
    val active = g.active == i && !g.over
    val shape = RoundedCornerShape(18.dp)
    val glow by animateColorAsState(if (lit) Color.White else if (active) Color.White.copy(alpha = 0.85f) else Color.Transparent, tween(120), label = "glow")
    BoxWithConstraints(
        Modifier.fillMaxSize().clip(shape).background(base).border(if (lit) 5.dp else 3.dp, glow, shape),
    ) {
        val small = maxHeight < 150.dp || maxWidth < 170.dp
        if (p.art != null) {
            AsyncImage(model = p.art, contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
            Box(Modifier.fillMaxSize().background(Brush.verticalGradient(listOf(base.copy(alpha = 0.45f), Color.Black.copy(alpha = 0.35f), base.copy(alpha = 0.5f)))))
        }
        if (lit) Box(Modifier.fillMaxSize().background(Color.White.copy(alpha = 0.25f)))

        // Life, with the tap halves under everything else
        val scope = rememberCoroutineScope()
        val haptic = LocalHapticFeedback.current
        val act by rememberUpdatedState(onAction)
        val enabled = p.alive && !g.over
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
                            act(CounterAction.Life(i, 10 * sign))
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
                        act(CounterAction.Life(i, sign))
                        haptic.performHapticFeedback(HapticFeedbackType.VirtualKey)
                    }
                }
            },
        )
        LifeNumber(i, p, g, Modifier.align(Alignment.Center), maxWidth, maxHeight)
        // − and + marks at the edges, so the halves explain themselves
        Text("−", color = Color.White.copy(alpha = 0.55f), fontSize = if (small) 24.sp else 30.sp, modifier = Modifier.align(Alignment.CenterStart).padding(start = 14.dp))
        Text("+", color = Color.White.copy(alpha = 0.55f), fontSize = if (small) 24.sp else 30.sp, modifier = Modifier.align(Alignment.CenterEnd).padding(end = 14.dp))

        // Name and the player's menu along the top. The middle button sits where panels meet: on
        // a side panel that's an end of this row, on an end panel its middle
        val sideways = rotation % 180 != 0
        val nameMax = (maxWidth / 2 - 110.dp).coerceAtLeast(60.dp)
        Row(
            Modifier.fillMaxWidth().align(Alignment.TopCenter).padding(start = if (sideways) 40.dp else 14.dp, top = 6.dp, end = if (sideways) 36.dp else 4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (g.monarch == i) Badge(LotusIcons.Crown, "Monarch", Color(0xFFFFD36B))
            if (g.initiative == i) Badge(LotusIcons.Door, "Initiative", Color(0xFFFFB38A))
            Text(
                p.name, color = Color.White, fontSize = if (small) 14.sp else 16.sp, fontWeight = FontWeight.SemiBold,
                maxLines = 1, overflow = TextOverflow.Ellipsis, style = TextStyle(shadow = Shade),
                modifier = if (sideways) Modifier.weight(1f) else Modifier.widthIn(max = nameMax),
            )
            if (!sideways) Spacer(Modifier.weight(1f))
            Box(Modifier.size(44.dp).clip(CircleShape).clickable(onClick = onMenu), Alignment.Center) {
                Box(Modifier.size(32.dp).clip(CircleShape).background(Color.Black.copy(alpha = 0.28f)), Alignment.Center) {
                    Icon(LotusIcons.More, "Counters for ${p.name}", tint = Color.White, modifier = Modifier.size(20.dp))
                }
            }
        }

        // Counters that aren't zero, and the turn, along the bottom
        Column(Modifier.align(Alignment.BottomCenter).fillMaxWidth().padding(horizontal = 10.dp, vertical = 8.dp), horizontalAlignment = Alignment.CenterHorizontally) {
            CounterStrip(p, g, small)
            if (active) {
                Spacer(Modifier.height(6.dp))
                TurnPill(g, now, small, onAction)
            } else if (g.clock && g.round > 0) {
                Text(clockText(p.clockMs), color = Color.White.copy(alpha = 0.75f), fontSize = 12.sp, modifier = Modifier.padding(top = 4.dp))
            }
        }

        // Out of the game: say why, with undo right there
        AnimatedVisibility(!p.alive, enter = fadeIn(tween(120)), exit = fadeOut(tween(100))) {
            Box(Modifier.fillMaxSize().background(Color.Black.copy(alpha = 0.62f)).clickable(interactionSource = remember { MutableInteractionSource() }, indication = null) {}, Alignment.Center) {
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    Text(p.name, color = Color.White.copy(alpha = 0.8f), fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(horizontal = 16.dp))
                    Text(
                        when (p.out) {
                            OutReason.CONCEDED -> "Conceded"
                            OutReason.POISON -> "Out · poison"
                            OutReason.COMMANDER -> "Out · commander damage"
                            else -> "Out"
                        },
                        color = Color.White, fontSize = if (small) 18.sp else 24.sp, fontWeight = FontWeight.Bold, textAlign = TextAlign.Center,
                    )
                    Row(Modifier.padding(top = 10.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        if (p.out == OutReason.CONCEDED && !g.over) PillButton("Back in") { onAction(CounterAction.Concede(i, false)) }
                        else if (canUndo && !g.over) PillButton("Undo", LotusIcons.Undo, onUndo)
                        if (!g.over) PillButton("Counters", null, onMenu)
                    }
                }
            }
        }
    }
}

@Composable
private fun Badge(icon: ImageVector, label: String, tint: Color) {
    Box(Modifier.padding(end = 6.dp).size(24.dp).clip(CircleShape).background(Color.Black.copy(alpha = 0.35f)), Alignment.Center) {
        Icon(icon, label, tint = tint, modifier = Modifier.size(16.dp))
    }
}

@Composable
fun PillButton(text: String, icon: ImageVector? = null, onClick: () -> Unit) {
    Row(
        Modifier.height(40.dp).clip(RoundedCornerShape(20.dp)).background(Color.White).clickable(onClick = onClick).padding(horizontal = 16.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        icon?.let { Icon(it, null, tint = Color(0xFF15171D), modifier = Modifier.padding(end = 6.dp).size(18.dp)) }
        Text(text, color = Color(0xFF15171D), fontSize = 14.sp, fontWeight = FontWeight.SemiBold, maxLines = 1)
    }
}

/** The life total, as big as the panel allows, with the running change above it. */
@Composable
private fun LifeNumber(i: Int, p: Player, g: GameState, modifier: Modifier, w: Dp, h: Dp) {
    val density = LocalDensity.current
    val digits = p.life.toString().length.coerceAtLeast(2)
    val size = with(density) { minOf(h * 0.46f, w * (0.62f / digits)).toSp() }
    // The latest change to this player's life, shown while it's fresh
    val last = g.log.lastOrNull { it.player == i && (it.kind == "life" || it.kind == "commander") }
    var showDelta by remember { mutableStateOf(false) }
    LaunchedEffect(last) {
        val age = last?.let { System.currentTimeMillis() - (g.startedAt + it.at) } ?: Long.MAX_VALUE
        showDelta = age < 2600
        if (showDelta) {
            delay(2600 - age)
            showDelta = false
        }
    }
    Box(modifier, Alignment.Center) {
        Text(
            "${p.life}", color = Color.White, fontSize = size, fontWeight = FontWeight.Bold, lineHeight = size,
            letterSpacing = (-2).sp, style = TextStyle(shadow = Shade), maxLines = 1,
        )
        val change = last?.let { if (it.kind == "commander") -it.delta else it.delta }
        androidx.compose.animation.AnimatedVisibility(
            showDelta && change != null && change != 0,
            enter = fadeIn(tween(90)) + scaleIn(tween(90), initialScale = 0.8f), exit = fadeOut(tween(160)),
            modifier = Modifier.align(Alignment.TopCenter).offset(y = with(density) { -(size.toDp() * 0.42f) }),
        ) {
            val c = change ?: 0
            Text(
                if (c > 0) "+$c" else "−${-c}", color = Color.White, fontSize = 18.sp, fontWeight = FontWeight.Bold,
                modifier = Modifier.clip(RoundedCornerShape(10.dp)).background(Color.Black.copy(alpha = 0.3f)).padding(horizontal = 8.dp, vertical = 1.dp),
            )
        }
    }
}

/** Little labels for whatever counters a player has: poison, commander damage, energy... */
@Composable
private fun CounterStrip(p: Player, g: GameState, small: Boolean) {
    val items = buildList {
        if (p.poison > 0) add("Poison ${p.poison}" to (p.poison >= 7))
        if (g.commander) {
            val worst = p.commanderDamage.values.maxOrNull() ?: 0
            if (worst > 0) add("Cmdr ${worst}" to (worst >= 15))
        }
        CounterKind.entries.filter { it != CounterKind.POISON }.forEach { k ->
            val v = p.counter(k)
            if (v > 0) add((if (k == CounterKind.TAX) "Tax ${v * 2}" else "${k.short} $v") to false)
        }
        if (p.ring > 0) add("Ring ${p.ring.coerceAtMost(4)}" to false)
        if (p.blessing) add("Blessing" to false)
    }
    if (items.isEmpty()) return
    Row(horizontalArrangement = Arrangement.spacedBy(5.dp)) {
        items.take(if (small) 3 else 5).forEach { (text, warn) ->
            Text(
                text, color = Color.White, fontSize = 12.sp, fontWeight = FontWeight.SemiBold, maxLines = 1,
                modifier = Modifier.clip(RoundedCornerShape(8.dp)).background(if (warn) Color(0xCC8E1D1D) else Color.Black.copy(alpha = 0.3f)).padding(horizontal = 7.dp, vertical = 2.dp),
            )
        }
        if (items.size > (if (small) 3 else 5)) Text("+${items.size - (if (small) 3 else 5)}", color = Color.White.copy(alpha = 0.8f), fontSize = 12.sp)
    }
}

/** Whose turn it is: the clock and the button to pass. */
@Composable
private fun TurnPill(g: GameState, now: Long, small: Boolean, onAction: (CounterAction) -> Unit) {
    val haptic = LocalHapticFeedback.current
    Row(
        Modifier.height(if (small) 34.dp else 40.dp).clip(RoundedCornerShape(20.dp)).background(Color.White)
            .clickable { haptic.performHapticFeedback(HapticFeedbackType.LongPress); onAction(CounterAction.PassTurn) }
            .padding(horizontal = 14.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (g.clock) {
            Text(clockText(turnTime(g, now)), color = Color(0xFF15171D), fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
            Box(Modifier.padding(horizontal = 8.dp).width(1.dp).height(14.dp).background(Color(0x3315171D)))
        }
        Text("Pass turn", color = Color(0xFF15171D), fontSize = 14.sp, fontWeight = FontWeight.SemiBold, maxLines = 1)
        Text(" ›", color = Color(0xFF15171D), fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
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
