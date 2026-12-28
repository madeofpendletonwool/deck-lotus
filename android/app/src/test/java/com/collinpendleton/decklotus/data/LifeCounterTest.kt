package com.collinpendleton.decklotus.data

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.random.Random

class LifeCounterTest {
    private val t0 = 1_000_000L

    private fun game(n: Int = 4, life: Int = 40, commander: Boolean = true, me: Int? = 0) =
        newGame(Setup(count = n, life = life, commander = commander, me = me, deckId = 7, deckName = "Atraxa"), t0, myName = "Collin")

    private fun GameState.act(vararg actions: CounterAction, at: Long = t0 + 10_000): GameState =
        actions.fold(this) { g, a -> reduce(g, a, at) }

    @Test
    fun setupMakesPlayers() {
        val g = game()
        assertEquals(4, g.players.size)
        assertTrue(g.players.all { it.life == 40 })
        assertEquals("Collin", g.players[0].name)
        assertEquals("Player 2", g.players[1].name)
        assertEquals(7, g.players[0].deckId)
        assertEquals("Atraxa", g.players[0].deck)
        assertNull(g.players[1].deckId)
        assertEquals(7, g.myDeckId)
    }

    @Test
    fun lifeAndKnockOut() {
        var g = game(n = 3, life = 20).act(CounterAction.Life(1, -5))
        assertEquals(15, g.players[1].life)
        g = g.act(CounterAction.Life(1, -15))
        assertEquals(OutReason.LIFE, g.players[1].out)
        assertFalse(g.over)
        // Healing brings them back
        g = g.act(CounterAction.Life(1, 3))
        assertNull(g.players[1].out)
    }

    @Test
    fun poisonKnocksOutAtTen() {
        var g = game(n = 3).act(CounterAction.Count(2, CounterKind.POISON, 9))
        assertNull(g.players[2].out)
        g = g.act(CounterAction.Count(2, CounterKind.POISON, 1))
        assertEquals(OutReason.POISON, g.players[2].out)
        // Counters don't go below zero
        val h = game().act(CounterAction.Count(1, CounterKind.ENERGY, -3))
        assertEquals(0, h.players[1].counter(CounterKind.ENERGY))
    }

    @Test
    fun commanderDamageTakesLifeAndKnocksOutAt21FromOneCommander() {
        var g = game().act(CounterAction.CommanderDamage(1, from = 0, delta = 20))
        assertEquals(20, g.players[1].life)
        assertEquals(20, g.players[1].damageFrom(0))
        // 20 from one commander and 20 from another is not lethal
        g = g.act(CounterAction.CommanderDamage(1, from = 2, delta = 19))
        assertNull(g.players[1].out)
        g = g.act(CounterAction.CommanderDamage(1, from = 0, delta = 1))
        assertEquals(OutReason.COMMANDER, g.players[1].out)
        assertEquals(0, g.players[1].outBy)
    }

    @Test
    fun partnersCountApart() {
        val p = Setup(count = 2, commander = true, seats = List(MAX_SEATS) { SeatSetup(color = it, partner = it == 1) })
        var g = newGame(p, t0)
        assertTrue(g.players[1].partner)
        g = g.act(CounterAction.CommanderDamage(0, from = 1, which = 0, delta = 15, lifeToo = false), CounterAction.CommanderDamage(0, from = 1, which = 1, delta = 15, lifeToo = false))
        assertNull(g.players[0].out)
        assertEquals(40, g.players[0].life)
        assertEquals(15, g.players[0].damageFrom(1, 1))
        // Nobody takes their own commander's damage
        assertSame(g, reduce(g, CounterAction.CommanderDamage(0, from = 0, delta = 3), t0))
    }

    @Test
    fun lastPlayerStandingWins() {
        val g = game(n = 3).act(CounterAction.Life(1, -40), CounterAction.Concede(2))
        assertTrue(g.over)
        assertEquals(0, g.ending!!.winner)
        assertFalse(g.ending!!.manual)
        assertEquals(t0 + 10_000, g.endedAt)
        // Nothing changes once it's over
        assertSame(g, reduce(g, CounterAction.Life(0, -1), t0 + 11_000))
    }

