package com.collinpendleton.decklotus.data

import kotlinx.serialization.Serializable
import kotlin.random.Random

/*
 * The life counter's rules, kept free of Android so they can be tested on the JVM and compared
 * with the web's shared/lifeCounter.js. Everything here is an immutable value; the screen sends
 * [CounterAction]s through [reduce] (or [Table.apply], which adds undo).
 *
 * The rules, plainly:
 *  - Players sit in turn order: index 0, 1, 2... clockwise around the table. In Two-Headed Giant
 *    each entry is a team of two sharing a life total ([GameState.teamSize]).
 *  - A player is out when their life is 0 or less, they have [GameState.poisonOut] or more poison
 *    counters (10; 15 in Two-Headed Giant), they've taken 21 or more damage from any one
 *    commander (partners count separately; only when [GameState.commander]), they conceded, or
 *    their chess clock ran out with [GameState.timeout] on. This is checked after every action,
 *    so undoing (or healing back above 0) brings a player back in.
 *  - Commander damage also takes that much life, unless the action says otherwise.
 *  - With two or more players, the game ends when one player is left (they win) or none are
 *    (a draw). It can also be ended by hand with a winner, or as a draw. Once ended, nothing
 *    changes until it's undone.
 *  - Archenemy: one seat ([GameState.archenemy]) starts on 40 and plays against everyone else
 *    as a team; the team wins together when the archenemy is out ([Ending.team]).
 *  - Turns are only followed with the chess clock on ([GameState.tracksTurns]): its players tap it
 *    anyway, and nobody ends a turn on a phone otherwise. Then [GameState.round] counts rounds from
 *    the first player, skipping players who are out, and is logged as "turns".
 *  - The Monarch and the Initiative belong to at most one player. Leaving the game drops them.
 *  - Chess clock: each player has [GameState.chessMs] for the whole game; the time on their own
 *    turns counts down. At zero the screen shows it in red, and with [GameState.timeout] on the
 *    player is out on time.
 *  - Planechase: the current plane (or phenomenon) and how many times the planar die was rolled
 *    this turn (each roll after the first costs one more mana, until [CounterAction.ResetPlanar]). The deck itself lives outside the
 *    game, with the table store, so undo doesn't copy it.
 */

const val POISON_OUT = 10
const val COMMANDER_OUT = 21
const val MAX_SEATS = 8
const val MIN_SEATS = 2
/** Taps on the same thing within this long count as one change, for undo and the history. */
const val MERGE_MS = 3_000L
/** How far back in the history a change looks for an entry to fold into (the web looks four back). */
const val LOG_LOOKBACK = 4
const val UNDO_LIMIT = 60
const val ARCHENEMY_LIFE = 40

/** The archenemy's starting life: 40, or the table's if that's higher (the web's rule). */
fun archenemyLife(start: Int) = maxOf(ARCHENEMY_LIFE, start)

@Serializable
enum class CounterKind(val label: String, val short: String) {
    POISON("Poison", "Poison"),
    ENERGY("Energy", "Energy"),
    EXPERIENCE("Experience", "Exp."),
    RAD("Rad", "Rad"),
    /** Times the commander was cast from the command zone; the tax is twice this. */
    TAX("Commander tax", "Tax"),
    /** The same for a second (partner) commander; the web's tax2. */
    TAX2("Partner tax", "Tax 2"),
    /** Spells cast this turn. */
    STORM("Storm", "Storm"),
}

@Serializable
enum class OutReason(val label: String, val tag: String?) {
    LIFE("life", null),
    POISON("poison", "poison"),
    COMMANDER("commander damage", "commander-damage"),
    CONCEDED("conceded", "concede"),
    TIME("the clock", "time"),
    /** Knocked out by hand. */
    MANUAL("out", null),
}

@Serializable
enum class DayNight { DAY, NIGHT }

/**
 * Starting points, the web's PRESETS: life, poison to lose, whether commander damage counts,
 * team size, and the format a game is logged under.
 */
@Serializable
enum class TableFormat(val key: String, val label: String, val life: Int, val poison: Int, val commander: Boolean, val teamSize: Int, val logFormat: String?) {
    COMMANDER("commander", "Commander", 40, 10, true, 1, "commander"),
    CONSTRUCTED("constructed", "60-card", 20, 10, false, 1, null),
    BRAWL("brawl", "Brawl", 25, 10, false, 1, "brawl"),
    OATHBREAKER("oathbreaker", "Oathbreaker", 20, 10, false, 1, "oathbreaker"),
    TWO_HEADED("2hg", "Two-Headed Giant", 30, 15, false, 2, "twoheadedgiant"),
    CUSTOM("custom", "Custom", 20, 10, false, 1, null),
}

/** A card shown on the table: a plane, phenomenon or scheme. */
@Serializable
data class TableCard(
    val id: Int,
    val name: String,
    val type: String = "",
    val text: String = "",
    val image: String? = null,
    val art: String? = null,
) {
    val phenomenon get() = type.startsWith("Phenomenon")
    val ongoing get() = type.contains("Ongoing")
}

@Serializable
enum class PlanarFace { BLANK, CHAOS, PLANESWALK }

/** The planar die: four blank sides, one chaos, one planeswalk. */
fun rollPlanar(random: Random): PlanarFace = when (random.nextInt(6)) {
    0 -> PlanarFace.CHAOS
    1 -> PlanarFace.PLANESWALK
    else -> PlanarFace.BLANK
}

