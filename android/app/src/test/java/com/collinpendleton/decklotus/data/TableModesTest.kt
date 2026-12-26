package com.collinpendleton.decklotus.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Formats, Two-Headed Giant, Archenemy, the chess clock, Planechase and editing a table in place. */
class TableModesTest {
    private val t0 = 1_000_000L

    private fun GameState.act(vararg actions: CounterAction, at: Long = t0 + 10_000): GameState =
        actions.fold(this) { g, a -> reduce(g, a, at) }

    @Test
    fun twoHeadedGiantIsTeamsOnThirtyWithFifteenPoison() {
        val g = newGame(Setup(count = 4).withFormat(TableFormat.TWO_HEADED), t0, "Collin")
        assertEquals(2, g.players.size)
        assertEquals(30, g.players[0].life)
        assertFalse(g.commander)
        val p = g.act(CounterAction.Count(1, CounterKind.POISON, 10))
        assertNull(p.players[1].out)
        val dead = p.act(CounterAction.Count(1, CounterKind.POISON, 5))
        assertEquals(OutReason.POISON, dead.players[1].out)
        val s = summarize(dead)!!
        // Four people at the table, logged as Two-Headed Giant
        assertEquals(4, s.players)
        assertEquals("twoheadedgiant", s.format)
        assertEquals("win", s.result)
    }

    @Test
    fun commanderDamageDoesNotCountWhereItIsNotTracked() {
        val g = newGame(Setup(count = 2).withFormat(TableFormat.BRAWL), t0)
        assertEquals(25, g.players[0].life)
        val h = g.act(CounterAction.CommanderDamage(1, from = 0, delta = 21, lifeToo = false))
        assertNull(h.players[1].out)
    }

    @Test
    fun archenemyStartsOnFortyAndTheTeamWinsTogether() {
        val g = newGame(Setup(count = 4, life = 20, commander = false, me = 1, archenemy = 0), t0, "Collin")
        assertEquals(40, g.players[0].life)
        assertEquals(20, g.players[1].life)
        // One of the team going out doesn't end it
        var h = g.act(CounterAction.Life(3, -20))
        assertFalse(h.over)
        h = h.act(CounterAction.Life(0, -40))
        assertTrue(h.over)
        assertEquals(listOf(1, 2), h.ending!!.team)
        assertTrue(h.ending!!.won(1))
        assertEquals("win", summarize(h)!!.result)
        assertTrue(summarize(h)!!.how.contains("Archenemy: Player 1"))
        // The archenemy wins alone once the team is out
        val a = g.act(CounterAction.Life(1, -20), CounterAction.Life(2, -20), CounterAction.Life(3, -20))
        assertEquals(0, a.ending!!.winner)
        assertEquals("loss", summarize(a)!!.result)
        // A rematch puts the archenemy back on 40
        assertEquals(40, nextGame(h, t0 + 1).players[0].life)
    }

    @Test
    fun chessClockCountsDownAndTimesOut() {
        val g = newGame(Setup(count = 2, chessMinutes = 5, timeout = true), t0).act(CounterAction.FirstPlayer(0), at = t0)
        assertEquals(300_000L, g.chessLeft(0, t0))
        assertEquals(240_000L, g.chessLeft(0, t0 + 60_000))
        // Passing banks the time used
        val passed = reduce(g, CounterAction.PassTurn, t0 + 60_000)
        assertEquals(240_000L, passed.chessLeft(0, t0 + 120_000))
        assertEquals(270_000L, passed.chessLeft(1, t0 + 90_000))
        val out = passed.act(CounterAction.TimeOut(1))
        assertEquals(OutReason.TIME, out.players[1].out)
        assertEquals(listOf("time"), summarize(out.copy(me = 0))!!.tags)
        // Without timeouts the clock only shows it
        val soft = newGame(Setup(count = 2, chessMinutes = 5), t0).act(CounterAction.TimeOut(1))
        assertNull(soft.players[1].out)
    }

    @Test
    fun partnerTaxIsItsOwnCounter() {
        val g = newGame(Setup(count = 2), t0).act(CounterAction.Count(0, CounterKind.TAX2, 2), CounterAction.Count(0, CounterKind.TAX, 1))
        assertEquals(2, g.players[0].counter(CounterKind.TAX2))
        assertEquals(1, g.players[0].counter(CounterKind.TAX))
    }

    @Test
    fun planechaseRollsCostMoreUntilANewTurn() {
        val plane = TableCard(1, "Academy at Tolaria West", "Plane — Dominaria")
        var g = newGame(Setup(count = 2, planechase = true), t0).act(CounterAction.FirstPlayer(0), CounterAction.Planeswalk(plane))
        assertEquals("Academy at Tolaria West", g.plane!!.name)
        g = g.act(CounterAction.PlanarRoll(PlanarFace.BLANK), CounterAction.PlanarRoll(PlanarFace.CHAOS))
        assertEquals(2, g.planarRolls)
        g = g.act(CounterAction.ResetPlanar)
        assertEquals(0, g.planarRolls)
        // A die face is one in six chaos, one in six planeswalk
        val faces = (0 until 6000).map { rollPlanar(kotlin.random.Random(it)) }.groupingBy { it }.eachCount()
        assertTrue(faces[PlanarFace.BLANK]!! in 3700..4300)
    }