    @Test
    fun everyoneOutAtOnceIsADraw() {
        val g = game(n = 2, life = 1).act(CounterAction.FirstPlayer(0))
        // Both at 0 in one step can't happen by taps, but a shared life drain can do it via a manual draw
        val drawn = reduce(g, CounterAction.End(null), t0 + 5)
        assertTrue(drawn.ending!!.draw)
        assertTrue(drawn.ending!!.manual)
    }

    @Test
    fun monarchAndInitiativeAreExclusiveAndDropWhenOut() {
        var g = game().act(CounterAction.Monarch(1), CounterAction.Initiative(1))
        assertEquals(1, g.monarch)
        g = g.act(CounterAction.Monarch(2))
        assertEquals(2, g.monarch)
        g = g.act(CounterAction.Life(1, -40))
        assertNull(g.initiative)
        g = g.act(CounterAction.Concede(2))
        assertNull(g.monarch)
    }

    @Test
    fun turnsCountRoundsAndSkipPlayersWhoAreOut() {
        var g = game(n = 3).copy(chessMs = 1_500_000).act(CounterAction.FirstPlayer(1), at = t0)
        assertEquals(1, g.active)
        assertEquals(1, g.round)
        g = g.act(CounterAction.PassTurn, at = t0 + 60_000)
        assertEquals(2, g.active)
        assertEquals(60_000, g.players[1].clockMs)
        g = g.act(CounterAction.PassTurn)
        assertEquals(0, g.active)
        assertEquals(1, g.round)
        g = g.act(CounterAction.PassTurn)
        assertEquals(1, g.active)
        assertEquals(2, g.round)
        // Player 2 goes out; play skips them
        g = g.act(CounterAction.Concede(2), CounterAction.PassTurn)
        assertEquals(0, g.active)
        // A player going out on their own turn passes it on
        g = g.act(CounterAction.Life(0, -40))
        assertTrue(g.over)
    }

    @Test
    fun theFirstSeatGoingOutStillEndsRounds() {
        var g = game(n = 3).copy(chessMs = 1_500_000).act(CounterAction.FirstPlayer(0))
        g = g.act(CounterAction.Concede(0))
        assertEquals(1, g.active)
        g = g.act(CounterAction.PassTurn, CounterAction.PassTurn)
        // 1 → 2 → (0 is out) 1: passing seat 0 starts round 2
        assertEquals(1, g.active)
        assertEquals(2, g.round)
    }

    @Test
    fun stormResetsEachTurn() {
        val g = game().copy(chessMs = 1_500_000).act(CounterAction.FirstPlayer(0), CounterAction.Count(1, CounterKind.STORM, 3))
        assertEquals(3, g.players[1].counter(CounterKind.STORM))
        assertEquals(0, g.act(CounterAction.PassTurn).players[1].counter(CounterKind.STORM))
    }

    @Test
    fun historyMergesQuickTaps() {
        var g = game()
        g = reduce(g, CounterAction.Life(1, -1), t0 + 1000)
        g = reduce(g, CounterAction.Life(1, -1), t0 + 1500)
        g = reduce(g, CounterAction.Life(1, -1), t0 + 2000)
        assertEquals(1, g.log.size)
        assertEquals(-3, g.log[0].delta)
        assertEquals(37, g.log[0].value)
        g = reduce(g, CounterAction.Life(1, -2), t0 + 9000)
        assertEquals(2, g.log.size)
        // Tapping back to where it was removes the entry
        g = reduce(g, CounterAction.Life(1, 2), t0 + 9500)
        assertEquals(1, g.log.size)
    }

    @Test
    fun undoGoesBackAStepAndQuickTapsAreOneStep() {
        var t = Table(game())
        t = t.apply(CounterAction.Life(1, -1), t0 + 1000)
        t = t.apply(CounterAction.Life(1, -1), t0 + 1200)
        t = t.apply(CounterAction.Life(2, -5), t0 + 1400)
        assertEquals(2, t.undo.size)
        t = t.undo()
        assertEquals(40, t.game.players[2].life)
        assertEquals(38, t.game.players[1].life)
        assertEquals(1, t.game.log.size)
        assertEquals(-2, t.game.log[0].delta)
        t = t.undo()
        assertEquals(40, t.game.players[1].life)
        assertTrue(t.game.log.isEmpty())
        assertFalse(t.canUndo)
        assertSame(t, t.undo())
    }