@Serializable
data class Player(
    val name: String,
    /** An accent index (rings and glows); the panel itself shows art or a color-identity gradient. */
    val color: Int,
    val life: Int,
    val counters: Map<CounterKind, Int> = emptyMap(),
    /** Damage taken from each commander, keyed by [commanderKey]. */
    val commanderDamage: Map<String, Int> = emptyMap(),
    /** Plays two commanders, whose damage is counted apart. */
    val partner: Boolean = false,
    /** Times the Ring has tempted this player. */
    val ring: Int = 0,
    val blessing: Boolean = false,
    val conceded: Boolean = false,
    /** Their chess clock ran out (and the table plays with timeouts). */
    val timedOut: Boolean = false,
    /** Knocked out by hand. */
    val knockedOut: Boolean = false,
    val out: OutReason? = null,
    /** The round they went out in. */
    val outRound: Int? = null,
    /** Whose commander knocked them out. */
    val outBy: Int? = null,
    /** What they're playing: a commander or deck name, for the log. */
    val deck: String = "",
    /** That deck's colours, WUBRG letters. */
    val deckColors: String = "",
    /** One of your own decks, for the player that's you. */
    val deckId: Int? = null,
    /** Art behind the panel: a card's art crop URL, or a local photo (file:// URI). */
    val art: String? = null,
    /** Time spent on their own turns, for the clock. */
    val clockMs: Long = 0,
    /** The second of partner commanders: its name, colors and art (shown beside [art]). */
    val partnerDeck: String = "",
    val partnerColors: String = "",
    val partnerArt: String? = null,
    /** "No art" was chosen: the colors stay, and no art is looked up for the commander. */
    val artOff: Boolean = false,
) {
    /** The colors of everything they're playing: both partners together. */
    val identity get() = if (partner && partnerColors.isNotEmpty()) "WUBRG".filter { it in deckColors || it in partnerColors } else deckColors

    /** What they're playing, for the log: "Tymna the Weaver & Thrasios, Triton Hero" for partners. */
    val deckLabel get() = if (partner && partnerDeck.isNotBlank() && deck.isNotBlank()) "$deck & $partnerDeck" else deck

    /** The name of one of their commanders ([which] 1 for the partner), when known. */
    fun commanderName(which: Int): String? = (if (which == 1) partnerDeck else deck).takeIf { it.isNotBlank() }

    val alive get() = out == null
    fun counter(kind: CounterKind) = counters[kind] ?: 0
    val poison get() = counter(CounterKind.POISON)
    fun damageFrom(from: Int, which: Int = 0) = commanderDamage[commanderKey(from, which)] ?: 0
    /** The most damage from any one commander. */
    val worstCommander get() = commanderDamage.values.maxOrNull() ?: 0
}

/** "2" for player 2's commander, "2b" for their partner. */
fun commanderKey(from: Int, which: Int) = if (which == 0) "$from" else "${from}b"

/** A change to someone's life or counters, for the history and the log. [at] is ms since the game started. */
@Serializable
data class LifeEvent(
    val at: Long,
    val player: Int,
    /** "life", a [CounterKind] name in lower case, or "commander". */
    val kind: String,
    val delta: Int,
    /** The value after the change. */
    val value: Int,
    /** For commander damage: whose commander, and which of a partner pair (0 or 1). */
    val from: Int? = null,
    val which: Int? = null,
    /** For events that aren't a number changing ("out", "monarch"…): what happened, as the web logs it. */
    val note: String? = null,
)

/** How a game ended by hand: the web's keys and the tags they log. */
val END_HOWS = listOf("alt-win" to "Alternate win", "concede" to "Everyone else conceded", "time" to "Time", "other" to "Other")

/**
 * How a game ended. [winner] is a player index; null with [draw], or when a team won together
 * ([team], Archenemy). [manual] when ended by hand.
 */
@Serializable
data class Ending(val winner: Int? = null, val draw: Boolean = false, val manual: Boolean = false, val team: List<Int> = emptyList(), val how: String? = null) {
    fun won(i: Int) = winner == i || i in team
    /** Everyone who won. */
    val winners get() = listOfNotNull(winner) + team
}

/** Best of [bestOf] games between the same players. [winners] holds each finished game's winner (null: a draw). */
@Serializable
data class Match(val id: String, val bestOf: Int = 3, val game: Int = 1, val winners: List<Int?> = emptyList()) {
    fun wins(player: Int) = winners.count { it == player }
    /** The player who has won the match, if anyone has. */
    fun winner(): Int? = winners.filterNotNull().groupingBy { it }.eachCount().entries.firstOrNull { it.value > bestOf / 2 }?.key
    /** Someone has won, or every game has been played (draws). */
    val finished get() = winner() != null || winners.size >= bestOf
}

@Serializable
data class GameState(
    val players: List<Player>,
    val startingLife: Int,
    /** Commander damage is tracked. */
    val commander: Boolean,
    /** The player that's the signed-in user, if any. */
    val me: Int? = null,
    val startedAt: Long,
    val endedAt: Long? = null,
    /** Time that doesn't count toward the game: paused, in the background, or the table left idle. */
    val pausedMs: Long = 0,
    /** When the game last changed, for spotting a table left idle. */
    val activeAt: Long? = null,
    /** 0 without the chess clock, or until a first player is chosen. */
    val round: Int = 0,
    val active: Int? = null,
    val first: Int? = null,
    val turnStartedAt: Long? = null,
    val monarch: Int? = null,
    val initiative: Int? = null,
    val dayNight: DayNight? = null,
    val ending: Ending? = null,
    val log: List<LifeEvent> = emptyList(),
    val match: Match? = null,
    val format: TableFormat = TableFormat.COMMANDER,
    val poisonOut: Int = POISON_OUT,
    /** People per panel: 2 in Two-Headed Giant. */
    val teamSize: Int = 1,
    /** Chess clock: each player's time for the whole game; null for none. */
    val chessMs: Long? = null,
    /** Chess clock: time given back to a player each time they pass (blitz). */
    val chessIncrementMs: Long = 0,
    /** A player whose chess clock runs out is out. */
    val timeout: Boolean = false,
    /** The archenemy's seat, in an Archenemy game. */
    val archenemy: Int? = null,
    /** Planechase is on. */
    val planechase: Boolean = false,
    val plane: TableCard? = null,
    /** Planar die rolls this turn: the next one costs this much mana. */
    val planarRolls: Int = 0,
    /** The archenemy's scheme in motion, and schemes still ongoing. */
    val scheme: TableCard? = null,
    val ongoing: List<TableCard> = emptyList(),
) {
    val over get() = ending != null
    /** Whose turn it is only matters to the chess clock. */
    val tracksTurns get() = chessMs != null
    /** Nothing has happened yet but who goes first, dice and seats. */
    val untouched get() = !over && log.all { it.kind in setOf("first", "turn", "swap") }
    val alive get() = players.indices.filter { players[it].alive }
    val myDeckId get() = me?.let { players.getOrNull(it)?.deckId }

    /** Chess time left for [i] at [now], or null without a chess clock. */
    fun chessLeft(i: Int, now: Long): Long? = chessMs?.let { budget ->
        val p = players.getOrNull(i) ?: return null
        budget - p.clockMs - (if (i == active && !over) turnTime(this, now) else 0)
    }
}

sealed interface CounterAction {
    /** Same key within [MERGE_MS]: one undo step. Null: always its own step. */
    val mergeKey: String? get() = null

