package com.collinpendleton.decklotus.ui

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalView
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.collinpendleton.decklotus.data.CounterAction
import com.collinpendleton.decklotus.data.randomFirst
import com.collinpendleton.decklotus.data.tableLayout
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlin.random.Random

/**
 * The life counter, over the whole app. It opens straight onto a table (the game in progress,
 * or the last table dealt fresh); everything about the table is changed in place. The game lives
 * in [com.collinpendleton.decklotus.data.TableStore], on disk, so leaving, rotating or the app
 * being killed never loses it. Back opens the table menu rather than leaving.
 */
@Composable
fun LifeCounterScreen(onOpenDeck: (Int, String) -> Unit) {
    val deps = appDeps()
    val store = deps.table
    val st by store.state.collectAsStateWithLifecycle()
    val status by store.status.collectAsStateWithLifecycle()
    val history by store.history.collectAsStateWithLifecycle()
    val myName = remember { deps.auth.account?.username }
    val view = LocalView.current
    val haptic = LocalHapticFeedback.current
    val scope = rememberCoroutineScope()

    // The phone sits on the table for the whole game
    DisposableEffect(Unit) {
        view.keepScreenOn = true
        onDispose { view.keepScreenOn = false }
    }
    // In the background the game's clock stops (its length and the chess clock), and picks up
    // where it was on the way back; a pause the players chose themselves stays theirs to end
    var backgrounded by remember { mutableStateOf(false) }
    LifecycleEventEffect(Lifecycle.Event.ON_STOP) {
        if (st.table?.pausedAt == null && st.table?.game?.over == false) {
            store.pause()
            backgrounded = true
        }
        store.saveNow()
    }
    LifecycleEventEffect(Lifecycle.Event.ON_START) {
        if (backgrounded) store.resume()
        backgrounded = false
    }
    // Anything logged earlier and still waiting goes now if it can; records load for the end screen
    LaunchedEffect(Unit) {
        store.flush()
        store.loadHistory()
        store.loadPopular()
        store.retryArt()
    }

    val table = st.table
    if (table == null) {
        LaunchedEffect(Unit) { store.open(myName) }
        Box(Modifier.fillMaxSize().background(Color(0xFF09090B)))
        return
    }

    Immersive()
    val reduced = reducedMotion()
    val g = table.game
    var countersFor by rememberSaveable { mutableStateOf<Int?>(null) }
    var seatFor by rememberSaveable { mutableStateOf<Int?>(null) }
    var planes by rememberSaveable { mutableStateOf(false) }
    var schemes by rememberSaveable { mutableStateOf(false) }
    var picking by remember { mutableStateOf(false) }
    var skip by remember { mutableStateOf(false) }
    var highlight by remember { mutableStateOf<Int?>(null) }
    var rolls by remember { mutableStateOf(mapOf<Int, Roll>()) }
    val paused = table.pausedAt != null
    // Commander damage being entered: to whom, and which partner each player hits with
    var hitting by remember { mutableStateOf<Int?>(null) }
    var which by remember { mutableStateOf(mapOf<Int, Int>()) }
    val target = hitting?.takeIf { !g.over && g.players.getOrNull(it)?.alive == true }
    LaunchedEffect(target) { if (target == null) hitting = null }
    // A new table picks who goes first by itself
    LaunchedEffect(g.startedAt, paused) {
        if (!paused && g.first == null && g.untouched && st.setup.randomFirst) picking = true
    }

    fun show(shown: Map<Int, Roll>, ms: Long = 3_200) {
        rolls = rolls + shown
        scope.launch {
            delay(ms)
            rolls = rolls.filterNot { (i, r) -> shown[i] == r }
        }
    }
    // Who goes first: a light runs round the table, slowing, and stops on someone. At most a
    // second and a half; a tap skips to the answer
    LaunchedEffect(picking) {
        if (!picking) return@LaunchedEffect
        skip = false
        val alive = g.alive.ifEmpty { g.players.indices.toList() }
        val target = randomFirst(g, Random.Default)
        if (!reduced) {
            val start = Random.nextInt(alive.size)
            val laps = if (alive.size <= 3) 3 else 2
            val steps = laps * alive.size + ((alive.indexOf(target) - start).mod(alive.size)) + 1
            val waits = (0 until steps).map { s -> 35.0 + 90.0 * s * s / (steps * steps) }
            val scale = minOf(1.0, 1_400.0 / waits.sum())
            for (s in 0 until steps) {
                if (skip) break
                highlight = alive[(start + s) % alive.size]
                haptic.performHapticFeedback(HapticFeedbackType.VirtualKey)
                delay((waits[s] * scale).toLong())
            }
        }
        highlight = target
        haptic.performHapticFeedback(HapticFeedbackType.LongPress)
        store.dispatch(CounterAction.FirstPlayer(target))
        show(mapOf(target to Roll("first", "Goes first", System.nanoTime())), 2_000)
        delay(if (reduced) 300 else 550)
        highlight = null
        picking = false
    }

    BackHandler {
        when {
            countersFor != null -> countersFor = null
            seatFor != null -> seatFor = null
            planes -> planes = false
            schemes -> schemes = false
            hitting != null -> hitting = null
            paused -> store.resume()
            else -> store.pause()
        }
    }

    val seats = remember(g.players.size) { tableLayout(g.players.size) }
    val board = remember(store) {
        BoardActions(
            act = store::dispatch,
            undo = store::undo,
            counters = { countersFor = it },
            seat = { seatFor = it },
            menu = store::pause,
            pickFirst = { if (!picking) picking = true },
            plane = { planes = true },
            scheme = { schemes = true },
            cmd = { i -> hitting = if (hitting == i) null else i; which = emptyMap() },
            cmdWhich = { i, w -> which = which + (i to w) },
        )
    }
    Box(Modifier.fillMaxSize().background(Color(0xFF09090B))) {
        LifeBoard(table, highlight, rolls, reduced, board, target, which)
        if (picking) {
            Box(Modifier.fillMaxSize().clickable(interactionSource = remember { MutableInteractionSource() }, indication = null) { skip = true })
        }

        val sheet = countersFor
        AnimatedVisibility(sheet != null && sheet < g.players.size, enter = fadeIn(tween(110)), exit = fadeOut(tween(90))) {
            val i = sheet ?: 0
            PlayerSheet(
                i, g, seats.getOrNull(i)?.rotation ?: 0, store::dispatch,
                onRoll = { kind ->
                    countersFor = null
                    val result = rollResult(kind)
                    show(mapOf(i to Roll(kind, result, System.nanoTime())))
                },
                onClose = { countersFor = null },
            )
        }
        val seat = seatFor
        AnimatedVisibility(seat != null && seat < g.players.size, enter = fadeIn(tween(110)), exit = fadeOut(tween(90))) {
            val i = seat ?: 0
            SeatSheet(
                i, g, seats.getOrNull(i)?.rotation ?: 0, st.known,
                SeatActions(
                    rename = { p, n -> store.edit(p) { it.copy(name = n) } },
                    deck = store::setCommander,
                    second = store::setPartner,
                    myDeck = { id, name, commander -> store.pickMyDeck(id, name, commander, open = false, myName = myName) },
                    art = { p, art -> store.edit(p) { it.copy(art = art, artOff = art == null) } },
                    partner = { p, on -> store.edit(p) { it.copy(partner = on) } },
                    swap = { a, b -> store.dispatch(CounterAction.Swap(a, b)) },
                ),
                onClose = { seatFor = null },
            )
        }
        if (planes) PlaneSheet(g, reduced, onRoll = { store.dispatch(CounterAction.PlanarRoll(it)) }, onNewTurn = { store.dispatch(CounterAction.ResetPlanar) }, onPlaneswalk = { store.planeswalk() }, onClose = { planes = false })
        if (schemes) SchemeSheet(g, onNext = { store.nextScheme() }, onAbandon = { store.dispatch(CounterAction.Abandon(it)) }, onClose = { schemes = false })

        if (g.over && !paused) {
            GameOverCard(
                table, status, history, reduced,
                EndActions(
                    undo = store::undo,
                    undoLog = store::undoLog,
                    logNow = { store.logNow(null) },
                    details = store::addDetails,
                    next = store::nextGame,
                    menu = store::pause,
                    leave = store::close,
                    openDeck = { id, name -> store.close(); onOpenDeck(id, name) },
                ),
            )
        }
        AnimatedVisibility(
            paused,
            enter = slideInVertically(tween(if (reduced) 0 else 220)) { it / 6 } + fadeIn(tween(120)),
            exit = slideOutVertically(tween(160)) { it / 6 } + fadeOut(tween(100)),
        ) {
            TableMenu(
                table, st.setup,
                TableMenuActions(
                    resume = store::resume,
                    undo = store::undo,
                    act = store::dispatch,
                    pickFirst = { store.resume(); if (!picking) picking = true },
                    roll = { kind ->
                        store.resume()
                        val id = System.nanoTime()
                        if (kind == "everyone") {
                            val each = g.alive.associateWith { Random.nextInt(1, 21) }
                            val top = each.values.max()
                            show(each.mapValues { (i, v) -> Roll("d20", "$v", id + i, best = v == top && each.values.count { it == top } == 1) })
                        } else show(mapOf(TABLE_ROLL to Roll(kind, rollResult(kind), id)))
                    },
                    setRandomFirst = { on -> store.updateSetup(st.setup.copy(randomFirst = on)) },
                    rematch = store::nextGame,
                    deal = { store.deal(it, myName) },
                    leave = store::close,
                ),
            )
        }
    }
}

