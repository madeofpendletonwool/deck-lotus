package com.collinpendleton.decklotus.data

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull

/** One hit from the card search: the card plus its default printing. */
@Serializable
data class CardSearchHit(
    val id: Int,
    val name: String,
    @SerialName("mana_cost") val manaCost: String? = null,
    @SerialName("type_line") val typeLine: String? = null,
    @SerialName("printing_id") val printingId: Int? = null,
    @SerialName("image_url") val imageUrl: String? = null,
    @SerialName("set_code") val setCode: String? = null,
    @SerialName("set_name") val setName: String? = null,
    /** "B, U"; search results only. */
    val colors: String? = null,
)

@Serializable
internal data class CardSearchResponse(val cards: List<CardSearchHit> = emptyList())

/** One printing of a card, with its prices. Double-faced cards have a row per face. */
@Serializable
data class Printing(
    val id: Int,
    val uuid: String? = null,
    @SerialName("set_code") val setCode: String,
    @SerialName("set_name") val setName: String? = null,
    @SerialName("set_release_date") val releaseDate: String? = null,
    @SerialName("collector_number") val collectorNumber: String? = null,
    val rarity: String? = null,
    val artist: String? = null,
    @SerialName("flavor_text") val flavorText: String? = null,
    @SerialName("image_url") val imageUrl: String? = null,
    /** "foil, nonfoil", as MTGJSON lists them. */
    val finishes: String? = null,
    @SerialName("price_normal") val priceNormal: Double? = null,
    @SerialName("price_foil") val priceFoil: Double? = null,
    @SerialName("price_etched") val priceEtched: Double? = null,
) {
    val finishList: List<String>
        get() = finishes?.split(',')?.map { it.trim() }?.filter { it in FINISHES }?.sortedBy(FINISHES::indexOf)
            ?.takeIf { it.isNotEmpty() } ?: listOf("nonfoil")

    fun price(finish: String): Double? = when (finish) {
        "foil" -> priceFoil
        "etched" -> priceEtched
        else -> priceNormal
    }

    /** Set and collector number: the two face rows of a double-faced card share it. */
    val physicalKey get() = "${setCode.lowercase()}#${collectorNumber.orEmpty()}"

    companion object {
        val FINISHES = listOf("nonfoil", "foil", "etched")
    }
}

@Serializable
data class Ruling(val date: String? = null, val text: String)

@Serializable
data class RelatedCard(
    @SerialName("related_name") val name: String,
    @SerialName("relation_type") val relation: String? = null,
) {
    val isToken get() = relation == "tokens"

    /** "Token", "Spellbook", "Reverse related". */
    val relationLabel get() = if (isToken) "Token" else relation?.replace('_', ' ')?.replace(Regex("([a-z])([A-Z])"), "$1 $2")?.lowercase()?.replaceFirstChar { it.uppercase() }
}