    data class Life(val player: Int, val delta: Int) : CounterAction {
        override val mergeKey get() = "life:$player"
    }
    data class Count(val player: Int, val kind: CounterKind, val delta: Int) : CounterAction {
        override val mergeKey get() = "count:$player:$kind"
    }
    /** [player] takes [delta] damage from [from]'s commander ([which] 1 for a partner). */
    data class CommanderDamage(val player: Int, val from: Int, val which: Int = 0, val delta: Int, val lifeToo: Boolean = true) : CounterAction {
        override val mergeKey get() = "cmd:$player:$from:$which"
    }
    data class Monarch(val player: Int?) : CounterAction
    data class Initiative(val player: Int?) : CounterAction
    data class Ring(val player: Int, val delta: Int) : CounterAction
    data class Blessing(val player: Int, val on: Boolean) : CounterAction
    data class Concede(val player: Int, val conceded: Boolean = true) : CounterAction
    data class SetDayNight(val value: DayNight?) : CounterAction
    /** Knocked out by hand (not a concession). */
    data class KnockOut(val player: Int) : CounterAction
    /** Back in the game, with any numbers that had them out put back in range. */
    data class Revive(val player: Int) : CounterAction
    /** [first] goes first (and has the clock, with a chess clock). */
    data class FirstPlayer(val first: Int) : CounterAction
    data object PassTurn : CounterAction
    /** Ends the game by hand: [winner] wins ([how], from [END_HOWS]), or a draw when null. */
    data class End(val winner: Int?, val how: String = "other") : CounterAction
    data class Rename(val player: Int, val name: String) : CounterAction
    /** [player]'s chess clock ran out. */
    data class TimeOut(val player: Int) : CounterAction
    /** Planeswalk to [card] (null leaves the planes). */
    data class Planeswalk(val card: TableCard?) : CounterAction
    /** The planar die was rolled (showing [face]); the next roll this turn costs one more. */
    data class PlanarRoll(val face: PlanarFace) : CounterAction
    /** A new turn: the next planar die roll is free again. */
    data object ResetPlanar : CounterAction
    /** The archenemy sets [card] in motion; an ongoing scheme stays out until abandoned. */
    data class SetScheme(val card: TableCard) : CounterAction
    data class Abandon(val cardId: Int) : CounterAction
    /** Seats [a] and [b] change places; everything that refers to them follows. */
    data class Swap(val a: Int, val b: Int) : CounterAction
}

/** A table left alone longer than this is idle: only this much of the gap counts toward the game's length. */
const val IDLE_CAP_MS = 10 * 60_000L

/**
 * [action] applied to [g] at [now] (ms). Returns [g] itself when nothing changes. A long gap since
 * the last change (the table left out overnight) mostly doesn't count toward the game's length.
 */
fun reduce(g: GameState, action: CounterAction, now: Long): GameState {
    val last = g.activeAt
    val idle = if (last != null && !g.over) (now - last - IDLE_CAP_MS).coerceAtLeast(0) else 0
    val base = if (idle > 0) g.copy(pausedMs = g.pausedMs + idle) else g
    val next = step(base, action, now)
    if (next === base) return g
    return next.copy(activeAt = now)
}

private fun step(g: GameState, action: CounterAction, now: Long): GameState {
    if (g.over && action !is CounterAction.Swap) return g
    val n = g.players.size
    fun ok(p: Int) = p in 0 until n
    val next: GameState = when (action) {
        is CounterAction.Life -> {
            if (!ok(action.player) || action.delta == 0) return g
            val p = g.players[action.player]
            g.withPlayer(action.player, p.copy(life = p.life + action.delta))
                .logged(now, action.player, "life", action.delta, p.life + action.delta)
        }
        is CounterAction.Count -> {
            if (!ok(action.player) || action.delta == 0) return g
            val p = g.players[action.player]
            val value = (p.counter(action.kind) + action.delta).coerceAtLeast(0)
            if (value == p.counter(action.kind)) return g
            g.withPlayer(action.player, p.copy(counters = p.counters + (action.kind to value)))
                .logged(now, action.player, action.kind.name.lowercase(), value - p.counter(action.kind), value)
        }
        is CounterAction.CommanderDamage -> {
            if (!ok(action.player) || !ok(action.from) || action.player == action.from || action.delta == 0) return g
            val p = g.players[action.player]
            val key = commanderKey(action.from, action.which)
            val before = p.commanderDamage[key] ?: 0
            val value = (before + action.delta).coerceAtLeast(0)
            val change = value - before
            if (change == 0) return g
            val hit = p.copy(
                commanderDamage = if (value == 0) p.commanderDamage - key else p.commanderDamage + (key to value),
                life = if (action.lifeToo) p.life - change else p.life,
            )
            g.withPlayer(action.player, hit).logged(now, action.player, "commander", change, value, action.from, action.which)
                .let { if (action.lifeToo) it.logged(now, action.player, "life", -change, hit.life) else it }
        }
        is CounterAction.Monarch -> {
            if (action.player != null && (!ok(action.player) || !g.players[action.player].alive)) return g
            if (g.monarch == action.player) return g
            g.copy(monarch = action.player).noted(now, action.player, "monarch")
        }
        is CounterAction.Initiative -> {
            if (action.player != null && (!ok(action.player) || !g.players[action.player].alive)) return g
            if (g.initiative == action.player) return g
            g.copy(initiative = action.player).noted(now, action.player, "initiative")
        }
        is CounterAction.Ring -> {
            if (!ok(action.player)) return g
            val p = g.players[action.player]
            val ring = (p.ring + action.delta).coerceAtLeast(0)
            if (ring == p.ring) return g
            g.withPlayer(action.player, p.copy(ring = ring)).logged(now, action.player, "ring", ring - p.ring, ring)
        }
        is CounterAction.Blessing -> if (ok(action.player)) g.withPlayer(action.player, g.players[action.player].copy(blessing = action.on)).noted(now, action.player, "blessing", value = if (action.on) 1 else 0) else return g
        is CounterAction.Concede -> if (ok(action.player)) g.withPlayer(action.player, g.players[action.player].copy(conceded = action.conceded)) else return g
        is CounterAction.SetDayNight -> if (g.dayNight == action.value) return g else g.copy(dayNight = action.value).noted(now, null, "daynight", action.value?.name?.lowercase())
        is CounterAction.KnockOut -> if (ok(action.player) && g.players[action.player].alive) g.withPlayer(action.player, g.players[action.player].copy(knockedOut = true)) else return g
        is CounterAction.Revive -> {
            if (!ok(action.player) || g.players[action.player].alive) return g
            val p = g.players[action.player]
            g.withPlayer(action.player, p.copy(
                conceded = false, knockedOut = false, timedOut = false,
                life = p.life.coerceAtLeast(1),
                counters = if (p.poison >= g.poisonOut) p.counters + (CounterKind.POISON to g.poisonOut - 1) else p.counters,
                commanderDamage = if (g.commander) p.commanderDamage.mapValues { it.value.coerceAtMost(COMMANDER_OUT - 1) } else p.commanderDamage,
                // Out on time: a minute to play on with
                clockMs = if (p.timedOut && g.chessMs != null) minOf(p.clockMs, g.chessMs - 60_000) else p.clockMs,
            ))
        }
        is CounterAction.FirstPlayer -> {
            if (!ok(action.first)) return g
            if (!g.tracksTurns) {
                if (g.first == action.first) return g
                g.copy(first = action.first).noted(now, action.first, "first")
            } else {
                g.copy(first = action.first, active = action.first, round = 1, turnStartedAt = now).noted(now, action.first, "first")
            }
        }
        CounterAction.PassTurn -> {
            if (!g.tracksTurns) return g
            val active = g.active ?: return g
            val (to, wrapped) = nextSeat(g, active)
            if (to == null) return g
            g.copy(
                players = g.players.mapIndexed { i, p -> 
                    (if (i == active) p.copy(clockMs = p.clockMs + turnTime(g, now) - g.chessIncrementMs) else p).let { it.copy(counters = it.counters - CounterKind.STORM) }
                },
                active = to,
                round = if (wrapped) g.round + 1 else g.round,
                turnStartedAt = now,
                planarRolls = 0,
            )
        }
        is CounterAction.End -> {
            if (action.winner != null && !ok(action.winner)) return g
            return g.copy(ending = Ending(action.winner, draw = action.winner == null, manual = true, how = action.how.takeIf { action.winner != null }), endedAt = now, players = stopClock(g, now))
                .noted(now, action.winner, "end", if (action.winner == null) "draw" else action.how)
        }
        is CounterAction.Rename -> {
            if (!ok(action.player)) return g
            val name = action.name.trim().take(40)
            if (name.isEmpty()) return g
            g.withPlayer(action.player, g.players[action.player].copy(name = name))
        }
        is CounterAction.TimeOut -> {
            if (!ok(action.player) || !g.timeout || !g.tracksTurns || g.players[action.player].timedOut) return g
            g.withPlayer(action.player, g.players[action.player].copy(timedOut = true))
        }
        is CounterAction.Planeswalk -> g.copy(plane = action.card)
        CounterAction.ResetPlanar -> if (g.planarRolls == 0) return g else g.copy(planarRolls = 0)
        is CounterAction.PlanarRoll -> g.copy(planarRolls = g.planarRolls + 1)
        is CounterAction.SetScheme -> g.copy(
            scheme = action.card,
            ongoing = if (action.card.ongoing && g.ongoing.none { it.id == action.card.id }) g.ongoing + action.card else g.ongoing,
        )
        is CounterAction.Abandon -> {
            if (g.ongoing.none { it.id == action.cardId }) return g
            g.copy(ongoing = g.ongoing.filterNot { it.id == action.cardId })
        }
        is CounterAction.Swap -> {
            if (!ok(action.a) || !ok(action.b) || action.a == action.b) return g
            return swapSeats(g, action.a, action.b).noted(now, action.a, "swap", from = action.b)
        }
    }
    return settle(next, now)
}