    @Test
    fun undoBringsBackAKnockedOutPlayerAndReopensTheGame() {
        var t = Table(game(n = 2, life = 20))
        t = t.apply(CounterAction.Life(1, -20), t0 + 100)
        assertTrue(t.game.over)
        t = t.copy(logHandled = true).undo()
        assertFalse(t.game.over)
        assertNull(t.game.players[1].out)
        assertFalse(t.logHandled)
    }

    @Test
    fun pausedTimeDoesNotCount() {
        var t = Table(game(n = 2).copy(chessMs = 1_500_000)).apply(CounterAction.FirstPlayer(0), t0)
        t = t.pause(t0 + 10_000).resume(t0 + 70_000)
        assertEquals(t0 + 60_000, t.game.turnStartedAt)
        assertEquals(10_000, turnTime(t.game, t0 + 70_000))
    }

    @Test
    fun bestOfThreeLoserGoesFirst() {
        val setup = Setup(count = 2, life = 20, commander = false, me = 0, bestOfThree = true)
        var g = newGame(setup, t0, matchId = "abc")
        assertEquals("abc", g.match!!.id)
        g = g.act(CounterAction.Life(1, -20))
        assertEquals(0, g.ending!!.winner)
        var next = nextGame(g, t0 + 100_000)
        assertEquals(2, next.match!!.game)
        assertEquals(listOf<Int?>(0), next.match!!.winners)
        assertEquals(1, next.first)
        assertEquals(20, next.players[1].life)
        assertNull(next.match!!.winner())
        val decided = next.act(CounterAction.Life(1, -20))
        assertEquals(0, decided.matchSoFar()!!.winner())
        assertTrue(decided.matchSoFar()!!.finished)
        // Best of three is for two players only
        assertFalse(Setup(count = 3, bestOfThree = true).normalized().bestOfThree)
    }

    @Test
    fun randomFirstPicksSomeoneStillIn() {
        val g = game().act(CounterAction.Concede(1), CounterAction.Concede(2))
        repeat(20) { assertTrue(randomFirst(g, Random(it)) in setOf(0, 3)) }
    }

    @Test
    fun layoutsCoverTheScreenInTurnOrder() {
        for (n in MIN_SEATS..MAX_SEATS) {
            val seats = tableLayout(n)
            assertEquals(n, seats.size)
            val area = seats.sumOf { (it.w * it.h).toDouble() }
            assertEquals("area for $n", 1.0, area, 0.001)
        }
        // Four: from the bottom left up, then down the right, as on the web
        val four = tableLayout(4)
        assertEquals(listOf(90, 90, 270, 270), four.map { it.rotation })
        assertEquals(listOf(0.5f, 0f, 0f, 0.5f), four.map { it.y })
        assertEquals(listOf(0f, 0f, 0.5f, 0.5f), four.map { it.x })
        assertEquals(listOf(90, 90, 180, 270, 270), tableLayout(5).map { it.rotation })
        // Two: you're at the bottom
        assertEquals(listOf(0, 180), tableLayout(2).map { it.rotation })
        assertEquals(listOf(90, 90, 90, 270, 270, 270), tableLayout(6).map { it.rotation })
    }

    @Test
    fun withoutTheChessClockNobodyHasATurn() {
        var g = game().act(CounterAction.FirstPlayer(2))
        assertEquals(2, g.first)
        assertNull(g.active)
        assertEquals(0, g.round)
        assertTrue(g.untouched)
        assertSame(g, reduce(g, CounterAction.PassTurn, t0 + 20_000))
        // A game saved with turns loses them, undo steps included; a chess game keeps them
        val old = Table(g.copy(active = 2, round = 4, turnStartedAt = t0)).apply(CounterAction.Life(0, -1), t0 + 1000).withoutTurns()
        assertNull(old.game.active)
        assertNull(old.undo().game.active)
        assertEquals(0, old.undo().game.round)
        val chess = Table(game().copy(chessMs = 60_000).act(CounterAction.FirstPlayer(2)))
        assertEquals(chess, chess.withoutTurns())
        g = g.act(CounterAction.End(0, "alt-win"))
        assertEquals("Won with an alternate win.", summarize(g)!!.how)
        assertEquals(listOf("alt-win"), summarize(g)!!.tags)
        assertNull(summarize(g)!!.turns)
    }