private fun rollResult(kind: String) = when (kind) {
    "d6" -> "${Random.nextInt(1, 7)}"
    "d20" -> "${Random.nextInt(1, 21)}"
    else -> if (Random.nextBoolean()) "Heads" else "Tails"
}

/** Hides the status and navigation bars while the table shows; a swipe brings them back for a moment. */
@Composable
private fun Immersive() {
    val view = LocalView.current
    // The system shows the bars again on its own: coming back to the app or from recents, the window
    // getting focus back after the photo picker or a permission dialog, the keyboard going away, or
    // the theme's edge-to-edge setup running again. So rather than hiding them once, hide them
    // whenever they come back while the counter is up.
    DisposableEffect(view) {
        val window = view.context.findActivity()?.window
        val controller = window?.let { WindowCompat.getInsetsController(it, it.decorView) }
        val hide = Runnable {
            controller?.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            controller?.hide(WindowInsetsCompat.Type.systemBars())
        }
        hide.run()
        val focus = android.view.ViewTreeObserver.OnWindowFocusChangeListener { has -> if (has) view.post(hide) }
        view.viewTreeObserver.addOnWindowFocusChangeListener(focus)
        val decor = window?.decorView
        // Bars that came back for good (not a swipe's transient peek, which isn't reported as visible)
        decor?.let { d ->
            androidx.core.view.ViewCompat.setOnApplyWindowInsetsListener(d) { v, insets ->
                if (insets.isVisible(WindowInsetsCompat.Type.statusBars()) || insets.isVisible(WindowInsetsCompat.Type.navigationBars())) {
                    v.removeCallbacks(hide)
                    v.postDelayed(hide, 250)
                }
                androidx.core.view.ViewCompat.onApplyWindowInsets(v, insets)
            }
        }
        onDispose {
            view.viewTreeObserver.removeOnWindowFocusChangeListener(focus)
            decor?.let { androidx.core.view.ViewCompat.setOnApplyWindowInsetsListener(it, null); it.removeCallbacks(hide) }
            controller?.show(WindowInsetsCompat.Type.systemBars())
        }
    }
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) {
        view.context.findActivity()?.window?.let { w ->
            view.post { WindowCompat.getInsetsController(w, w.decorView).hide(WindowInsetsCompat.Type.systemBars()) }
        }
    }
}

private tailrec fun Context.findActivity(): Activity? = when (this) {
    is Activity -> this
    is ContextWrapper -> baseContext.findActivity()
    else -> null
}