/** Time spent on the current turn so far. */
fun turnTime(g: GameState, now: Long): Long = g.turnStartedAt?.let { (now - it).coerceAtLeast(0) } ?: 0

private fun stopClock(g: GameState, now: Long): List<Player> {
    val a = g.active ?: return g.players
    return g.players.mapIndexed { i, p -> if (i == a) p.copy(clockMs = p.clockMs + turnTime(g, now)) else p }
}

/**
 * The next player still in, clockwise from [from], and whether play passed the first player's
 * seat getting there (a new round). Null when nobody else is in.
 */
fun nextSeat(g: GameState, from: Int): Pair<Int?, Boolean> {
    val n = g.players.size
    var wrapped = false
    for (step in 1..n) {
        val i = (from + step) % n
        if (i == g.first) wrapped = true
        if (g.players[i].alive) return (if (i == from) null else i) to wrapped
    }
    return null to false
}

private fun GameState.withPlayer(i: Int, p: Player) = copy(players = players.toMutableList().also { it[i] = p })

/**
 * Adds a history entry, folding it into a recent one (within [MERGE_MS], among the last
 * [LOG_LOOKBACK]) about the same thing. Commander damage logs a life entry after it, so a run of
 * hits stays two entries, as on the web.
 */
private fun GameState.logged(now: Long, player: Int, kind: String, delta: Int, value: Int, from: Int? = null, which: Int? = null): GameState {
    val at = (now - startedAt - pausedMs).coerceAtLeast(0)
    for (j in log.indices.reversed().take(LOG_LOOKBACK)) {
        val e = log[j]
        if (at - e.at >= MERGE_MS) break
        if (e.player == player && e.kind == kind && e.from == from && e.which == which) {
            val merged = e.copy(at = at, delta = e.delta + delta, value = value)
            return copy(log = if (merged.delta == 0) log.filterIndexed { k, _ -> k != j } else log.toMutableList().also { it[j] = merged })
        }
    }
    return copy(log = log + LifeEvent(at, player, kind, delta, value, from, which))
}

/** Adds something that happened, other than a number changing, to the history. */
private fun GameState.noted(now: Long, player: Int?, kind: String, note: String? = null, value: Int = 0, from: Int? = null): GameState =
    copy(log = log + LifeEvent((now - startedAt - pausedMs).coerceAtLeast(0), player ?: -1, kind, 0, value, from, note = note))

/** The web's word for why someone is out. */
val OutReason.key get() = when (this) {
    OutReason.LIFE -> "life"
    OutReason.COMMANDER -> "commander"
    OutReason.POISON -> "poison"
    OutReason.CONCEDED -> "concede"
    OutReason.TIME -> "time"
    OutReason.MANUAL -> "manual"
}

/** Why [p] is out of the game, or null if they're still in; with the commander that did it. */
fun outReason(p: Player, poisonOut: Int = POISON_OUT, commander: Boolean = true): Pair<OutReason, Int?>? {
    if (p.conceded) return OutReason.CONCEDED to null
    if (p.timedOut) return OutReason.TIME to null
    if (p.knockedOut) return OutReason.MANUAL to null
    if (commander) p.commanderDamage.entries.firstOrNull { it.value >= COMMANDER_OUT }?.let { e ->
        return OutReason.COMMANDER to e.key.trimEnd('b').toIntOrNull()
    }
    if (p.poison >= poisonOut) return OutReason.POISON to null
    if (p.life <= 0) return OutReason.LIFE to null
    return null
}

