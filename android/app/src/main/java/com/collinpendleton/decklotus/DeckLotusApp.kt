package com.collinpendleton.decklotus

import android.app.Application
import android.net.ConnectivityManager
import android.net.Network
import coil3.ImageLoader
import coil3.PlatformContext
import coil3.SingletonImageLoader
import coil3.network.okhttp.OkHttpNetworkFetcherFactory
import com.collinpendleton.decklotus.data.Api
import com.collinpendleton.decklotus.data.AuthStore
import com.collinpendleton.decklotus.data.CardStore
import com.collinpendleton.decklotus.data.Changes
import com.collinpendleton.decklotus.data.CopyStore
import com.collinpendleton.decklotus.data.DeckStore
import com.collinpendleton.decklotus.data.GameLogQueue
import com.collinpendleton.decklotus.data.TableStore
import com.collinpendleton.decklotus.data.OfflineCache
import com.collinpendleton.decklotus.data.PullTicks
import com.collinpendleton.decklotus.data.Change
import com.collinpendleton.decklotus.data.ShoppingStore
import com.collinpendleton.decklotus.data.UploadQueue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.flow.MutableStateFlow
import com.collinpendleton.decklotus.ui.ThemeMode
import okhttp3.OkHttpClient
import java.io.File

class DeckLotusApp : Application(), SingletonImageLoader.Factory {
    val auth by lazy { AuthStore(this) }
    val api by lazy { Api(auth) }
    val uploads by lazy { UploadQueue(File(filesDir, "pending-uploads.json"), { auth.owner }, api::uploadScans) }

    /** Lives as long as the app. The stores' state is only touched on the main thread. */
    private val appScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    val changes = Changes()
    /** Saved copies of what was last loaded, for showing without a connection. */
    val cache by lazy { OfflineCache(File(filesDir, "offline"), auth) }
    val cards by lazy { CardStore(api, changes, cache, appScope) }
    val decks by lazy { DeckStore(api, changes, cache, appScope) }
    val copies by lazy { CopyStore(api, changes, cards, appScope) }
    val pullTicks by lazy { PullTicks(getSharedPreferences("pull", MODE_PRIVATE), auth) }
    /** Dark, light or the phone's setting; kept on the phone. */
    val themeMode by lazy {
        val prefs = getSharedPreferences("ui", MODE_PRIVATE)
        val saved = prefs.getString("theme", null)?.let { n -> ThemeMode.entries.firstOrNull { it.name == n } } ?: ThemeMode.SYSTEM
        MutableStateFlow(saved).also { flow ->
            appScope.launch { flow.collect { prefs.edit().putString("theme", it.name).apply() } }
        }
    }
    /** The life counter's game and logged games waiting to be sent. */
    val table by lazy {
        TableStore(filesDir, GameLogQueue(File(filesDir, "pending-games.json")) { id, g -> api.logGame(id, g).id }, api, auth, changes, appScope)
    }
    val shopping by lazy { ShoppingStore(api, auth, getSharedPreferences("shopping", MODE_PRIVATE), changes, decks, cache, appScope) }

    override fun onCreate() {
        super.onCreate()
        // Signed out: nothing of that account stays on the phone
        appScope.launch {
            changes.events.collect { if (it == Change.Session && auth.account == null) cache.clear() }
        }
        // Games logged without a connection go as soon as there is one
        getSystemService(ConnectivityManager::class.java)?.registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                appScope.launch { table.flush() }
            }
        })
    }

    /**
     * Scryfall's image CDN answers OkHttp's default User-Agent with HTTP 400,
     * so every card image request identifies the app instead.
     */
    override fun newImageLoader(context: PlatformContext): ImageLoader {
        val client = OkHttpClient.Builder()
            .addInterceptor { chain ->
                chain.proceed(
                    chain.request().newBuilder()
                        .header("User-Agent", "DeckLotus-Android/${BuildConfig.VERSION_NAME}")
                        .header("Accept", "image/*")
                        .build(),
                )
            }
            .build()
        return ImageLoader.Builder(context)
            .components { add(OkHttpNetworkFetcherFactory(callFactory = { client })) }
            .build()
    }
}