    @Test
    fun knockedOutByHandAndBroughtBack() {
        var g = game().act(CounterAction.KnockOut(1))
        assertEquals(OutReason.MANUAL, g.players[1].out)
        g = g.act(CounterAction.Revive(1), CounterAction.CommanderDamage(1, from = 0, delta = 45))
        assertEquals(OutReason.COMMANDER, g.players[1].out)
        g = g.act(CounterAction.Revive(1))
        assertNull(g.players[1].out)
        assertEquals(1, g.players[1].life)
        assertEquals(20, g.players[1].damageFrom(0))
        assertEquals(listOf("out", "back", "out", "back"), g.log.filter { it.delta == 0 }.map { it.kind })
        val ev = lifeLog(40, g.players.map { it.name }, g.log).events.first().toString()
        assertEquals("[10,1,\"out\",\"manual\",null]", ev)
    }

    @Test
    fun hubSitsWherePanelsMeet() {
        assertEquals(0.5f, hubY(2), 0.001f)
        assertEquals(0.34f, hubY(3), 0.001f)
        assertEquals(0.5f, hubY(4), 0.001f)
        assertEquals(1f / 3, hubY(6), 0.001f)
        assertEquals(0.5f, hubY(8), 0.001f)
        for (n in MIN_SEATS..MAX_SEATS) assertTrue(hubY(n) in 0.3f..0.65f)
    }

    @Test
    fun summaryForAWin() {
        var g = game().act(CounterAction.FirstPlayer(1), at = t0)
        g = g.act(CounterAction.CommanderDamage(1, from = 0, delta = 21))
        g = g.act(CounterAction.Count(2, CounterKind.POISON, 10))
        g = reduce(g, CounterAction.Concede(3), t0 + 600_000)
        val s = summarize(g)!!
        assertEquals("win", s.result)
        assertEquals(4, s.players)
        // Player 1 went first, so seat 0 is fourth
        assertEquals(4, s.seat)
        assertNull(s.turns)
        assertEquals(600, s.durationSeconds)
        assertEquals(listOf("commander-damage", "poison", "concede"), s.tags)
        assertEquals("Won. Player 2: commander damage (Collin, Atraxa); Player 3: poison; Player 4 conceded.", s.how)
        assertEquals("commander", s.format)
        assertEquals("and-$t0", s.clientRef)
        // Seats nobody named go without a name
        assertEquals(listOf("", "", ""), s.opponents.map { it.name })
        assertEquals("Atraxa", summarize(newGame(Setup(count = 2, me = 1, seats = List(MAX_SEATS) { SeatSetup("Bob", deck = "Atraxa") }), t0).act(CounterAction.End(1)))!!.opponents.single().deck)
        // Opponents go in turn order from the first player, as on the web
        val named = newGame(Setup(count = 4, me = 0, seats = listOf("Me", "Ann", "Bea", "Cy").map { SeatSetup(it) } + List(4) { SeatSetup() }), t0)
            .act(CounterAction.FirstPlayer(2), CounterAction.End(0))
        assertEquals(listOf("Bea", "Cy", "Ann"), summarize(named)!!.opponents.map { it.name })
        assertEquals(3, summarize(named)!!.seat)
    }

    @Test
    fun summaryForALoss() {
        var g = game(n = 3).copy(chessMs = 1_500_000).act(CounterAction.FirstPlayer(0), CounterAction.PassTurn, CounterAction.PassTurn, CounterAction.PassTurn)
        assertEquals(2, g.round)
        g = g.act(CounterAction.CommanderDamage(0, from = 2, delta = 21))
        assertFalse(g.over)
        g = g.act(CounterAction.Life(1, -40))
        val s = summarize(g)!!
        assertEquals("loss", s.result)
        assertEquals(1, s.seat)
        assertEquals(2, s.turns)
        assertEquals("Lost on turn 2 to commander damage. Player 3 won. Player 2: life.", s.how)
        assertEquals(listOf("commander-damage"), s.tags)
        // Nobody to log for
        assertNull(summarize(game(me = null).act(CounterAction.End(1))))
        assertNull(summarize(game()))
    }