/** Marks who's out (and who's back in), hands off the Monarch and the Initiative, and ends the game when it's decided. */
fun settle(g: GameState, now: Long): GameState {
    val players = g.players.map { p ->
        val why = outReason(p, g.poisonOut, g.commander)
        when {
            why == null -> if (p.out != null) p.copy(out = null, outRound = null, outBy = null) else p
            p.out == why.first && p.outBy == why.second -> p
            else -> p.copy(out = why.first, outRound = p.outRound ?: g.round.takeIf { it > 0 }, outBy = why.second)
        }
    }
    var s = g.copy(players = players)
    players.forEachIndexed { i, p ->
        val was = g.players[i].out
        if (was == null && p.out != null) s = s.noted(now, i, "out", p.out.key)
        else if (was != null && p.out == null) s = s.noted(now, i, "back")
    }
    if (s.monarch != null && !players[s.monarch!!].alive) s = s.copy(monarch = null)
    if (s.initiative != null && !players[s.initiative!!].alive) s = s.copy(initiative = null)
    // The player whose turn it was went out: play moves on
    s.active?.let { a -> if (!players[a].alive) nextSeat(s, a).let { (to, wrapped) -> if (to != null) s = s.copy(active = to, round = if (wrapped) s.round + 1 else s.round, turnStartedAt = now) } }
    val alive = s.alive
    val arch = s.archenemy?.takeIf { it in players.indices && players.size >= MIN_SEATS }
    val ending = when {
        players.size < MIN_SEATS -> null
        // Archenemy: the rest win together once the archenemy is out
        arch != null && !players[arch].alive -> {
            val team = players.indices.filter { it != arch && players[it].alive }
            if (team.isEmpty()) Ending(draw = true) else Ending(team = team)
        }
        alive.size <= 1 -> Ending(alive.firstOrNull(), draw = alive.isEmpty())
        else -> null
    }
    if (ending != null) s = s.copy(ending = ending, endedAt = now, players = stopClock(s, now))
    return s
}

/**
 * [g] with seats [a] and [b] swapped: the players change places, and everything that names a
 * seat (commander damage, the history, the Monarch, whose turn it is, the match) follows them.
 */
fun swapSeats(g: GameState, a: Int, b: Int): GameState {
    fun m(i: Int) = when (i) { a -> b; b -> a; else -> i }
    fun mn(i: Int?) = i?.let(::m)
    fun key(k: String): String {
        val partner = k.endsWith("b")
        val from = k.trimEnd('b').toIntOrNull() ?: return k
        return commanderKey(m(from), if (partner) 1 else 0)
    }
    val players = g.players.indices.map { i ->
        val p = g.players[m(i)]
        p.copy(commanderDamage = p.commanderDamage.mapKeys { key(it.key) }, outBy = mn(p.outBy))
    }
    return g.copy(
        players = players,
        log = g.log.map { it.copy(player = if (it.player < 0) -1 else m(it.player), from = mn(it.from)) },
        me = mn(g.me), active = mn(g.active), first = mn(g.first),
        monarch = mn(g.monarch), initiative = mn(g.initiative), archenemy = mn(g.archenemy),
        ending = g.ending?.let { e -> e.copy(winner = mn(e.winner), team = e.team.map(::m)) },
        match = g.match?.let { mt -> mt.copy(winners = mt.winners.map(::mn)) },
    )
}

// ---------------------------------------------------------------------------------------------
// Undo
// ---------------------------------------------------------------------------------------------

/**
 * A state to go back to. The history only ever grows at the end or changes one of its last
 * [LOG_LOOKBACK] entries, so a step keeps its length and those entries rather than a copy of the
 * whole history (the web's { logLen, logTail }). [logTail] is the single entry older saves kept.
 */
@Serializable
data class UndoStep(val game: GameState, val logSize: Int, val logTail: LifeEvent? = null, val tail: List<LifeEvent> = emptyList()) {
    fun restore(current: List<LifeEvent>): GameState {
        val kept = tail.ifEmpty { listOfNotNull(logTail) }
        return game.copy(log = current.take((logSize - kept.size).coerceAtLeast(0)) + kept)
    }

    companion object {
        fun of(g: GameState) = UndoStep(g.copy(log = emptyList()), g.log.size, tail = g.log.takeLast(LOG_LOOKBACK))
    }
}

/** How long the game has been played at [now]: time paused, in the background or idle left out. */
fun GameState.playedMs(now: Long): Long = (now - startedAt - pausedMs).coerceAtLeast(0)

/** A game and the states it can go back to. [pausedAt] is set while the pause menu is open. */
@Serializable
data class Table(
    val game: GameState,
    val undo: List<UndoStep> = emptyList(),
    val lastKey: String? = null,
    val lastAt: Long = 0,
    val pausedAt: Long? = null,
    /** The ended game was logged or skipped since it last ended. */
    val logHandled: Boolean = false,
    /** This game was sent to the play log (and not taken back). */
    val logged: Boolean = false,
) {
    val canUndo get() = undo.isNotEmpty()

    /** Applies [action]; taps on the same thing in quick succession undo together. */
    fun apply(action: CounterAction, now: Long): Table {
        val next = reduce(game, action, now)
        if (next == game) return this
        val key = action.mergeKey
        val merge = key != null && key == lastKey && now - lastAt < MERGE_MS
        return copy(
            game = next,
            undo = if (merge) undo else (undo + UndoStep.of(game)).takeLast(UNDO_LIMIT),
            lastKey = key, lastAt = now,
        )
    }

    /**
     * A change that isn't a move in the game (a name, a deck, art): made to the game and to every
     * state undo can go back to, so undoing never brings the old name back.
     */
    fun edit(f: (GameState) -> GameState): Table = copy(game = f(game), undo = undo.map { it.copy(game = f(it.game)) })

    fun undo(): Table = if (undo.isEmpty()) this else copy(game = undo.last().restore(game.log), undo = undo.dropLast(1), lastKey = null, logHandled = false)

    /** A fresh game with the same players (the next of a match, or a rematch). */
    fun next(now: Long): Table = Table(nextGame(game, now))

    fun pause(now: Long): Table = if (pausedAt != null) this else copy(pausedAt = now)

    /** Back from the pause menu: the time away doesn't count against the player whose turn it is. */
    fun resume(now: Long): Table {
        val at = pausedAt ?: return this
        val away = (now - at).coerceAtLeast(0)
        if (game.over) return copy(pausedAt = null)
        return copy(pausedAt = null, game = game.copy(turnStartedAt = game.turnStartedAt?.plus(away), pausedMs = game.pausedMs + away, activeAt = game.activeAt?.plus(away)))
    }
}

/** A table saved when every game had turns and a turn timer, as it is now. Undo steps too. */
fun Table.withoutTurns(): Table {
    fun fix(g: GameState) = if (g.tracksTurns) g else g.copy(active = null, round = 0, turnStartedAt = null)
    return copy(game = fix(game), undo = undo.map { it.copy(game = fix(it.game)) })
}

/** Changes one player's details (not a move: see [Table.edit]). */
fun GameState.editPlayer(i: Int, f: (Player) -> Player): GameState =
    if (i !in players.indices) this else copy(players = players.toMutableList().also { it[i] = f(it[i]) })

// ---------------------------------------------------------------------------------------------
// Setting up
// ---------------------------------------------------------------------------------------------

