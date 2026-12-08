package com.collinpendleton.decklotus.data

import org.junit.Assert.assertFalse
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.io.IOException
import java.nio.file.Files

class GameLogQueueTest {
    private fun dir(): File = Files.createTempDirectory("queue").toFile()
    private val game = GameRequest(result = "win", players = 2, source = "counter", clientRef = "and-1")

    @Test
    fun offlineGamesWaitThenGo() = runBlocking {
        val file = File(dir(), "pending.json")
        var online = false
        val sent = mutableListOf<Pair<Int, JsonObject>>()
        val q = GameLogQueue(file) { id, body -> if (!online) throw IOException("offline"); sent += id to body; 41 }
        q.enqueue("me", 7, "Deck", game)
        assertTrue(q.flush("me") is GameSend.Waiting)
        assertEquals(1, q.pending.value.size)
        // Still there after a restart
        assertEquals(1, GameLogQueue(file) { _, _ -> null }.pending.value.size)
        online = true
        val r = q.flush("me")
        assertTrue(r is GameSend.Done)
        assertEquals(0, q.pending.value.size)
        assertEquals(7, sent.single().first)
        assertEquals("and-1", sent.single().second["client_ref"]!!.jsonPrimitive.content)
        assertEquals("counter", sent.single().second["source"]!!.jsonPrimitive.content)
        // The server's id comes back, for adding details or undoing
        assertEquals(mapOf("and-1" to 41), r.ids)
    }

    @Test
    fun aWaitingGameCanBeTakenBackOrGivenDetails() = runBlocking {
        val q = GameLogQueue(File(dir(), "pending.json")) { _, _ -> throw IOException("offline") }
        q.enqueue("me", 1, "Deck", game)
        assertTrue(q.update("and-1", JsonObject(mapOf("notes" to JsonPrimitive("close one")))))
        assertEquals("close one", q.pending.value.single().request["notes"]!!.jsonPrimitive.content)
        assertTrue(q.remove("and-1"))
        assertEquals(0, q.pending.value.size)
        assertFalse(q.remove("and-1"))
    }

    @Test
    fun refusedGamesAreDroppedButServerTroubleWaits() = runBlocking {
        val file = File(dir(), "pending.json")
        var code = 503
        val q = GameLogQueue(file) { _, _ -> throw ApiException(code, "nope") }
        q.enqueue("me", 1, "Deck", game)
        assertTrue(q.flush("me") is GameSend.Waiting)
        assertEquals(1, q.pending.value.size)
        code = 400
        val r = q.flush("me") as GameSend.Done
        assertEquals(1, r.dropped.size)
        assertEquals(0, q.pending.value.size)
    }

    @Test
    fun otherAccountsGamesStay() = runBlocking {
        val q = GameLogQueue(File(dir(), "pending.json")) { _, _ -> null }
        q.enqueue("someone-else", 1, "Deck", game)
        q.flush("me")
        assertEquals(1, q.pending.value.size)
    }

    @Test
    fun olderQueuedGamesStillRead() {
        // The request as an earlier build saved it, with fields the model no longer has
        val file = File(dir(), "pending.json")
        file.writeText("""[{"id":"x","deckId":2,"deckName":"D","request":{"result":"loss","players":2,"turns":3,"opponents":[{"name":"Bob","deck":"Atraxa","colors":"WUBG"}],"life_log":[{"t":2}],"source":"counter"},"createdAt":1,"owner":"me"}]""")
        val p = GameLogQueue(file) { _, _ -> null }.pending.value.single()
        assertEquals("loss", p.result)
        assertEquals(3, p.turns)
        assertEquals("Bob", p.opponents.single().name)
    }

    @Test
    fun anUnreadableQueueIsSetAsideNotOverwritten() {
        val d = dir()
        val file = File(d, "pending.json")
        file.writeText("not json")
        assertEquals(0, GameLogQueue(file) { _, _ -> null }.pending.value.size)
        assertTrue(d.listFiles()!!.any { it.name.startsWith("pending.json.unreadable") })
    }
}
