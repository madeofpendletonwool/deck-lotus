package com.collinpendleton.decklotus.data

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.withContext
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import okhttp3.Authenticator
import okhttp3.Call
import okhttp3.Callback
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.Route
import java.io.IOException
import java.security.SecureRandom
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLContext

// ---- Wire models (the server speaks snake_case) ----

@Serializable
data class LoginResponse(val accessToken: String, val refreshToken: String, val user: ApiUser)

@Serializable
data class ApiUser(
    val id: Int, val username: String, val email: String? = null,
    @SerialName("price_source") val priceSource: String? = null,
)

@Serializable
private data class MeResponse(val user: ApiUser)

@Serializable
data class Tokens(val accessToken: String, val refreshToken: String)

@Serializable
data class InventoryPage(val cards: List<InventoryCard>, val pagination: Pagination)

@Serializable
data class Pagination(val page: Int, val totalPages: Int, val totalCards: Int)

@Serializable
data class InventoryCard(
    @SerialName("card_id") val cardId: Int,
    val name: String,
    @SerialName("mana_cost") val manaCost: String? = null,
    @SerialName("type_line") val typeLine: String? = null,
    /** "U,R"; empty or null for colourless. */
    val colors: String? = null,
    @SerialName("image_url") val imageUrl: String? = null,
    @SerialName("total_owned") val totalOwned: Int = 0,
    @SerialName("total_in_decks") val totalInDecks: Int = 0,
    /** Every copy at the price for its finish. */
    @SerialName("total_value") val totalValue: Double = 0.0,
    val available: Int = 0,
    val printings: List<OwnedPrinting> = emptyList(),
)

@Serializable
data class OwnedPrinting(
    @SerialName("printing_id") val printingId: Int,
    val quantity: Int,
    val finish: String = "nonfoil",
    @SerialName("set_code") val setCode: String,
    @SerialName("collector_number") val collectorNumber: String? = null,
    val rarity: String? = null,
    @SerialName("image_url") val imageUrl: String? = null,
    @SerialName("set_name") val setName: String? = null,
    /** One copy at the price for its finish. */
    val price: Double? = null,
    /** No price for this finish, so [price] is the closest one (usually the nonfoil price). */
    @SerialName("price_estimated") val priceEstimated: Boolean = false,
)

@Serializable
data class OwnedSet(
    val code: String,
    val name: String,
    @SerialName("release_date") val releaseDate: String? = null,
    @SerialName("owned_count") val ownedCount: Int = 0,
)

@Serializable
data class OwnedSets(val sets: List<OwnedSet> = emptyList())

/** What the collection is narrowed to. Empty values mean no filter. */
data class InventoryQuery(
    val name: String = "",
    val sort: String = "name",
    /** W, U, B, R, G and C (colorless). A card must have every color picked. */
    val colors: Set<String> = emptySet(),
    val type: String? = null,
    val sets: Set<String> = emptySet(),
    /** "all", "foil" (foil or etched) or "nonfoil". */
    val finish: String = "all",
    /** "all", "available" (copies not in decks) or "in_decks". */
    val availability: String = "all",
)

@Serializable
data class InventoryStats(
    val uniqueCards: Int = 0,
    val totalCopies: Int = 0,
    val inDecks: Int = 0,
    val available: Int = 0,
    val estimatedValue: Double = 0.0,
)

@Serializable
data class ScanItem(val scryfallId: String, val finish: String, val quantity: Int)

/**
 * [deckId] sends the cards to that deck as well, or only there when [collection] is false.
 * Null fields and the default [collection] aren't sent.
 */
@Serializable
data class ScanBatchRequest(
    val batchId: String,
    val items: List<ScanItem>,
    val deckId: Int? = null,
    val board: String? = null,
    val collection: Boolean = true,
    /** A storage location for the collection's new copies. */
    val locationId: Int? = null,
)

@Serializable
data class ScanDeck(val id: Int, val name: String, val board: String = "mainboard")

@Serializable
data class ScanFailure(val scryfallId: String? = null, val error: String)

@Serializable
data class ScanBatchResult(
    /** Copies added to the collection. */
    val added: Int,
    val failed: List<ScanFailure> = emptyList(),
    val duplicate: Boolean = false,
    val deckAdded: Int = 0,
    val deck: ScanDeck? = null,
    val deckError: String? = null,
)