@Serializable
data class SeatSetup(
    val name: String = "",
    val color: Int = 0,
    val deck: String = "",
    val deckColors: String = "",
    val partner: Boolean = false,
    /** Art behind this seat's panel (a card's art crop, or a local photo). */
    val art: String? = null,
    val partnerDeck: String = "",
    val partnerColors: String = "",
    val partnerArt: String? = null,
    val artOff: Boolean = false,
)

/**
 * The table as it was last set up, kept for next time: opening the counter deals a fresh game
 * from it straight away. [seats] always holds [MAX_SEATS]. The user's own seat ([me]) takes its
 * deck from [deckId] / [deckName] / [deckArt].
 */
@Serializable
data class Setup(
    val count: Int = 4,
    val life: Int = 40,
    val commander: Boolean = true,
    val seats: List<SeatSetup> = List(MAX_SEATS) { SeatSetup(color = it) },
    /** Which seat is the signed-in user; null for nobody. */
    val me: Int? = 0,
    val deckId: Int? = null,
    val deckName: String? = null,
    val deckArt: String? = null,
    val deckColors: String = "",
    val bestOfThree: Boolean = false,
    /** A new table picks who goes first by itself. */
    val randomFirst: Boolean = true,
    val format: TableFormat = TableFormat.COMMANDER,
    /** Chess clock minutes per player; null for none. */
    val chessMinutes: Int? = null,
    /** Seconds given back per pass on the chess clock. */
    val chessIncrementSec: Int = 0,
    val timeout: Boolean = false,
    /** The archenemy's seat; null for a normal game. */
    val archenemy: Int? = null,
    val planechase: Boolean = false,
) {
    /** The name shown for seat [i]: what was typed, or "Player 3". */
    fun nameOf(i: Int, myName: String?): String =
        seats.getOrNull(i)?.name?.trim()?.takeIf { it.isNotEmpty() } ?: (if (i == me && !myName.isNullOrBlank()) myName else "Player ${i + 1}")

    fun normalized(): Setup {
        val n = count.coerceIn(MIN_SEATS, MAX_SEATS)
        return copy(
            count = n,
            life = life.coerceIn(1, 999),
            seats = (seats + List(MAX_SEATS) { SeatSetup(color = it) }).take(MAX_SEATS),
            me = me?.takeIf { it in 0 until n },
            bestOfThree = bestOfThree && n == 2 && format != TableFormat.TWO_HEADED,
            archenemy = archenemy?.takeIf { it in 0 until n && format != TableFormat.TWO_HEADED },
            chessMinutes = chessMinutes?.coerceIn(1, 180),
        )
    }

    /** [format]'s starting points applied: life, commander damage, and a fitting table size. */
    fun withFormat(f: TableFormat): Setup = copy(
        format = f, life = if (f == TableFormat.CUSTOM) life else f.life, commander = f.commander,
        count = if (f == TableFormat.TWO_HEADED) 2 else count,
        archenemy = if (f == TableFormat.TWO_HEADED) null else archenemy,
    )
}

/** Starting life for the usual formats. */
val LIFE_PRESETS = listOf(20 to "Standard", 25 to "Brawl", 30 to "Two-Headed Giant", 40 to "Commander")

/** Chess clock presets: minutes per player. Blitz is 5 minutes each. */
data class ClockPreset(val key: String, val label: String, val minutes: Int, val incrementSec: Int)

/** The web's CLOCK_PRESETS: total time each and the time given back per pass. */
val CLOCK_PRESETS = listOf(
    ClockPreset("blitz3", "Blitz 3+2", 3, 2),
    ClockPreset("blitz5", "Blitz 5+3", 5, 3),
    ClockPreset("rapid15", "Rapid 15+5", 15, 5),
    ClockPreset("casual25", "25 minutes", 25, 0),
)

/** A fresh game from [setup]. [myName] names the user's seat when it has no name of its own. */
fun newGame(setup: Setup, now: Long, myName: String? = null, matchId: String? = null): GameState {
    val s = setup.normalized()
    return GameState(
        players = (0 until s.count).map { i ->
            val seat = s.seats[i]
            val mine = i == s.me
            Player(
                name = s.nameOf(i, myName),
                color = seat.color,
                life = if (i == s.archenemy) archenemyLife(s.life) else s.life,
                partner = s.commander && seat.partner,
                deck = if (mine) s.deckName.orEmpty() else seat.deck.trim(),
                deckColors = if (mine) s.deckColors else seat.deckColors,
                deckId = if (mine) s.deckId else null,
                art = if (mine) (seat.art ?: s.deckArt) else seat.art,
                partnerDeck = if (mine) "" else seat.partnerDeck.trim(),
                partnerColors = if (mine) "" else seat.partnerColors,
                partnerArt = if (mine) null else seat.partnerArt,
                artOff = seat.artOff,
            )
        },
        startingLife = s.life,
        commander = s.commander,
        me = s.me,
        startedAt = now,
        match = if (s.bestOfThree) Match(matchId ?: "m$now") else null,
        format = s.format,
        poisonOut = s.format.poison,
        teamSize = s.format.teamSize,
        chessMs = s.chessMinutes?.let { it * 60_000L },
        chessIncrementMs = if (s.chessMinutes != null) s.chessIncrementSec.coerceIn(0, 600) * 1000L else 0,
        timeout = s.chessMinutes != null && s.timeout,
        archenemy = s.archenemy,
        planechase = s.planechase,
    )
}

/**
 * The setup that deals [g]'s table again: who sits where, their names, decks and art, and the
 * table's settings. Kept after every change so the next game (or opening the counter tomorrow)
 * starts with the same table.
 */
fun setupFrom(g: GameState, base: Setup): Setup {
    val seats = base.normalized().seats.toMutableList()
    g.players.forEachIndexed { i, p ->
        seats[i] = seats[i].copy(
            name = if (p.name == "Player ${i + 1}") "" else p.name,
            color = p.color, partner = p.partner, art = p.art,
            deck = if (i == g.me) seats[i].deck else p.deck,
            deckColors = if (i == g.me) seats[i].deckColors else p.deckColors,
            partnerDeck = p.partnerDeck, partnerColors = p.partnerColors, partnerArt = p.partnerArt, artOff = p.artOff,
        )
    }
    val mine = g.me?.let { g.players.getOrNull(it) }
    return base.copy(
        count = g.players.size, life = g.startingLife, commander = g.commander, seats = seats, me = g.me,
        deckId = mine?.deckId ?: base.deckId.takeIf { mine == null },
        deckName = mine?.deck?.takeIf { mine.deckId != null } ?: base.deckName.takeIf { mine == null },
        deckArt = if (mine != null) (if (mine.deckId != null) base.deckArt else null) else base.deckArt,
        deckColors = mine?.deckColors ?: base.deckColors,
        format = g.format, archenemy = g.archenemy, planechase = g.planechase,
        chessMinutes = g.chessMs?.let { (it / 60_000L).toInt() }, chessIncrementSec = (g.chessIncrementMs / 1000).toInt(), timeout = g.timeout,
    )
}

