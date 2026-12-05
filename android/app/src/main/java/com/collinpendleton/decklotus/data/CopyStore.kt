package com.collinpendleton.decklotus.data

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

data class LocationsState(
    val response: LocationsResponse? = null,
    val loading: Boolean = false,
    val error: String? = null,
)

/**
 * Copy details for the whole app: which ones this account tracks, its storage locations, and
 * changes to a card's stacks. A change to copies refreshes that card's page and tells the rest of
 * the app ([Change.Collection]); a change to locations reloads them.
 */
class CopyStore(private val api: Api, private val changes: Changes, private val cards: CardStore, private val scope: CoroutineScope) {
    private val _settings = MutableStateFlow<CopySettings?>(null)
    /** Null until loaded (or when the server couldn't be reached). */
    val settings: StateFlow<CopySettings?> = _settings

    private val _locations = MutableStateFlow(LocationsState())
    val locations: StateFlow<LocationsState> = _locations

    init {
        scope.launch {
            changes.events.collect { c ->
                when (c) {
                    Change.Session -> {
                        _settings.value = null
                        _locations.value = LocationsState()
                    }
                    // Copies moved: the counts per location are out of date
                    is Change.Collection -> if (_locations.value.response != null) loadLocations()
                    is Change.Deck -> Unit
                }
            }
        }
    }

    fun loadSettings() {
        scope.launch { runCatching { api.copySettings() }.onSuccess { _settings.value = it } }
    }

    /** Turns tracking on or off; throws if it didn't save. */
    suspend fun setTracking(condition: Boolean? = null, locations: Boolean? = null) {
        _settings.value = api.setCopySettings(condition, locations)
        if (_locations.value.response != null) loadLocations()
    }

    fun loadLocations() {
        _locations.update { it.copy(loading = true, error = null) }
        scope.launch {
            try {
                val r = api.locations()
                _settings.value = r.settings
                _locations.value = LocationsState(r)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _locations.update { it.copy(loading = false, error = e.userMessage("Couldn't load your locations")) }
            }
        }
    }

    /** Makes a location and returns it; throws if it didn't save. */
    suspend fun createLocation(name: String, kind: String, parentId: Int?): StorageLocation =
        api.createLocation(name.trim(), kind, parentId).also { loadLocations() }

    suspend fun updateLocation(id: Int, name: String, kind: String) {
        api.updateLocation(id, name.trim(), kind, null)
        loadLocations()
    }

    suspend fun deleteLocation(id: Int) {
        api.deleteLocation(id)
        loadLocations()
        // Its copies are now nowhere: card pages showing them should say so
        changes.emit(Change.Collection(null))
    }

    /** Applies [change] to a stack of [cardId]'s copies; throws if it didn't save. */
    suspend fun updateStack(cardId: Int, cardName: String?, stackId: Int, change: JsonObject) {
        try {
            api.updateStack(stackId, change)
        } finally {
            // Refresh even after a failure: part of it may have gone through
            cards.refresh(cardId)
            changes.emit(Change.Collection(cardName?.let { mapOf(cardId to it) }))
        }
    }

    suspend fun setStackQuantity(cardId: Int, cardName: String?, stackId: Int, quantity: Int) =
        updateStack(cardId, cardName, stackId, JsonObject(mapOf("quantity" to JsonPrimitive(quantity.coerceAtLeast(0)))))
}