    @Test
    fun ongoingSchemesStayUntilAbandoned() {
        val ongoing = TableCard(5, "Nothing Can Stop Me Now", "Ongoing Scheme")
        var g = newGame(Setup(count = 3, archenemy = 0), t0).act(CounterAction.SetScheme(ongoing))
        assertEquals(listOf(ongoing), g.ongoing)
        g = g.act(CounterAction.SetScheme(TableCard(6, "A Reckoning Approaches", "Scheme")))
        assertEquals("A Reckoning Approaches", g.scheme!!.name)
        assertEquals(1, g.ongoing.size)
        assertTrue(g.act(CounterAction.Abandon(5)).ongoing.isEmpty())
    }

    @Test
    fun swappingSeatsCarriesEverythingAcross() {
        var g = newGame(Setup(count = 3, me = 0), t0, "Collin")
            .act(CounterAction.FirstPlayer(0), CounterAction.CommanderDamage(1, from = 0, delta = 5), CounterAction.Monarch(2))
        g = g.act(CounterAction.Swap(0, 2))
        assertEquals("Collin", g.players[2].name)
        assertEquals(2, g.me)
        assertEquals(2, g.first)
        assertEquals(0, g.monarch)
        // Player 2's damage now comes from seat 2
        assertEquals(5, g.players[1].damageFrom(2))
        assertEquals(2, g.log.first { it.kind == "commander" }.from)
    }

    @Test
    fun editsAreNotUndoneAndTheSetupRemembersThem() {
        val setup = Setup(count = 3, me = 0, deckId = 7, deckName = "Edgar")
        var t = Table(newGame(setup, t0, "Collin")).apply(CounterAction.Life(1, -3), t0 + 1000)
        t = t.edit { it.editPlayer(1) { p -> p.copy(name = "Bob", deck = "Atraxa", art = "https://x/art.jpg") } }
        t = t.undo()
        assertEquals(40, t.game.players[1].life)
        assertEquals("Bob", t.game.players[1].name)
        val again = setupFrom(t.game, setup)
        assertEquals("Bob", again.seats[1].name)
        assertEquals("Atraxa", again.seats[1].deck)
        assertEquals("https://x/art.jpg", again.seats[1].art)
        assertEquals(7, again.deckId)
        // Unnamed seats stay unnamed
        assertEquals("", again.seats[2].name)
        val next = newGame(again, t0 + 5, "Collin")
        assertEquals("Bob", next.players[1].name)
        assertEquals("Edgar", next.players[0].deck)
    }

    @Test
    fun blitzGivesTimeBackOnEachPass() {
        val p = CLOCK_PRESETS.first { it.key == "blitz5" }
        val g = newGame(Setup(count = 2, chessMinutes = p.minutes, chessIncrementSec = p.incrementSec, timeout = true), t0).act(CounterAction.FirstPlayer(0), at = t0)
        val passed = reduce(g, CounterAction.PassTurn, t0 + 10_000)
        // 5:00 − 10 s + 3 s
        assertEquals(293_000L, passed.chessLeft(0, t0 + 10_000))
        assertEquals(3, setupFrom(passed, Setup()).chessIncrementSec)
    }

    @Test
    fun archenemyLogsEachStartingLife() {
        val g = newGame(Setup(count = 3, life = 20, commander = false, me = 1, archenemy = 0), t0, "Collin")
            .act(CounterAction.Life(0, -40))
        val log = summarize(g)!!.lifeLog
        assertEquals(listOf(40, 20, 20), log.starts)
        // Higher than 40 keeps the table's life
        assertEquals(50, newGame(Setup(count = 3, life = 50, archenemy = 0), t0).players[0].life)
        // Without an archenemy there's nothing extra
        assertNull(summarize(newGame(Setup(count = 2, life = 20), t0).act(CounterAction.Life(1, -20)))!!.lifeLog.starts)
    }

    @Test
    fun knockOutLinesAndTones() {
        val g = newGame(Setup(count = 3), t0).act(CounterAction.Count(1, CounterKind.POISON, 10))
        val line = koLine(g, 1)
        assertTrue(line in KO_LINES.getValue("poison"))
        assertEquals(line, koLine(g, 1))
        assertEquals("", koLine(g, 0))
        assertEquals(listOf(0xFF2C5A86, 0xFF9A3B2C), identityTones("ru"))
        assertEquals(listOf(0xFF5D6470), identityTones(""))
        val h = newGame(Setup(count = 2, life = 20), t0).act(CounterAction.Life(1, -3), at = t0 + 1000).act(CounterAction.Life(1, 2), at = t0 + 9000)
        assertEquals(listOf(LifeStep(20, -3), LifeStep(17, 2)), lifeHistory(h, 1))
    }

    @Test
    fun lifeOverTimeForTheChart() {
        val g = newGame(Setup(count = 2, life = 20, commander = false), t0)
            .act(CounterAction.Life(1, -5), at = t0 + 30_000).act(CounterAction.Life(1, -15), at = t0 + 90_000)
        val s = lifeSeries(g)
        assertEquals(listOf(0L to 20, 30L to 15, 90L to 0, 90L to 0), s[1])
        assertEquals(20, s[0].first().second)
    }
}