/** A card with every printing, as `GET /api/cards/:id` returns it. */
@Serializable
data class CardInfo(
    val id: Int,
    val name: String,
    @SerialName("mana_cost") val manaCost: String? = null,
    val cmc: Double? = null,
    @SerialName("type_line") val typeLine: String? = null,
    @SerialName("oracle_text") val oracleText: String? = null,
    val power: String? = null,
    val toughness: String? = null,
    val loyalty: String? = null,
    val layout: String? = null,
    /** JSON text: format → "Legal", "Banned", "Restricted" or null. */
    val legalities: String? = null,
    @SerialName("leadership_skills") val leadershipSkills: String? = null,
    @SerialName("edhrec_rank") val edhrecRank: Int? = null,
    @SerialName("is_reserved") val isReserved: Int = 0,
    val printings: List<Printing> = emptyList(),
    val rulings: List<Ruling> = emptyList(),
    val relatedCards: List<RelatedCard> = emptyList(),
) {
    /**
     * Related cards with names. Servers imported before tokens were named store them by MTGJSON
     * uuid, often several times over; those are left out. Tokens ([RelatedCard.isToken]) aren't
     * cards on the server, so they can't be opened.
     */
    val namedRelatedCards: List<RelatedCard>
        get() = relatedCards.filterNot { UUID.matches(it.name) }.distinctBy { it.name to it.relation }

    /** Has a printed back face worth turning over to. Split and adventure cards print both halves on the front. */
    val flippable get() = layout in FLIPPABLE_LAYOUTS

    /** Format key → status ("Legal", "Banned", "Restricted", "Not legal"), in [LEGALITY_FORMATS] order. */
    fun legality(): List<Pair<String, String>> {
        val obj = legalities?.let { runCatching { lenient.parseToJsonElement(it) as? JsonObject }.getOrNull() } ?: return emptyList()
        return LEGALITY_FORMATS.filter { (key, _) -> key in obj }.map { (key, label) ->
            val status = (obj[key] as? JsonPrimitive)?.contentOrNull?.takeIf { it != "null" } ?: "Not legal"
            label to status
        }
    }

    /** "Can be your commander", or null. */
    fun leadership(): String? {
        val obj = leadershipSkills?.let { runCatching { lenient.parseToJsonElement(it) as? JsonObject }.getOrNull() } ?: return null
        val can = listOf("commander" to "Commander", "oathbreaker" to "Oathbreaker", "brawl" to "Brawl")
            .filter { (k, _) -> (obj[k] as? JsonPrimitive)?.contentOrNull == "true" }.map { it.second }
        return if (can.isEmpty()) null else "Can be your ${can.joinToString(" or ").lowercase()}"
    }

    companion object {
        private val lenient = Json { ignoreUnknownKeys = true }
        private val UUID = Regex("^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", RegexOption.IGNORE_CASE)

        val FLIPPABLE_LAYOUTS = setOf("transform", "modal_dfc", "meld", "reversible_card", "double_faced_token", "art_series")

        val LEGALITY_FORMATS = listOf(
            "standard" to "Standard", "pioneer" to "Pioneer", "modern" to "Modern", "legacy" to "Legacy",
            "vintage" to "Vintage", "pauper" to "Pauper", "commander" to "Commander", "oathbreaker" to "Oathbreaker",
            "duel" to "Duel Commander", "paupercommander" to "Pauper Commander", "predh" to "PreDH", "brawl" to "Brawl",
            "standardbrawl" to "Standard Brawl", "historic" to "Historic", "timeless" to "Timeless", "alchemy" to "Alchemy",
            "explorer" to "Explorer", "penny" to "Penny Dreadful", "premodern" to "Premodern", "oldschool" to "Old School",
            "gladiator" to "Gladiator", "future" to "Future",
        )
    }
}

/** One face of a card's rules text. [name] is null for the front, which the page already names. */
data class OracleFace(val name: String?, val text: String)

private val BACK_FACE = Regex("""\n*^// """, RegexOption.MULTILINE)

/**
 * Splits a double-faced card's rules text, which carries the back face after a "// Name" line,
 * into its faces. Other cards come back as one face.
 */
fun oracleFaces(text: String): List<OracleFace> {
    val parts = text.split(BACK_FACE)
    return listOf(OracleFace(null, parts[0].trim())) + parts.drop(1).map { part ->
        OracleFace(part.substringBefore('\n').trim(), part.substringAfter('\n', "").trim())
    }
}

@Serializable
internal data class CardResponse(val card: CardInfo)

@Serializable
internal data class CardNameResponse(val card: CardIdOnly)

@Serializable
internal data class CardIdOnly(val id: Int, val name: String)

/** Copies of one printing in one finish (stacks added up). */
@Serializable
data class OwnedCopy(
    @SerialName("printing_id") val printingId: Int,
    val quantity: Int,
    val finish: String = "nonfoil",
    @SerialName("set_code") val setCode: String,
    @SerialName("collector_number") val collectorNumber: String? = null,
    @SerialName("image_url") val imageUrl: String? = null,
    @SerialName("set_name") val setName: String? = null,
)

/** A deck that lists the card. [held] copies of yours are in it; [proxies] stand in for the rest. */
@Serializable
data class CardDeckUse(
    val id: Int,
    val name: String,
    val format: String? = null,
    @SerialName("total_quantity") val quantity: Int = 0,
    @SerialName("held_quantity") val held: Int = 0,
    @SerialName("proxy_quantity") val proxies: Int = 0,
)

/** Your copies of a card and the decks that list it: `GET /api/cards/:id/ownership-usage`. */
@Serializable
data class CardOwnership(
    val ownedPrintings: List<OwnedCopy> = emptyList(),
    val deckUsage: List<CardDeckUse> = emptyList(),
    val totalOwned: Int = 0,
    val totalInDecks: Int = 0,
    val available: Int = 0,
)