/**
 * The next game of a match (or a rematch): same players, decks and settings, everything else
 * reset. In a match, the loser of the last game goes first, as the rules have it; otherwise
 * nobody is picked yet.
 */
fun nextGame(g: GameState, now: Long): GameState {
    val lastWinner = g.ending?.winner
    val match = g.match?.let { m ->
        // A decided match starts over as a new one (the rematch)
        if (g.matchSoFar()?.finished == true) Match(id = "m$now", bestOf = m.bestOf)
        else if (g.over) m.copy(game = m.game + 1, winners = m.winners + lastWinner) else m
    }
    val fresh = g.copy(
        players = g.players.mapIndexed { i, it ->
            Player(
                name = it.name, color = it.color, life = if (i == g.archenemy) archenemyLife(g.startingLife) else g.startingLife,
                partner = it.partner, deck = it.deck, deckColors = it.deckColors, deckId = it.deckId, art = it.art,
                partnerDeck = it.partnerDeck, partnerColors = it.partnerColors, partnerArt = it.partnerArt, artOff = it.artOff,
            )
        },
        startedAt = now, endedAt = null, pausedMs = 0, activeAt = null, round = 0, active = null, first = null, turnStartedAt = null,
        monarch = null, initiative = null, dayNight = null, ending = null, log = emptyList(),
        match = match, plane = null, planarRolls = 0, scheme = null, ongoing = emptyList(),
    )
    val loser = if (match != null && g.players.size == 2 && lastWinner != null) 1 - lastWinner else null
    return if (loser != null) reduce(fresh, CounterAction.FirstPlayer(loser), now) else fresh
}

/** The match with this game counted once it's over: whether the match is decided, and by whom. */
fun GameState.matchSoFar(): Match? = match?.let { if (over) it.copy(winners = it.winners + ending?.winner) else it }

/** A random player still in, to go first. */
fun randomFirst(g: GameState, random: Random): Int = g.alive.ifEmpty { g.players.indices.toList() }.random(random)

// ---------------------------------------------------------------------------------------------
// The table's shape
// ---------------------------------------------------------------------------------------------

/**
 * Where a seat's panel sits on a portrait screen, as fractions of its width and height, and
 * how far it's turned (degrees clockwise) to face its player: 0 faces the bottom edge, 180 the
 * top, 90 the left side and 270 the right.
 */
data class SeatRect(val x: Float, val y: Float, val w: Float, val h: Float, val rotation: Int)

/**
 * The panels for [n] players, clockwise around the table from the bottom left, where the phone's
 * owner sits (the web's seatLayout). Players sit along the phone's long sides; odd counts put one
 * at the top, and two sit at the two ends.
 */
fun tableLayout(n: Int): List<SeatRect> {
    require(n in MIN_SEATS..MAX_SEATS)
    if (n == 2) return listOf(SeatRect(0f, 0.5f, 1f, 0.5f, 0), SeatRect(0f, 0f, 1f, 0.5f, 180))
    val side = n / 2
    val topH = if (n % 2 == 0) 0f else if (n == 3) 0.34f else 0.22f
    val rowH = (1f - topH) / side
    return buildList {
        for (r in side - 1 downTo 0) add(SeatRect(0f, topH + r * rowH, 0.5f, rowH, 90))
        if (topH > 0f) add(SeatRect(0f, 0f, 1f, topH, 180))
        for (r in 0 until side) add(SeatRect(0.5f, topH + r * rowH, 0.5f, rowH, 270))
    }
}

/**
 * How far down the screen (0 to 1) the middle button sits: on a corner where panels meet, as
 * near the middle as there is one, so it covers no one's life total.
 */
fun hubY(n: Int): Float {
    if (n == 2) return 0.5f
    val edges = tableLayout(n).filter { it.rotation == 90 || it.rotation == 270 }.flatMap { listOf(it.y, it.y + it.h) }
    return edges.minBy { kotlin.math.abs(it - 0.5f) }
}

// ---------------------------------------------------------------------------------------------
// Summing up, for the play log
// ---------------------------------------------------------------------------------------------

@Serializable
data class OpponentSummary(val name: String, val deck: String = "", val colors: String = "")

/** A finished game from the user's side, ready to log: the fields of shared/lifeCounter.js `summarize()`. */
data class GameSummary(
    val result: String,
    val players: Int,
    /** 1-based place in turn order; null when nobody was picked to go first. */
    val seat: Int?,
    /** The other players in turn order, from the first player (or from the user when nobody was picked). */
    val opponents: List<OpponentSummary>,
    /** The table's round when the game ended; null without the chess clock. */
    val turns: Int?,
    val how: String,
    val tags: List<String>,
    val format: String?,
    val startedAt: Long,
    val durationSeconds: Long,
    val lifeLog: LifeLog,
    val matchId: String?,
    val gameNumber: Int?,
    /** The game's id for the server, so sending it twice logs it once. */
    val clientRef: String,
)

/** The id a game is logged under (client_ref): the phone's start time, unique enough per user. */
fun gameRef(g: GameState): String = "and-${g.startedAt}"

/**
 * [g] summed up for the user's seat, or null when nobody is the user or it isn't over. The text
 * and tags follow the web's: "Won. Bob: commander damage (Alice, Edgar); Cy: poison."
 */