// ---- Decks ----

@Serializable
data class DeckListItem(
    val id: Int,
    val name: String,
    val format: String? = null,
    @SerialName("mainboard_count") val mainboardCount: Int = 0,
    @SerialName("sideboard_count") val sideboardCount: Int = 0,
    @SerialName("maybeboard_count") val maybeboardCount: Int = 0,
    @SerialName("preview_image") val previewImage: String? = null,
    @SerialName("updated_at") val updatedAt: String? = null,
    @SerialName("created_at") val createdAt: String? = null,
    /** The main deck and sideboard at the deck's printings. */
    @SerialName("total_price") val totalPrice: Double? = null,
) {
    val isCube get() = format?.contains("cube", ignoreCase = true) == true
}

@Serializable
private data class DeckList(val decks: List<DeckListItem> = emptyList())

/** How much of a deck you own. Basic lands are left out of every count. */
@Serializable
data class DeckOwnership(
    val cards: Int = 0,
    /** Copies the deck wants (newer servers). */
    val copies: Int = 0,
    /** Cards the deck holds enough of your copies of. */
    val ownedCards: Int = 0,
    val ownedCopies: Int = 0,
    /** Cards the deck doesn't hold enough of, whether you'd buy them or have them elsewhere. */
    val missingCards: Int = 0,
    val missingCopies: Int = 0,
    /** Owned, but other decks want the same copies. */
    val sharedCards: Int = 0,
    /** Short in the deck, but you have copies no deck is using. */
    val spareCards: Int = 0,
    val spareCopies: Int = 0,
    val proxiedCards: Int = 0,
    /** What the missing copies cost. */
    val cost: Double = 0.0,
    /** Missing cards with no price at all. */
    val unpriced: Int = 0,
)

@Serializable
private data class DeckSummaries(val summaries: Map<String, DeckOwnership> = emptyMap())

@Serializable
data class DeckCard(
    @SerialName("deck_card_id") val deckCardId: Int,
    val quantity: Int,
    @SerialName("board_type") val board: String = "mainboard",
    @SerialName("is_commander") val isCommander: Int = 0,
    @SerialName("printing_id") val printingId: Int = 0,
    @SerialName("card_id") val cardId: Int,
    val name: String,
    @SerialName("mana_cost") val manaCost: String? = null,
    val cmc: Double? = null,
    @SerialName("type_line") val typeLine: String? = null,
    @SerialName("image_url") val imageUrl: String? = null,
    @SerialName("set_code") val setCode: String? = null,
    @SerialName("collector_number") val collectorNumber: String? = null,
    @SerialName("set_name") val setName: String? = null,
    val rarity: String? = null,
    /** "U, R" or null for colourless. */
    val colors: String? = null,
    @SerialName("color_identity") val colorIdentity: String? = null,
    val power: String? = null,
    val toughness: String? = null,
    /** Copies of yours this row holds. */
    @SerialName("owned_quantity") val ownedQuantity: Int = 0,
    @SerialName("proxy_quantity") val proxyQuantity: Int = 0,
    /** Copies of this card you own that no deck holds. */
    @SerialName("free_quantity") val freeQuantity: Int = 0,
) {
    val commander get() = isCommander != 0
}

@Serializable
data class DeckDetail(
    val id: Int,
    val name: String,
    val format: String? = null,
    val description: String? = null,
    val cards: List<DeckCard> = emptyList(),
)

@Serializable
internal data class DeckResponse(val deck: DeckDetail)

@Serializable
data class OtherDeck(@SerialName("deck_id") val deckId: Int, val name: String, val quantity: Int = 0)

/** One card of a deck against your collection. */
@Serializable
data class OwnershipCard(
    @SerialName("card_id") val cardId: Int,
    val name: String,
    @SerialName("image_url") val imageUrl: String? = null,
    val need: Int = 0,
    /** Copies you own anywhere. */
    val owned: Int = 0,
    /** Your copies this deck holds. */
    @SerialName("in_deck") val inDeck: Int = 0,
    /** Copies of yours no deck is using that this deck could take. */
    val spare: Int = 0,
    val proxied: Int = 0,
    /** Copies to buy. */
    val missing: Int = 0,
    /**
     * "owned" (the deck holds enough of your copies), "spare" (it doesn't, but you have free
     * copies), "proxied", "shared" (your copies are in other decks), "partial" or "missing".
     */
    val status: String = "missing",
    @SerialName("price_each") val priceEach: Double? = null,
    @SerialName("other_decks") val otherDecks: List<OtherDeck> = emptyList(),
)

