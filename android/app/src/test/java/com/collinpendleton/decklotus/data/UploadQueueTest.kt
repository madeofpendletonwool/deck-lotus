package com.collinpendleton.decklotus.data

import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException
import java.nio.file.Files

class UploadQueueTest {
    private val dir = Files.createTempDirectory("uploads").toFile()
    private var owner: String? = "ann"
    private val sent = mutableListOf<ScanBatchRequest>()
    private var answer: (ScanBatchRequest) -> ScanBatchResult = { ScanBatchResult(added = it.items.sumOf { i -> i.quantity }) }
    private val queue = UploadQueue(dir.resolve("q.json"), { owner }) { sent += it; answer(it) }

    private fun card(id: String) = ScannedCard(1, id, 0, "Card $id", "M10", "1", 1, false, "HIGH", true, 0, emptyList(), 0)

    @Test
    fun anotherAccountsScansStayPut() = runBlocking {
        queue.enqueue(listOf(card("a1")))
        owner = "ben"
        assertEquals(0, queue.pending().size)
        assertEquals(0, (queue.flush() as UploadOutcome.Done).added)
        assertTrue(sent.isEmpty())
        owner = "ann"
        assertEquals(1, (queue.flush() as UploadOutcome.Done).added)
        assertEquals(0, queue.pending().size)
    }

    @Test
    fun aRefusedBatchComesBackAndTheNextOneGoes() = runBlocking {
        queue.enqueue(listOf(card("bad")))
        queue.enqueue(listOf(card("good")))
        answer = { if (it.items.single().scryfallId == "bad") throw ApiException(400, "No") else ScanBatchResult(added = 1) }
        val r = queue.flush() as UploadOutcome.Done
        assertEquals(1, r.added)
        assertEquals(listOf("bad"), r.returned.map { it.scryfallId })
        assertEquals(0, queue.pending().size)
    }

    @Test
    fun trouble_on_the_way_keeps_everything() = runBlocking {
        queue.enqueue(listOf(card("a")))
        answer = { throw ApiException(200, "A Wi-Fi sign-in page") }
        assertTrue(queue.flush() is UploadOutcome.Offline)
        answer = { throw IOException("offline") }
        assertTrue(queue.flush() is UploadOutcome.Offline)
        assertEquals(1, queue.pending().size)
    }

    @Test
    fun bigBatchesAreSplit() = runBlocking {
        queue.enqueue(List(1200) { card("c$it") })
        assertEquals(listOf(500, 500, 200), queue.pending().map { it.cards.size })
        assertEquals(1200, (queue.flush() as UploadOutcome.Done).added)
    }

    @Test
    fun oldFilesMoveToTheFirstAccount() {
        dir.resolve("session.json").writeText("[]")
        assertEquals(null, accountFile(dir, null, "session.json"))
        assertTrue(accountFile(dir, "ann", "session.json")!!.exists())
        assertTrue(!accountFile(dir, "ben", "session.json")!!.exists())
    }
}