fun summarize(g: GameState): GameSummary? {
    val me = g.me ?: return null
    val ending = g.ending ?: return null
    val n = g.players.size
    val mine = g.players.getOrNull(me) ?: return null
    val result = when {
        ending.draw || ending.winners.isEmpty() -> "draw"
        ending.won(me) -> "win"
        else -> "loss"
    }
    val seat = g.first?.let { f -> (me - f + n) % n + 1 }
    val from = g.first ?: me
    val turns = g.round.takeIf { it > 0 }
    val when_ = turns?.let { " on turn $it" }.orEmpty()
    fun whoOut(p: Player): String = when (p.out) {
        OutReason.CONCEDED -> "${p.name} conceded"
        OutReason.COMMANDER -> "${p.name}: commander damage" + (p.outBy?.let { g.players.getOrNull(it) }?.let { by ->
            " (" + by.name + (if (by.deck.isNotBlank()) ", ${by.deck}" else "") + ")"
        }.orEmpty())
        else -> "${p.name}: ${p.out?.label ?: "out"}"
    }
    val parts = mutableListOf<String>()
    val tags = linkedSetOf<String>()
    val outs = g.players.withIndex().filter { it.value.out != null }.sortedBy { (i, _) -> g.log.indexOfLast { it.player == i && it.kind == "out" } }
    if (g.archenemy != null) parts += if (g.archenemy == me) "Archenemy." else "Archenemy: ${g.players[g.archenemy].name}."
    if (g.planechase) parts += "Planechase."
    when (result) {
        "win" -> {
            parts += "Won$when_${if (ending.how == "alt-win") " with an alternate win" else ""}."
            outs.forEach { it.value.out?.tag?.let(tags::add) }
        }
        "loss" -> {
            val out = mine.out
            parts += when (out) {
                OutReason.CONCEDED -> "Conceded$when_."
                null -> "Lost$when_${if (ending.how == "alt-win") " to an alternate win" else ""}."
                OutReason.MANUAL -> "Lost$when_."
                else -> "Lost$when_ to ${out.label}."
            }
            out?.tag?.let(tags::add)
            g.players.getOrNull(ending.winner ?: -1)?.let { w -> parts += w.name + (if (w.deck.isNotBlank()) " (${w.deck})" else "") + " won." }
        }
        else -> parts += "Draw$when_."
    }
    ending.how?.takeIf { it in setOf("alt-win", "concede", "time") }?.let(tags::add)
    val others = outs.filter { it.index != me }.map { whoOut(it.value) }
    if (others.isNotEmpty()) parts += others.joinToString("; ") + "."
    return GameSummary(
        result = result,
        players = n * g.teamSize,
        seat = seat,
        // "Player 3" is a seat nobody named, not a name to remember
        opponents = (0 until n).map { (from + it) % n }.filter { it != me }.map { i ->
            val p = g.players[i]
            OpponentSummary(if (p.name == "Player ${i + 1}") "" else p.name, p.deckLabel, p.identity)
        },
        turns = turns,
        how = parts.joinToString(" ").take(500),
        tags = tags.toList(),
        format = g.format.logFormat ?: if (g.commander) "commander" else null,
        startedAt = g.startedAt,
        durationSeconds = (g.playedMs(g.endedAt ?: g.startedAt) + 500) / 1000,
        lifeLog = lifeLog(g.startingLife, g.players.map { it.name }, g.log, starts = g.archenemy?.let { a -> g.players.indices.map { if (it == a) archenemyLife(g.startingLife) else g.startingLife } }),
        matchId = g.match?.id,
        gameNumber = g.match?.game,
        clientRef = gameRef(g),
    )
}

/** "1:05:09", "12:04" or "0:42". */
fun clockText(ms: Long): String {
    val s = (ms / 1000).coerceAtLeast(0)
    val h = s / 3600
    val m = (s % 3600) / 60
    val sec = s % 60
    return if (h > 0) "%d:%02d:%02d".format(h, m, sec) else "%d:%02d".format(m, sec)
}

/** "42 min", "1 h 5 min", "under a minute". */
fun durationText(seconds: Long): String {
    val m = seconds / 60
    return when {
        m < 1 -> "under a minute"
        m < 60 -> "$m min"
        else -> "${m / 60} h${if (m % 60 > 0) " ${m % 60} min" else ""}"
    }
}

/**
 * Life totals over time for a chart: for each player, (seconds into the game, life) points from
 * the start through every life change to the end.
 */
fun lifeSeries(g: GameState): List<List<Pair<Long, Int>>> {
    val end = g.playedMs(g.endedAt ?: g.startedAt) / 1000
    return g.players.indices.map { i ->
        val start = if (i == g.archenemy) archenemyLife(g.startingLife) else g.startingLife
        val points = mutableListOf(0L to start)
        g.log.filter { it.player == i && it.kind == "life" }.forEach { points += (it.at / 1000) to it.value }
        points += maxOf(end, points.last().first) to g.players[i].life
        points
    }
}

// ---------------------------------------------------------------------------------------------
// What the panels say and look like (shared/lifeCounter.js KO_LINES, IDENTITY_TONES, lifeHistory)
// ---------------------------------------------------------------------------------------------

/** What a knocked-out panel says, by reason: the web's KO_LINES. */
val KO_LINES = mapOf(
    "life" to listOf("Buried", "Gone to the graveyard", "Bonked", "Flatlined", "Turned to dust", "Taken out back", "Composted"),
    "commander" to listOf("Commandeered", "Twenty-one and done", "Bonked by a commander", "Voltroned", "Generaled"),
    "poison" to listOf("Poisoned", "Compleated", "Phyrexianized", "Went green round the gills", "Ten too many"),
    "concede" to listOf("Scooped", "White flag", "Rage-quit", "Walked off the table", "Gone for snacks"),
    "manual" to listOf("Knocked out", "Mana screwed into the void", "Exiled", "Milled to nothing", "Bonked"),
    "time" to listOf("Out of time", "Flagged", "Too slow", "The clock won"),
)

/** The line [i]'s panel shows while they're out: picked by player and moment, so it stays put. */
fun koLine(g: GameState, i: Int): String {
    val p = g.players.getOrNull(i) ?: return ""
    val lines = KO_LINES.getValue((p.out ?: return "").key)
    val at = g.log.lastOrNull { it.player == i && it.kind == "out" }?.at ?: 0
    val key = "p${i + 1}:${g.startedAt}:$at"
    var h = 0L
    key.forEach { h = (h * 31 + it.code) and 0xFFFFFFFFL }
    return lines[(h % lines.size).toInt()]
}

/** Muted tones for a panel with no art, one per identity color (C: colorless or unknown): the web's IDENTITY_TONES. */
val IDENTITY_TONES = mapOf('W' to 0xFFB8A77A, 'U' to 0xFF2C5A86, 'B' to 0xFF4A3D55, 'R' to 0xFF9A3B2C, 'G' to 0xFF2E6A45, 'C' to 0xFF5D6470)

/** The tones (ARGB) for a color identity, WUBRG order, at least one. */
fun identityTones(colors: String): List<Long> {
    val set = colors.uppercase().toSet()
    return "WUBRG".filter { it in set }.map { IDENTITY_TONES.getValue(it) }.ifEmpty { listOf(IDENTITY_TONES.getValue('C')) }
}

/** A recent life change: the total before it and the change. */
data class LifeStep(val from: Int, val delta: Int)

/** [i]'s last [limit] life changes, oldest first (taps close together are one change). */
fun lifeHistory(g: GameState, i: Int, limit: Int = 4): List<LifeStep> {
    val out = ArrayList<LifeStep>(limit)
    for (j in g.log.indices.reversed()) {
        val e = g.log[j]
        if (e.kind == "life" && e.player == i) out += LifeStep(e.value - e.delta, e.delta)
        if (out.size >= limit) break
    }
    return out.asReversed()
}