@Serializable
data class DeckReport(val summary: DeckOwnership = DeckOwnership(), val cards: List<OwnershipCard> = emptyList())

/** What a deck costs at its printings (the cheapest one where its own has no price). */
@Serializable
data class DeckPrice(
    /** Main deck and sideboard, not the maybeboard. */
    val total: Double = 0.0,
    /** By board: "mainboard", "sideboard", "maybeboard". */
    val boardPrices: Map<String, Double> = emptyMap(),
    val mostExpensive: PricedCard? = null,
    /** One copy, by deck card id. */
    val cardPrices: Map<String, Double> = emptyMap(),
    /** Copies priced at another printing because theirs has no price. */
    val estimatedCount: Int = 0,
    val unpricedCount: Int = 0,
) {
    fun priceOf(deckCardId: Int): Double? = cardPrices[deckCardId.toString()]?.takeIf { it > 0 }
}

@Serializable
data class PricedCard(val name: String, val price: Double, val imageUrl: String? = null)

/** Whether a deck can be played in one format, and if not, why not. */
@Serializable
data class FormatLegality(
    val format: String,
    val label: String,
    val group: String? = null,
    val isLegal: Boolean = false,
    val errors: List<String> = emptyList(),
)

@Serializable
data class DeckToken(val name: String, val makers: List<String> = emptyList())

@Serializable
private data class DeckTokens(val tokens: List<DeckToken> = emptyList())

@Serializable
private data class ShareResponse(val shareToken: String)

@Serializable
private data class LegalityResponse(val formats: List<FormatLegality> = emptyList())

@Serializable
private data class DeckFields(val name: String? = null, val format: String? = null, val description: String? = null)

@Serializable
private data class CreatedDeck(val id: Int, val name: String)

@Serializable
private data class CreatedDeckResponse(val deck: CreatedDeck)

/** Null [name] or [format]: the server takes them from the deck. [source] is a list or a link, [file] a precon. */
@Serializable
private data class ImportRequest(
    val source: String? = null, val file: String? = null, val name: String? = null, val format: String? = null,
    val boardType: String? = null, val ownershipMode: String? = null, val exactPrintings: Boolean? = null,
)

@Serializable
private data class PreconCatalog(val precons: List<Precon> = emptyList())

/** A list made into a deck or added to one: [notFound] lines matched no card ([missing] names the first ones). */
@Serializable
data class ImportResult(val deck: DeckDetail, val imported: Int = 0, val notFound: Int = 0, val missing: List<String> = emptyList(), val addedToInventory: Int = 0)

@Serializable
private data class AddCardRequest(val printingId: Int, val quantity: Int, val boardType: String, val isCommander: Boolean)

/** Only the fields that aren't null are changed. */
@Serializable
private data class CardEdit(val quantity: Int? = null, val boardType: String? = null, val isCommander: Boolean? = null, val printingId: Int? = null)

@Serializable
private data class OwnedRequest(val owned: Int, val takeFrom: List<Int> = emptyList(), val addToCollection: Boolean = false)

@Serializable
private data class ProxyRequest(val proxied: Int)

@Serializable
private data class ProxiesRequest(val mode: String)

/** Another deck holding [held] of your copies of a card. */
@Serializable
data class HeldElsewhere(@SerialName("deck_id") val deckId: Int, val name: String, val held: Int = 0)

/** Where a deck row's copies are: `GET /api/decks/:id/cards/:deckCardId/owned`. */
@Serializable
data class DeckCardCopies(
    @SerialName("deck_card_id") val deckCardId: Int,
    val quantity: Int = 0,
    @SerialName("owned_quantity") val owned: Int = 0,
    @SerialName("proxy_quantity") val proxied: Int = 0,
    @SerialName("collection_quantity") val inCollection: Int = 0,
    @SerialName("free_quantity") val free: Int = 0,
    val elsewhere: List<HeldElsewhere> = emptyList(),
    /** After a change: copies that couldn't be found. */
    val short: Int = 0,
    /** After a change: new copies added to the collection. */
    val added: Int = 0,
)

