package com.collinpendleton.decklotus.data

import kotlinx.serialization.Serializable

/** Whose copies the cards of an imported deck are. [id] is what the server calls it. */
enum class ImportOwnership(val id: String, val label: String, val hint: String) {
    COLLECTION("default", "My collection", "Uses copies you own that no other deck has. The rest stay missing."),
    OWNED("owned", "I own these", "Adds every card to your collection and puts it in this deck."),
    PROXY("proxy", "Proxies", "Marks every card as a proxy. Your collection stays as it is."),
}

/** An official Commander precon. [file] is how the server knows it. */
@Serializable
data class Precon(val file: String, val name: String, val code: String? = null, val set: String? = null, val releaseDate: String? = null) {
    /** "Commander Legends · 2020", without saying the year twice. */
    val subtitle: String
        get() {
            val year = releaseDate?.take(4).orEmpty()
            val set = set ?: code.orEmpty()
            return listOf(set, year.takeUnless { set.contains(it) }.orEmpty()).filter { it.isNotBlank() }.joinToString(" · ")
        }
}

/** Precons whose name, set, code or release date has every word of [text]. */
fun filterPrecons(precons: List<Precon>, text: String): List<Precon> {
    val words = text.lowercase().split(' ').filter { it.isNotBlank() }
    if (words.isEmpty()) return precons
    return precons.filter { p ->
        val all = "${p.name} ${p.set.orEmpty()} ${p.code.orEmpty()} ${p.releaseDate.orEmpty()}".lowercase()
        words.all { it in all }
    }
}

/** What to tell someone after an import: how many cards went in and which weren't found. */
fun importMessage(r: ImportResult): String = buildString {
    append("Added ${r.imported} ${if (r.imported == 1) "card" else "cards"}")
    if (r.notFound > 0) append(". Not found: ${r.missing.take(5).joinToString()}${if (r.notFound > 5) " and ${r.notFound - 5} more" else ""}")
}
