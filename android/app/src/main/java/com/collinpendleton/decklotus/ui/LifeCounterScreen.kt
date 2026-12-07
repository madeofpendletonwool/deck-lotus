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
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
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
import com.collinpendleton.decklotus.data.gameRequest
import com.collinpendleton.decklotus.data.randomFirst
import com.collinpendleton.decklotus.data.summarize
import com.collinpendleton.decklotus.data.tableLayout
import kotlinx.coroutines.delay
import kotlin.random.Random

/**
 * The life counter, over the whole app: setup first, then the table. The game lives in
 * [com.collinpendleton.decklotus.data.TableStore], on disk, so leaving, rotating or the app
 * being killed never loses it. Back opens the pause menu rather than leaving.
 */
@Composable
fun LifeCounterScreen() {
    val deps = appDeps()
    val store = deps.table
    val st by store.state.collectAsStateWithLifecycle()
    val pending by store.pending.collectAsStateWithLifecycle()
    val myName = remember { deps.auth.account?.username }
    val view = LocalView.current
    val haptic = LocalHapticFeedback.current

    // The phone sits on the table for the whole game
    DisposableEffect(Unit) {
        view.keepScreenOn = true
        onDispose { view.keepScreenOn = false }
    }
    LifecycleEventEffect(Lifecycle.Event.ON_STOP) { store.saveNow() }
    // Anything logged earlier and still waiting goes now if it can
    LaunchedEffect(Unit) { store.flush() }

    val table = st.table
    if (table == null) {
        BackHandler { store.show(false) }
        LifeSetup(
            st.setup, myName,
            onChange = store::updateSetup,
            onStart = { store.start(it, myName) },
            onClose = { store.show(false) },
        )
        return
    }

    Immersive()
    val g = table.game
    val now = rememberNow(running = !g.over && (g.clock || g.round > 0) && table.pausedAt == null)
    var sheetFor by rememberSaveable { mutableStateOf<Int?>(null) }
    var picking by remember { mutableStateOf(false) }
    var highlight by remember { mutableStateOf<Int?>(null) }
    val paused = table.pausedAt != null

    // Who goes first: a light runs round the table, slowing, and stops on someone
    LaunchedEffect(picking) {
        if (!picking) return@LaunchedEffect
        val alive = g.alive.ifEmpty { g.players.indices.toList() }
        val target = randomFirst(g, Random.Default)
        val start = Random.nextInt(alive.size)
        val laps = if (alive.size <= 3) 3 else 2
        val steps = laps * alive.size + ((alive.indexOf(target) - start).mod(alive.size)) + 1
        for (s in 0 until steps) {
            highlight = alive[(start + s) % alive.size]
            haptic.performHapticFeedback(HapticFeedbackType.VirtualKey)
            delay(35L + (90L * s * s) / (steps * steps))
        }
        haptic.performHapticFeedback(HapticFeedbackType.LongPress)
        store.dispatch(CounterAction.FirstPlayer(target))
        delay(650)
        highlight = null
        picking = false
    }

    BackHandler {
        when {
            sheetFor != null -> sheetFor = null
            paused -> store.resume()
            else -> store.pause()
        }
    }

    val seats = remember(g.players.size) { tableLayout(g.players.size) }
    Box(Modifier.fillMaxSize().background(Lotus.bg)) {
        LifeBoard(
            table, now, highlight,
            onAction = store::dispatch,
            onUndo = store::undo,
            onPlayerMenu = { sheetFor = it },
            onMenu = store::pause,
            onPickFirst = { if (!picking) picking = true },
        )
        val sheet = sheetFor
        AnimatedVisibility(sheet != null && sheet < g.players.size && !g.over, enter = fadeIn(tween(110)), exit = fadeOut(tween(90))) {
            val i = sheet ?: 0
            PlayerSheet(i, g, seats.getOrNull(i)?.rotation ?: 0, store::dispatch, onClose = { sheetFor = null })
        }
        if (g.over && !paused) {
            val deckId = g.myDeckId
            val mine = g.me?.let { g.players.getOrNull(it) }
            GameOverCard(
                table,
                deckName = mine?.deck?.takeIf { deckId != null && it.isNotBlank() } ?: deckId?.let { "your deck" },
                deckArt = mine?.art,
                waiting = deckId != null && store.pendingFor(pending, deckId).isNotEmpty(),
                onUndo = store::undo,
                onLog = { extras ->
                    val summary = summarize(g)
                    if (summary != null && deckId != null) {
                        store.log(deckId, mine?.deck.orEmpty(), gameRequest(summary, extras))
                    }
                },
                onSkip = store::skipLog,
                onNext = store::nextGame,
                onMenu = store::pause,
                onLeave = store::close,
            )
        }
        AnimatedVisibility(
            paused,
            enter = slideInVertically(tween(220)) { it / 6 } + fadeIn(tween(120)),
            exit = slideOutVertically(tween(160)) { it / 6 } + fadeOut(tween(100)),
        ) {
            TableMenu(
                table, now,
                TableMenuActions(
                    resume = store::resume,
                    undo = store::undo,
                    act = store::dispatch,
                    pickFirst = { store.resume(); if (!picking) picking = true },
                    setClock = store::setClock,
                    newGame = store::nextGame,
                    changePlayers = store::discard,
                    leave = store::close,
                ),
            )
        }
    }
}

/** Hides the status and navigation bars while the table shows; a swipe brings them back for a moment. */
@Composable
private fun Immersive() {
    val view = LocalView.current
    DisposableEffect(view) {
        val window = view.context.findActivity()?.window
        val controller = window?.let { WindowCompat.getInsetsController(it, view) }
        controller?.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        controller?.hide(WindowInsetsCompat.Type.systemBars())
        onDispose { controller?.show(WindowInsetsCompat.Type.systemBars()) }
    }
    // A fresh window (app restored, coming back from another app) shows the bars again
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) {
        view.context.findActivity()?.window?.let { w ->
            view.post { WindowCompat.getInsetsController(w, view).hide(WindowInsetsCompat.Type.systemBars()) }
        }
    }
}

private tailrec fun Context.findActivity(): Activity? = when (this) {
    is Activity -> this
    is ContextWrapper -> baseContext.findActivity()
    else -> null
}