/** What proxying (or un-proxying) a whole deck did. [skippedFree] copies could come from your collection instead. */
@Serializable
data class ProxiesResult(val changed: Int = 0, val proxied: Int = 0, val skippedFree: Int = 0)

@Serializable
private data class BulkAddBody(val items: List<BulkAddItem>)

@Serializable
private data class ClaimResult(val claimed: Int = 0)

@Serializable
private data class LoginRequest(val username: String, val password: String)

@Serializable
private data class RefreshRequest(val refreshToken: String)

@Serializable
private data class QuantityRequest(val quantity: Int, val finish: String)

/** Only the fields given are changed; explicitNulls = false leaves the rest out. */
@Serializable
private data class SettingsPatch(val trackCondition: Boolean? = null, val trackLocations: Boolean? = null)

/** A null parent_id is left out: new locations go top-level, edited ones keep their parent. */
@Serializable
private data class LocationBody(val name: String, val kind: String, @SerialName("parent_id") val parentId: Int? = null)

@Serializable
private data class ErrorBody(val error: String? = null)

/** HTTP-level failure with the server's message when it sent one. */
class ApiException(val code: Int, message: String) : IOException(message)

/**
 * The Deck Lotus server API. Requests carry the access token; a 401 swaps the
 * refresh token for new tokens once and retries. If that fails too, the
 * account is signed out and [signedOut] fires.
 */
class Api(private val auth: AuthStore) {
    // coerceInputValues: a null where a number belongs reads as its default, rather than
    // failing the whole response over one field.
    private val json = Json { ignoreUnknownKeys = true; explicitNulls = false; coerceInputValues = true }
    private val jsonType = "application/json".toMediaType()

    private val _signedOut = MutableSharedFlow<Unit>(extraBufferCapacity = 1)
    val signedOut: SharedFlow<Unit> = _signedOut

    private val baseClient: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .addInterceptor { chain ->
            val req = chain.request()
            val token = auth.account?.accessToken
            val withAuth = if (token != null && req.header("Authorization") == null && req.tag(NoAuth::class.java) == null) {
                req.newBuilder().header("Authorization", "Bearer $token").build()
            } else req
            chain.proceed(withAuth.newBuilder().header("User-Agent", USER_AGENT).header("X-Price-Source", PriceSource.current.id).build())
        }
        .authenticator(TokenRefresher())
        .build()

    /**
     * For servers with a self-signed certificate (opt-in on the login screen): accepts the
     * certificate seen on the first connection, and no other after that.
     */
    private val pinnedClient: OkHttpClient by lazy {
        val trust = PinnedTrust(pin = { auth.pin }, remember = { auth.pin = it })
        val sslContext = SSLContext.getInstance("TLS").apply { init(null, arrayOf(trust), SecureRandom()) }
        baseClient.newBuilder()
            .sslSocketFactory(sslContext.socketFactory, trust)
            .hostnameVerifier(trust)
            .build()
    }

    /** The client matching the current certificate setting. */
    private val client: OkHttpClient
        get() = if (auth.allowSelfSigned) pinnedClient else baseClient

    private object NoAuth

    private inner class TokenRefresher : Authenticator {
        override fun authenticate(route: Route?, response: Response): Request? {
            if (response.request.tag(NoAuth::class.java) != null) return null
            // Only try once per request.
            if (response.priorResponse != null) { signOut(); return null }
            synchronized(this) {
                val account = auth.account ?: return null
                val sent = response.request.header("Authorization")?.removePrefix("Bearer ")
                // Another request already refreshed while this one was in flight.
                if (sent != account.accessToken) {
                    return response.request.newBuilder().header("Authorization", "Bearer ${account.accessToken}").build()
                }
                val refreshed = try {
                    val r = client.newCall(
                        Request.Builder().url(url(account.serverUrl, "/api/auth/refresh"))
                            .tag(NoAuth::class.java, NoAuth)
                            .post(json.encodeToString(RefreshRequest(account.refreshToken)).toRequestBody(jsonType))
                            .build(),
                    ).execute()
                    r.use {
                        // Only the server saying no ends the session. A 502 from a proxy or a hotel's
                        // sign-in page says nothing about it.
                        if (it.code == 400 || it.code == 401) { signOut(); return null }
                        if (!it.isSuccessful) return null
                        json.decodeFromString<Tokens>(it.body!!.string())
                    }
                } catch (_: IOException) {
                    // Offline: don't sign out over a network blip.
                    return null
                } catch (_: SerializationException) {
                    return null
                }
                auth.updateTokens(refreshed.accessToken, refreshed.refreshToken)
                return response.request.newBuilder().header("Authorization", "Bearer ${refreshed.accessToken}").build()
            }
        }
    }

