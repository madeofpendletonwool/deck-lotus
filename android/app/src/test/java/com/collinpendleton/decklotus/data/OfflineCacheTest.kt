package com.collinpendleton.decklotus.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException
import java.net.UnknownHostException
import java.util.TimeZone

class OfflineCacheTest {
    @Test
    fun folderIsPerServerAndAccount() {
        val a = cacheDirName("https://mtg.example.com", "ann")
        assertEquals(a, cacheDirName("https://mtg.example.com", "ann"))
        assertNotEquals(a, cacheDirName("https://mtg.example.com", "bob"))
        assertNotEquals(a, cacheDirName("https://other.example.com", "ann"))
        assertFalse(a.contains("ann"))
        assertEquals(24, a.length)
    }

    @Test
    fun evictsTheOldestBeyondTheLimit() {
        val files = listOf("deck-1.json" to 10L, "deck-2.json" to 30L, "deck-3.json" to 20L, "collection.json" to 1L, "deck-4.tmp" to 0L)
        assertEquals(listOf("deck-1.json"), toEvict(files, "deck-", 2))
        assertEquals(emptyList<String>(), toEvict(files, "deck-", 5))
        assertEquals(emptyList<String>(), toEvict(files, "card-", 0))
    }

    @Test
    fun savedLabelSaysWhen() {
        val utc = TimeZone.getTimeZone("UTC")
        val now = 1_765_000_000_000L // 2025-12-06 05:46 UTC
        // Java's short time puts a narrow space before AM/PM
        fun clean(s: String) = s.replace(' ', ' ')
        assertEquals("at 5:30 AM", clean(savedLabel(now - 16 * 60_000, now, utc)))
        assertEquals("yesterday at 11:00 PM", clean(savedLabel(now - (6 * 60 + 46) * 60_000L, now, utc)))
        assertTrue(clean(savedLabel(now - 3 * 86_400_000L, now, utc)).startsWith("on Dec 3 at "))
    }

    @Test
    fun offlineIsNoAnswerNotABadOne() {
        assertTrue(UnknownHostException("nope").isOffline)
        assertTrue(IOException("reset").isOffline)
        assertFalse(ApiException(500, "boom").isOffline)
        assertFalse(IllegalStateException("x").isOffline)
        assertEquals(OFFLINE_MESSAGE, UnknownHostException("host").userMessage("fallback"))
        assertEquals("boom", ApiException(500, "boom").userMessage("fallback"))
        assertEquals("fallback", RuntimeException().userMessage("fallback"))
    }
}
