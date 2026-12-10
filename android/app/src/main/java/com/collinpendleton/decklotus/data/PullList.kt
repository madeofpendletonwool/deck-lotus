package com.collinpendleton.decklotus.data

import android.content.SharedPreferences
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

// `GET /api/copies/decks/:id/pull-list` and `/put-away`: the copies a deck holds, where each one
// is (or goes back to), grouped by storage location in walking order.

@Serializable
data class PullDeck(val id: Int, val name: String, val format: String? = null)

@Serializable
data class PullLocation(
    val id: Int,
    val name: String = "",
    /** The name with its parent ("Binder 2 › Page 4"). */
    val label: String = "",
    /** binder, box, deck_box or other. */
    val kind: String = "other",
    /** A deck box's deck. */
    @SerialName("deck_id") val deckId: Int? = null,
)

/** The deck lists another printing than the copy to pull. */
@Serializable
data class ListedPrinting(@SerialName("set_code") val setCode: String = "", @SerialName("collector_number") val number: String? = null)

@Serializable
data class PullLine(
    @SerialName("stack_id") val stackId: Int,
    @SerialName("card_id") val cardId: Int,
    val name: String,
    val quantity: Int = 1,
    @SerialName("set_code") val setCode: String = "",
    @SerialName("set_name") val setName: String? = null,
    @SerialName("collector_number") val number: String? = null,
    val finish: String = "nonfoil",
    val condition: String = "NM",
    val language: String = "en",
    @SerialName("image_url") val imageUrl: String? = null,
    val board: String = "mainboard",
    val listed: ListedPrinting? = null,
    /** Where it is (pull) or goes (put away); null for nowhere. */
    @SerialName("location_id") val locationId: Int? = null,
    /** Put away: where the copy is now, when that's not where it goes. */
    val from: PullLocation? = null,
    /** Put away: the place is a guess (where you keep the same card or set). */
    val suggested: Boolean = false,
) {
    /** Same key as the web page uses for its ticks. */
    val key get() = "$stackId:$cardId:$board"
}

@Serializable
data class PullGroup(val location: PullLocation? = null, val lines: List<PullLine> = emptyList()) {
    val copies get() = lines.sumOf { it.quantity }
}

/** A card the deck lists more copies of than it holds of yours. */
@Serializable
data class PullMissing(
    val name: String,
    @SerialName("card_id") val cardId: Int,
    @SerialName("set_code") val setCode: String? = null,
    @SerialName("collector_number") val number: String? = null,
    val board: String = "mainboard",
    val proxies: Int = 0,
    val short: Int = 0,
)

@Serializable
data class PullTotals(
    /** Copies of yours the deck holds. */
    val copies: Int = 0,
    /** Copies the deck lists. */
    val listed: Int = 0,
    val proxies: Int = 0,
    val short: Int = 0,
    /** Put away: copies with nowhere to go. */
    val homeless: Int = 0,
)

@Serializable
data class PullList(
    val deck: PullDeck,
    val groups: List<PullGroup> = emptyList(),
    val missing: List<PullMissing> = emptyList(),
    val totals: PullTotals = PullTotals(),
) {
    val lines get() = groups.flatMap { it.lines }

    /** No copy has a storage location (locations are off, or nothing is put away yet). */
    val unsorted get() = groups.all { it.location == null }
}

/** Copies ticked off and copies in all, counting each line's quantity. */
fun pullProgress(list: PullList, ticks: Set<String>): Pair<Int, Int> {
    val lines = list.lines
    return lines.filter { it.key in ticks }.sumOf { it.quantity } to lines.sumOf { it.quantity }
}

/** Ticks for lines that are still on the list; the rest are dropped. */
fun reconcilePullTicks(ticks: Set<String>, list: PullList): Set<String> {
    val keys = list.lines.map { it.key }.toSet()
    return ticks.filterTo(LinkedHashSet()) { it in keys }
}

/** "foil · LP · Japanese · sideboard": what sets a copy apart, for its line. */
fun pullDetails(line: PullLine): List<String> = buildList {
    if (line.finish != "nonfoil") add(line.finish)
    if (line.condition.isNotBlank() && line.condition != "NM") add(line.condition)
    if (line.language.isNotBlank() && line.language != "en") add(LANGUAGES[line.language] ?: line.language.uppercase())
    if (line.board == "sideboard") add("sideboard")
}

/** Same names as shared/copies.js. */
private val LANGUAGES = mapOf(
    "es" to "Spanish", "fr" to "French", "de" to "German", "it" to "Italian", "pt" to "Portuguese (Brazil)", "ja" to "Japanese",
    "ko" to "Korean", "ru" to "Russian", "zhs" to "Chinese Simplified", "zht" to "Chinese Traditional", "ph" to "Phyrexian",
)

/** Pull list ticks, kept on the phone per server, account, deck and list. */
class PullTicks(private val prefs: SharedPreferences, private val auth: AuthStore) {
    private fun key(deckId: Int, putAway: Boolean) = auth.account?.let { "${it.serverUrl}|${it.username}|$deckId|${if (putAway) "away" else "pull"}" }

    fun get(deckId: Int, putAway: Boolean): Set<String> = key(deckId, putAway)?.let { prefs.getStringSet(it, null)?.toSet() }.orEmpty()

    fun set(deckId: Int, putAway: Boolean, ticks: Set<String>) {
        val k = key(deckId, putAway) ?: return
        prefs.edit().apply { if (ticks.isEmpty()) remove(k) else putStringSet(k, ticks) }.apply()
    }
}
