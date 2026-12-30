package com.collinpendleton.decklotus.data

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import java.io.File
import java.io.IOException
import java.security.MessageDigest
import java.text.DateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale
import java.util.TimeZone

/** Something read from the phone's saved copy, and when it was saved (ms). */
data class Saved<T>(val at: Long, val value: T)

@Serializable
private class Envelope<T>(val at: Long, val value: T)

/**
 * The last copy of your collection, decks, cards and shopping list, kept as JSON files in the
 * app's files folder, so the app still shows them without a connection. One folder per server
 * and account; the whole lot goes on sign-out. Read-only: nothing is queued from it.
 */
class OfflineCache(private val root: File, private val auth: AuthStore) {
    private val json = Json { ignoreUnknownKeys = true; explicitNulls = false; coerceInputValues = true }
    private val lock = Mutex()

    private fun dir(): File? = auth.account?.let { File(root, cacheDirName(it.serverUrl, it.username)) }

    suspend fun <T> save(name: String, serializer: KSerializer<T>, value: T) = withContext(Dispatchers.IO) {
        lock.withLock {
            val dir = dir() ?: return@withLock
            try {
                dir.mkdirs()
                val text = json.encodeToString(Envelope.serializer(serializer), Envelope(System.currentTimeMillis(), value))
                val tmp = File(dir, "$name.tmp")
                tmp.writeText(text)
                tmp.renameTo(File(dir, "$name.json"))
                LIMITS.entries.firstOrNull { name.startsWith(it.key) }?.let { (prefix, keep) ->
                    val files = dir.listFiles().orEmpty().map { it.name to it.lastModified() }
                    toEvict(files, prefix, keep).forEach { File(dir, it).delete() }
                }
            } catch (_: IOException) {
                // A full disk only costs the offline copy
            }
        }
    }

    suspend fun <T> load(name: String, serializer: KSerializer<T>): Saved<T>? = withContext(Dispatchers.IO) {
        lock.withLock {
            val f = dir()?.let { File(it, "$name.json") }?.takeIf { it.exists() } ?: return@withLock null
            runCatching { json.decodeFromString(Envelope.serializer(serializer), f.readText()) }.getOrNull()?.let { Saved(it.at, it.value) }
        }
    }

    suspend fun remove(name: String) = withContext(Dispatchers.IO) {
        lock.withLock { dir()?.let { File(it, "$name.json").delete() } }
    }

    /** Every account's saved copies. */
    suspend fun clear() = withContext(Dispatchers.IO) {
        lock.withLock { root.deleteRecursively() }
    }

    companion object {
        /** Files starting with these are capped at this many; the least recently saved go first. */
        val LIMITS = mapOf("deck-" to 40, "card-" to 80, "pull-" to 20)

        const val COLLECTION = "collection"
        const val DECKS = "decks"
        const val SHOPPING = "shopping"
        fun deck(id: Int) = "deck-$id"
        fun card(id: Int) = "card-$id"
        fun pull(id: Int) = "pull-$id"
    }
}

/**
 * [name] in the signed-in account's own folder under [root], or null when signed out. A copy from
 * before accounts had folders moves to the first account that asks for it.
 */
fun accountFile(root: File, owner: String?, name: String): File? {
    if (owner == null) return null
    val file = File(File(root, "accounts/$owner"), name)
    if (!file.exists()) {
        file.parentFile?.mkdirs()
        val old = File(root, name)
        if (old.exists()) old.renameTo(file)
    }
    return file
}

/** A folder name for one server and account that doesn't put either in the file system. */
fun cacheDirName(server: String, username: String): String =
    MessageDigest.getInstance("SHA-256").digest("$server|$username".toByteArray())
        .joinToString("") { "%02x".format(it) }.take(24)

/** Of [files] (name to last modified), the [prefix] ones beyond the newest [keep]. */
fun toEvict(files: List<Pair<String, Long>>, prefix: String, keep: Int): List<String> =
    files.filter { it.first.startsWith(prefix) && it.first.endsWith(".json") }
        .sortedByDescending { it.second }
        .drop(keep)
        .map { it.first }

/** "at 2:14 PM" today, "yesterday at 2:14 PM", or "on Dec 3 at 2:14 PM". */
fun savedLabel(at: Long, now: Long, zone: TimeZone = TimeZone.getDefault(), locale: Locale = Locale.US): String {
    val time = DateFormat.getTimeInstance(DateFormat.SHORT, locale).apply { timeZone = zone }.format(Date(at))
    fun day(ms: Long) = Calendar.getInstance(zone, locale).apply { timeInMillis = ms }.let { it.get(Calendar.YEAR) * 1000 + it.get(Calendar.DAY_OF_YEAR) }
    val yesterday = Calendar.getInstance(zone, locale).apply { timeInMillis = now; add(Calendar.DAY_OF_YEAR, -1) }.timeInMillis
    return when (day(at)) {
        day(now) -> "at $time"
        day(yesterday) -> "yesterday at $time"
        else -> {
            val date = java.text.SimpleDateFormat("MMM d", locale).apply { timeZone = zone }.format(Date(at))
            "on $date at $time"
        }
    }
}

/** No answer at all, rather than an answer saying no. */
val Throwable.isOffline: Boolean get() = this is IOException && this !is ApiException

const val OFFLINE_MESSAGE = "Can't reach the server. Check your connection."

/** What to tell someone when [this] stopped a request. */
fun Throwable.userMessage(fallback: String): String = if (isOffline) OFFLINE_MESSAGE else message ?: fallback