    @Test
    fun requestCarriesTheCounterFields() {
        var g = game(n = 2, life = 20, commander = false)
        g = reduce(g, CounterAction.Life(1, -7), t0 + 4_000)
        g = reduce(g, CounterAction.Life(1, -13), t0 + 60_000)
        val s = summarize(g)!!
        val req = gameRequest(s, LogExtras("win", s.tags, s.how, mulligans = 1, mvp = listOf(" Sol Ring ", "")))
        val json = Json { explicitNulls = false }
        val o = json.parseToJsonElement(json.encodeToString(GameRequest.serializer(), req)).jsonObject
        assertEquals("win", o["result"]!!.jsonPrimitive.content)
        assertEquals("counter", o["source"]!!.jsonPrimitive.content)
        assertEquals("60", o["duration_seconds"]!!.jsonPrimitive.content)
        assertEquals(listOf("Sol Ring"), o["mvp_cards"]!!.jsonArray.map { it.jsonPrimitive.content })
        // The web's compact timeline: { v, start, players, events: [[sec, player, kind, d, v]] }
        val log = o["life_log"]!!.jsonObject
        assertEquals("1", log["v"]!!.jsonPrimitive.content)
        assertEquals("20", log["start"]!!.jsonPrimitive.content)
        assertEquals(2, log["players"]!!.jsonArray.size)
        val events = log["events"]!!.jsonArray
        assertEquals("[60,1,\"life\",-13,0]", events[1].toString())
        assertEquals("[60,1,\"out\",\"life\",null]", events[2].toString())
        assertEquals(3, events.size)
        assertEquals("and-$t0", o["client_ref"]!!.jsonPrimitive.content)
        assertEquals(java.time.Instant.ofEpochMilli(t0).toString(), o["played_at"]!!.jsonPrimitive.content)
        assertFalse("match_id" in o)
        assertEquals("1", o["mulligans"]!!.jsonPrimitive.content)
        assertNotNull(o["played_at"])
        // No seat without a first player; nothing sent for it
        assertFalse("seat" in o)
        assertFalse("notes" in o)
    }

    @Test
    fun commanderDamageLogsAsCmd() {
        // Commander damage, then the life it took (as the web logs it); repeated hits fold into both
        val g = game().act(
            CounterAction.CommanderDamage(1, from = 2, delta = 5, which = 1),
            CounterAction.CommanderDamage(1, from = 2, delta = 2, which = 1),
        )
        val ev = lifeLog(40, g.players.map { it.name }, g.log).events.map { it.toString() }
        assertEquals(listOf("[10,1,\"cmd\",7,7,2,1]", "[10,1,\"life\",-7,33]"), ev)
        // Undo puts both entries back as they were
        val t = Table(game()).apply(CounterAction.CommanderDamage(1, from = 2, delta = 5), t0).apply(CounterAction.Life(1, 3), t0 + 10_000)
        assertEquals(3, t.game.log.size)
        assertEquals(2, t.undo().game.log.size)
    }

    @Test
    fun aDecidedMatchStartsANewOne() {
        val setup = Setup(count = 2, life = 20, commander = false, me = 0, bestOfThree = true)
        var g = newGame(setup, t0, matchId = "abc").act(CounterAction.Life(1, -20))
        g = nextGame(g, t0 + 1).act(CounterAction.Life(1, -20))
        assertEquals(0, g.matchSoFar()!!.winner())
        val rematch = nextGame(g, t0 + 2)
        assertEquals(1, rematch.match!!.game)
        assertEquals(emptyList<Int?>(), rematch.match!!.winners)
        assertFalse(rematch.match!!.id == "abc")
    }

    @Test
    fun recordAndWinRate() {
        val r = record(listOf(LoggedGame(1, result = "win"), LoggedGame(2, result = "loss"), LoggedGame(3, result = "draw"), LoggedGame(4, result = "win")))
        assertEquals(2, r.wins)
        assertEquals(0.5, r.winRate!!, 0.0001)
        assertNull(record(emptyList()).winRate)
    }

    @Test
    fun textHelpers() {
        assertEquals("0:42", clockText(42_000))
        assertEquals("1:05:09", clockText(3_909_000))
        assertEquals("42 min", durationText(42 * 60))
        assertEquals("1 h 5 min", durationText(65 * 60))
    }
}