    private fun signOut() {
        auth.clear()
        _signedOut.tryEmit(Unit)
    }

    private fun server(): String = auth.account?.serverUrl ?: throw ApiException(401, "Not signed in")

    private fun url(base: String, path: String): String = base.trimEnd('/') + path

    private suspend inline fun <reified T> call(req: Request): T = withContext(Dispatchers.IO) {
        client.newCall(req).execute().use { r ->
            val body = r.body?.string().orEmpty()
            if (!r.isSuccessful) {
                val msg = runCatching { json.decodeFromString<ErrorBody>(body).error }.getOrNull()
                throw ApiException(r.code, msg ?: "Server returned ${r.code}")
            }
            try {
                json.decodeFromString<T>(body)
            } catch (_: SerializationException) {
                // A web page, most likely: a Wi-Fi sign-in page, or another site at that address
                throw ApiException(r.code, "That didn't come from a Deck Lotus server. Check your connection.")
            }
        }
    }

    private fun get(path: String) = Request.Builder().url(url(server(), path)).get().build()
    private inline fun <reified B> post(path: String, body: B) =
        Request.Builder().url(url(server(), path)).post(json.encodeToString(body).toRequestBody(jsonType)).build()
    private inline fun <reified B> put(path: String, body: B) =
        Request.Builder().url(url(server(), path)).put(json.encodeToString(body).toRequestBody(jsonType)).build()
    private fun delete(path: String) = Request.Builder().url(url(server(), path)).delete().build()
    private inline fun <reified B> patch(path: String, body: B) =
        Request.Builder().url(url(server(), path)).patch(json.encodeToString(body).toRequestBody(jsonType)).build()

    /** Signs in and stores the account. [serverUrl] is normalised (https:// added if missing). */
    suspend fun login(serverUrl: String, username: String, password: String, allowSelfSigned: Boolean = false): Account {
        val base = normalizeServer(serverUrl) ?: throw ApiException(0, "That doesn't look like a server address")
        // Set before the first request so a self-signed server can be reached at all.
        auth.trustFor(base, allowSelfSigned)
        val res: LoginResponse = call(
            Request.Builder().url(url(base, "/api/auth/login"))
                .tag(NoAuth::class.java, NoAuth)
                .post(json.encodeToString(LoginRequest(username.trim(), password)).toRequestBody(jsonType))
                .build(),
        )
        return Account(base, res.user.username, res.accessToken, res.refreshToken, allowSelfSigned, PriceSource.of(res.user.priceSource).id).also(auth::save)
    }

    /** The price source set on the account, which may have changed on the website. */
    suspend fun priceSource(): PriceSource = PriceSource.of(call<MeResponse>(get("/api/auth/me")).user.priceSource)

