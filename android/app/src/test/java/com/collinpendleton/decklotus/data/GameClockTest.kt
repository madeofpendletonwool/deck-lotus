package com.collinpendleton.decklotus.data

import org.junit.Assert.assertEquals
import org.junit.Test

/** How long a game lasted: pauses, time in the background and a table left idle don't count. */
class GameClockTest {
    private val t0 = 1_000_000L
    private val min = 60_000L

    private fun fresh() = newGame(Setup(count = 2, me = 0), t0, "Collin")

    @Test
    fun anOvernightGapCountsOnlyTheIdleCap() {
        var g = reduce(fresh(), CounterAction.Life(1, -5), t0 + 5 * min)
        // Left on the table for 12 hours, then finished
        g = reduce(g, CounterAction.Life(1, -35), t0 + 5 * min + 12 * 60 * min)
        assertEquals(true, g.over)
        assertEquals(5 * min + IDLE_CAP_MS, g.playedMs(g.endedAt!!))
        assertEquals(((5 * min + IDLE_CAP_MS) + 500) / 1000, summarize(g)!!.durationSeconds)
    }

    @Test
    fun shortGapsAllCount() {
        var g = reduce(fresh(), CounterAction.Life(1, -5), t0 + 5 * min)
        g = reduce(g, CounterAction.Life(1, -35), t0 + 13 * min)
        assertEquals(13 * min, g.playedMs(g.endedAt!!))
    }

    @Test
    fun timeAwayWhilePausedDoesNotCount() {
        val g = reduce(fresh(), CounterAction.Life(1, -5), t0 + 2 * min)
        val back = Table(g).pause(t0 + 3 * min).resume(t0 + 3 * min + 9 * 60 * min)
        val end = back.apply(CounterAction.Life(1, -35), t0 + 3 * min + 9 * 60 * min + 1 * min).game
        assertEquals(4 * min, end.playedMs(end.endedAt!!))
        // The life chart's times leave the pause out too
        assertEquals(4 * min, end.log.last().at)
    }

    @Test
    fun theNextGameStartsItsOwnClock() {
        val g = Table(reduce(fresh(), CounterAction.Life(1, -5), t0 + 2 * min)).pause(t0 + 3 * min).resume(t0 + 60 * min).game
        val next = nextGame(g, t0 + 61 * min)
        assertEquals(0L, next.pausedMs)
        assertEquals(null, next.activeAt)
    }
}