    /** Signs out here at once, and tells the server to stop accepting this session if it can be reached. */
    fun logout() {
        val account = auth.account
        val client = client
        auth.clear()
        if (account == null) return
        val request = Request.Builder().url(url(account.serverUrl, "/api/auth/logout"))
            .tag(NoAuth::class.java, NoAuth)
            .post(json.encodeToString(RefreshRequest(account.refreshToken)).toRequestBody(jsonType))
            .build()
        client.newCall(request).enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) = Unit
            override fun onResponse(call: Call, response: Response) = response.close()
        })
    }

    suspend fun inventory(q: InventoryQuery, page: Int, limit: Int = 60): InventoryPage {
        val u = url(server(), "/api/inventory").toHttpUrlOrNull()!!.newBuilder()
            .addQueryParameter("sort", q.sort)
            .addQueryParameter("page", page.toString())
            .addQueryParameter("limit", limit.toString())
            .apply {
                if (q.name.isNotBlank()) addQueryParameter("name", q.name.trim())
                if (q.colors.isNotEmpty()) addQueryParameter("colors", q.colors.joinToString(","))
                q.type?.let { addQueryParameter("type", it) }
                if (q.sets.isNotEmpty()) addQueryParameter("sets", q.sets.joinToString(","))
                if (q.finish != "all") addQueryParameter("finish", q.finish)
                if (q.availability != "all") addQueryParameter("availability", q.availability)
            }
            .build()
        return call(Request.Builder().url(u).get().build())
    }

    suspend fun ownedSets(): List<OwnedSet> = call<OwnedSets>(get("/api/inventory/sets")).sets

    suspend fun stats(): InventoryStats = call(get("/api/inventory/stats"))

    suspend fun ownership(cardId: Int): CardOwnership = call(get("/api/cards/$cardId/ownership-usage"))

    /** Cards by name, best matches first; the server wants at least 2 characters. */
    suspend fun searchCards(query: String, limit: Int = 30, type: String? = null): List<CardSearchHit> {
        val u = url(server(), "/api/cards/search").toHttpUrlOrNull()!!.newBuilder()
            .addQueryParameter("q", query.trim())
            .addQueryParameter("limit", limit.toString())
            .apply { if (type != null) addQueryParameter("type", type) }
            .build()
        return call<CardSearchResponse>(Request.Builder().url(u).get().build()).cards
    }

    /** A card with every printing and its prices, rulings and related cards. */
    suspend fun card(id: Int): CardInfo = call<CardResponse>(get("/api/cards/$id")).card

    /** The id of the card with exactly this name (related cards only come by name). */
    suspend fun cardIdByName(name: String): Int {
        val u = url(server(), "/api/cards/name").toHttpUrlOrNull()!!.newBuilder().addPathSegment(name).build()
        return call<CardNameResponse>(Request.Builder().url(u).get().build()).card.id
    }

    suspend fun setQuantity(printingId: Int, quantity: Int, finish: String) {
        call<kotlinx.serialization.json.JsonObject>(post("/api/cards/printings/$printingId/quantity", QuantityRequest(quantity, finish)))
    }

    suspend fun uploadScans(batch: ScanBatchRequest): ScanBatchResult = call(post("/api/inventory/scans", batch))

    suspend fun decks(): List<DeckListItem> = call<DeckList>(get("/api/decks")).decks

    /** Ownership numbers for every deck, by deck id. */
    suspend fun deckSummaries(): Map<Int, DeckOwnership> =
        call<DeckSummaries>(get("/api/decks/collection-summary")).summaries.mapKeys { it.key.toInt() }

    suspend fun deck(id: Int): DeckDetail = call<DeckResponse>(get("/api/decks/$id")).deck

    suspend fun deckReport(id: Int): DeckReport = call(get("/api/decks/$id/collection"))

    suspend fun deckPrice(id: Int): DeckPrice = call(get("/api/decks/$id/price"))

    /** The deck checked against every format. */
    /** The tokens a deck's cards make. */
    suspend fun deckTokens(id: Int): List<DeckToken> = call<DeckTokens>(get("/api/decks/$id/tokens")).tokens

    suspend fun deckLegality(id: Int): List<FormatLegality> = call<LegalityResponse>(get("/api/decks/$id/legality")).formats

    // ---- Deck editing ----

    /** A new, empty deck; its id. */
    suspend fun createDeck(name: String, format: String, description: String): Int =
        call<CreatedDeckResponse>(post("/api/decks", DeckFields(name, format, description.ifBlank { null }))).deck.id

    /** A new deck from a pasted list or a link to one. */
    suspend fun importDeck(source: String, name: String?, format: String?, ownership: ImportOwnership, exact: Boolean): ImportResult =
        call(post("/api/import/deck", ImportRequest(source = source, name = name, format = format, ownershipMode = ownership.id, exactPrintings = exact)))

    /** Adds a pasted list, or the deck at a link, to a deck. Null [board]: the boards the list says. */
    suspend fun addList(deckId: Int, source: String, board: String?, ownership: ImportOwnership): ImportResult =
        call(post("/api/decks/$deckId/import", ImportRequest(source = source, boardType = board, ownershipMode = ownership.id)))

    /** Every official Commander precon. */
    suspend fun precons(): List<Precon> = call<PreconCatalog>(get("/api/import/precons")).precons

    /** A new deck from a precon. */
    suspend fun importPrecon(file: String, name: String?, format: String?, ownership: ImportOwnership, exact: Boolean): ImportResult =
        call(post("/api/import/precons/import", ImportRequest(file = file, name = name, format = format, ownershipMode = ownership.id, exactPrintings = exact)))

    suspend fun updateDeck(id: Int, name: String, format: String, description: String): DeckDetail =
        call<DeckResponse>(put("/api/decks/$id", DeckFields(name, format, description))).deck

    /** A public link to the deck (the same one each time, until sharing is stopped on the web). */
    suspend fun shareDeck(id: Int): String {
        val r = call<ShareResponse>(post("/api/decks/$id/share", emptyMap<String, String>()))
        return url(server(), "/share/${r.shareToken}")
    }

    suspend fun deleteDeck(id: Int) {
        call<kotlinx.serialization.json.JsonObject>(delete("/api/decks/$id"))
    }

    /** Adds copies of a printing; joins the row already holding it on that board. */
    suspend fun addDeckCard(deckId: Int, printingId: Int, quantity: Int, board: String, commander: Boolean = false): DeckDetail =
        call<DeckResponse>(post("/api/decks/$deckId/cards", AddCardRequest(printingId, quantity, board, commander))).deck

    /** Changes one row. A [quantity] of 0 removes it. */
    suspend fun editDeckCard(
        deckId: Int, deckCardId: Int, quantity: Int? = null, board: String? = null, commander: Boolean? = null, printingId: Int? = null,
    ): DeckDetail = call<DeckResponse>(put("/api/decks/$deckId/cards/$deckCardId", CardEdit(quantity, board, commander, printingId))).deck

    suspend fun removeDeckCard(deckId: Int, deckCardId: Int): DeckDetail =
        call<DeckResponse>(delete("/api/decks/$deckId/cards/$deckCardId")).deck

    suspend fun deckCardCopies(deckId: Int, deckCardId: Int): DeckCardCopies = call(get("/api/decks/$deckId/cards/$deckCardId/owned"))

    /**
     * Sets how many of the row's copies are yours: free copies first, then copies taken out of
     * the decks in [takeFrom], then (with [addToCollection]) new copies added to the collection.
     */
    suspend fun setDeckCardOwned(deckId: Int, deckCardId: Int, owned: Int, takeFrom: List<Int> = emptyList(), addToCollection: Boolean = false): DeckCardCopies =
        call(put("/api/decks/$deckId/cards/$deckCardId/owned", OwnedRequest(owned, takeFrom, addToCollection)))

    suspend fun setDeckCardProxies(deckId: Int, deckCardId: Int, proxied: Int): DeckCardCopies =
        call(put("/api/decks/$deckId/cards/$deckCardId/proxy", ProxyRequest(proxied)))

    /** "missing" proxies every copy the deck is short; "clear" takes them all off. */
    suspend fun deckProxies(deckId: Int, mode: String): ProxiesResult = call(post("/api/decks/$deckId/proxies", ProxiesRequest(mode)))

    /** Puts copies no deck is using into this one wherever it's short; how many went in. */
    suspend fun claimFree(deckId: Int): Int = call<ClaimResult>(post("/api/decks/$deckId/claim-free", emptyMap<String, String>())).claimed

    // ---- Copies ----

    /** Where each copy a deck holds is, to build it; with [putAway], where each goes back. */
    suspend fun pullList(deckId: Int, putAway: Boolean = false): PullList =
        call(get("/api/copies/decks/$deckId/${if (putAway) "put-away" else "pull-list"}"))

    /** The whole collection in one go, for exporting and for what's in each location. */
    suspend fun inventoryIndex(): InventoryIndex = call(get("/api/inventory/index"))

    /** Which copy details (condition and language, locations) this account keeps. */
    suspend fun copySettings(): CopySettings = call(get("/api/copies/settings"))

    suspend fun setCopySettings(trackCondition: Boolean? = null, trackLocations: Boolean? = null): CopySettings =
        call(put("/api/copies/settings", SettingsPatch(trackCondition, trackLocations)))

    /** Storage locations with how many copies each holds. */
    suspend fun locations(): LocationsResponse = call(get("/api/copies/locations"))

    suspend fun createLocation(name: String, kind: String, parentId: Int?): StorageLocation =
        call(post("/api/copies/locations", LocationBody(name, kind, parentId)))

    suspend fun updateLocation(id: Int, name: String, kind: String, parentId: Int?): StorageLocation =
        call(put("/api/copies/locations/$id", LocationBody(name, kind, parentId)))

    /** Deletes a location; its copies are no longer put away anywhere. */
    suspend fun deleteLocation(id: Int) {
        call<JsonObject>(delete("/api/copies/locations/$id"))
    }

    /** Every stack of one card's copies. */
    suspend fun cardStacks(cardId: Int): CardStacks = call(get("/api/copies/cards/$cardId/stacks"))

    /** Changes a stack (see [CopyDetails.stackChange]), or with {"quantity": n} sets its size. */
    suspend fun updateStack(stackId: Int, change: JsonObject) {
        call<JsonObject>(patch("/api/copies/stacks/$stackId", change))
    }

    // ---- Sets ----

    /** How much of every set you own. */
    suspend fun setsCompletion(options: SetOptions): SetsCompletion = call(get("/api/exchange/sets?${options.query()}"))

    /** One set, card by card. */
    suspend fun setCompletion(code: String, options: SetOptions): SetCompletion {
        val u = url(server(), "/api/exchange/sets").toHttpUrlOrNull()!!.newBuilder().addPathSegment(code).encodedQuery(options.query()).build()
        return call(Request.Builder().url(u).get().build())
    }

    // ---- Shopping ----

    /** What every deck still needs bought, with the printings and binders it can be found in. */
    suspend fun shopping(): ShoppingData = call(get("/api/shopping"))

    /** Adds copies to the collection, each in the printing given. */
    suspend fun bulkAdd(items: List<BulkAddItem>): BulkAddResult = call(post("/api/inventory/bulk-add", BulkAddBody(items)))

    // ---- Play log ----

    suspend fun logGame(deckId: Int, game: GameRequest): LoggedGame = call<LoggedGameResponse>(post("/api/decks/$deckId/games", game)).game

    /** The same, with the body as JSON (a queued game is sent exactly as it was saved). */
    suspend fun logGame(deckId: Int, game: kotlinx.serialization.json.JsonObject): LoggedGame = call<LoggedGameResponse>(post("/api/decks/$deckId/games", game)).game

    /** The deck's games, newest first. */
    suspend fun deckGames(deckId: Int): List<LoggedGame> = call<DeckGames>(get("/api/decks/$deckId/games")).games

    /** Changes a logged game; only the fields given change. */
    suspend fun updateGame(deckId: Int, gameId: Int, fields: JsonObject): LoggedGame =
        call<LoggedGameResponse>(put("/api/decks/$deckId/games/$gameId", fields)).game

    suspend fun deleteGame(deckId: Int, gameId: Int) {
        call<JsonObject>(delete("/api/decks/$deckId/games/$gameId"))
    }

    /** Every game logged and every deck, for records against opponents and the last deck played. */
    suspend fun playHistory(): PlayHistory = call(get("/api/play/games"))

    /** The most played commanders (by EDHREC rank), with art, for the life counter's picker. */
    suspend fun popularCommanders(limit: Int = 24): List<PopularCommander> =
        call<PopularCommanders>(get("/api/cards/commanders/popular?limit=$limit")).cards

    /** The plane deck ("planes": planes and phenomena) or scheme deck ("schemes") for Planechase and Archenemy. */
    suspend fun variantCards(kind: String): List<VariantCard> = call<VariantCards>(get("/api/cards/variant/$kind")).cards

    /** Opponent names ([kind] "name") or decks and commanders ("deck") matching [query]. */
    suspend fun playSuggestions(query: String, kind: String): List<PlaySuggestion> {
        val u = url(server(), "/api/play/suggest").toHttpUrlOrNull()!!.newBuilder()
            .addQueryParameter("q", query.trim())
            .addQueryParameter("kind", kind)
            .build()
        return call<PlaySuggestions>(Request.Builder().url(u).get().build()).suggestions
    }

    companion object {
        private const val USER_AGENT = "DeckLotus-Android"

        fun normalizeServer(input: String): String? {
            var s = input.trim().trimEnd('/')
            if (s.isEmpty()) return null
            if (!s.startsWith("http://") && !s.startsWith("https://")) s = "https://$s"
            // Someone pasting the web app URL with /api or a page path.
            s = s.removeSuffix("/api")
            return s.toHttpUrlOrNull()?.let { "${it.scheme}://${it.host}${if (it.port != defaultPort(it.scheme)) ":${it.port}" else ""}${it.encodedPath.trimEnd('/')}" }
        }

        private fun defaultPort(scheme: String) = if (scheme == "https") 443 else 80
    }
}
