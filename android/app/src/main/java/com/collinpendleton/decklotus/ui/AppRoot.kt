package com.collinpendleton.decklotus.ui

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContentTransitionScope
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.ContentTransform
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.tween
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.slideOutVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.Badge
import androidx.compose.material3.BadgedBox
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Scaffold
import androidx.compose.material3.ShortNavigationBar
import androidx.compose.material3.ShortNavigationBarItem
import androidx.compose.material3.ShortNavigationBarItemDefaults
import androidx.compose.material3.Snackbar
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.navigation3.runtime.NavBackStack
import androidx.navigation3.runtime.NavEntry
import androidx.navigation3.runtime.NavKey
import androidx.navigation3.runtime.entryProvider
import androidx.navigation3.runtime.rememberDecoratedNavEntries
import androidx.navigation3.runtime.rememberNavBackStack
import androidx.navigation3.runtime.rememberSaveableStateHolderNavEntryDecorator
import androidx.navigation3.scene.Scene
import androidx.navigation3.ui.NavDisplay
import com.collinpendleton.decklotus.AppViewModel
import com.collinpendleton.decklotus.CollectionViewModel
import com.collinpendleton.decklotus.DeckLotusApp
import com.collinpendleton.decklotus.ScanViewModel
import com.collinpendleton.decklotus.UploadState
import com.collinpendleton.decklotus.data.Account
import com.collinpendleton.decklotus.data.Change

/** The bottom tabs, in the order they're shown. The app opens on the first. */
private enum class Tab(val label: String, val icon: ImageVector, val root: Route) {
    DECKS("Decks", LotusIcons.Decks, Route.Decks),
    COLLECTION("Collection", LotusIcons.Collection, Route.Collection),
    SHOP("Shop", LotusIcons.Shop, Route.Shop),
    ACCOUNT("Account", LotusIcons.Account, Route.Account),
}

@Composable
fun AppRoot(app: AppViewModel = viewModel()) {
    val account by app.account.collectAsStateWithLifecycle()
    val login by app.login.collectAsStateWithLifecycle()
    val signedIn = account
    if (signedIn == null) {
        LoginScreen(login, app.lastServer, app.lastUsername, app.lastAllowSelfSigned, app::signIn, app::forgetCertificate)
    } else {
        LifecycleEventEffect(Lifecycle.Event.ON_START) { app.checkPriceSource() }
        key(signedIn.priceSource) { MainShell(signedIn, onSignOut = app::signOut) }
    }
}

/** The app's stores, for screens that read from them directly. */
@Composable
fun appDeps(): DeckLotusApp = LocalContext.current.applicationContext as DeckLotusApp

// Pushes and pops slide sideways, quickly, with Material's emphasized easing. The screen
// underneath moves a quarter of the way (parallax) so the motion reads as depth, not a fade.
private const val NAV_MS = 280
private val Emphasized = CubicBezierEasing(0.2f, 0f, 0f, 1f)

private fun <T : Any> AnimatedContentTransitionScope<Scene<T>>.pushSpec(): ContentTransform =
    slideInHorizontally(tween(NAV_MS, easing = Emphasized)) { it } togetherWith
        slideOutHorizontally(tween(NAV_MS, easing = Emphasized)) { -it / 4 }

private fun <T : Any> AnimatedContentTransitionScope<Scene<T>>.popSpec(): ContentTransform =
    ContentTransform(
        slideInHorizontally(tween(NAV_MS, easing = Emphasized)) { -it / 4 },
        slideOutHorizontally(tween(NAV_MS, easing = Emphasized)) { it },
        // The screen going away stays on top as it slides off
        targetContentZIndex = -1f,
    )

@Composable
private fun MainShell(account: Account, onSignOut: () -> Unit) {
    val deps = appDeps()
    // Activity-scoped, so the scan list and collection survive tab switches. Making the scan
    // model is cheap: the camera, OCR and card index only start when the scanner opens.
    val scan: ScanViewModel = viewModel()
    val collection: CollectionViewModel = viewModel()
    var tab by rememberSaveable { mutableIntStateOf(Tab.DECKS.ordinal) }
    var scanning by rememberSaveable { mutableStateOf(false) }
    val pending by scan.pendingCount.collectAsStateWithLifecycle()
    val upload by scan.upload.collectAsStateWithLifecycle()
    val index by scan.indexStatus.collectAsStateWithLifecycle()
    val session by scan.session.collectAsStateWithLifecycle()
    val tableState by deps.table.state.collectAsStateWithLifecycle()
    val counterOpen = tableState.open

    // Signing back in finishes uploads that stalled on an expired session.
    LaunchedEffect(account.username, account.serverUrl) {
        if (pending > 0) scan.retryUploads()
        // Games logged at the table without a connection
        deps.table.flush()
    }
    // Freshly uploaded cards should be there when you look; they may have gone into a deck too.
    LaunchedEffect(upload) {
        if (upload is UploadState.Sent) {
            deps.changes.emit(Change.Collection(null))
            deps.changes.emit(Change.Deck(null))
        }
    }
    val decksList = rememberLazyListState()
    val collectionGrid = rememberLazyGridState()
    val collectionList = rememberLazyListState()
    val shopList = rememberLazyListState()

    // One back stack per tab, so leaving a tab and coming back finds you where you were.
    val stacks: Map<Tab, NavBackStack<NavKey>> = Tab.entries.associateWith { rememberNavBackStack(it.root) }
    val navs: Map<Tab, Nav> = Tab.entries.associateWith { t -> remember(t) { Nav(stacks.getValue(t)) } }

    // Screens can send you to another tab ("Shop for this deck")
    val tabs = remember {
        Tabs { root ->
            Tab.entries.firstOrNull { it.root == root }?.let { t ->
                stacks.getValue(t).let { s -> while (s.size > 1) s.removeAt(s.lastIndex) }
                tab = t.ordinal
            }
        }
    }
    val scanner = remember { Scanner { scanning = true } }

    val snackHost = remember { SnackbarHostState() }
    val snackScope = rememberCoroutineScope()
    val snacks = remember { Snacks(snackHost, snackScope) }

    val provider: (NavKey) -> NavEntry<NavKey> = entryProvider {
        entry<Route.Collection> { CollectionScreen(collection, collectionGrid, collectionList, scanCount = session.size + pending) }
        entry<Route.Decks> { DecksScreen(decksList) }
        entry<Route.Shop> { ShopScreen(shopList) }
        entry<Route.Account> { AccountScreen(account, index, pending, onSignOut) }
        entry<Route.Card> { CardScreen(it) }
        entry<Route.Deck> { DeckScreen(it) }
        entry<Route.CardSearch> { CardSearchScreen() }
        entry<Route.DeckForm> { if (it.deckId == 0) NewDeckScreen(it.cube) else DeckFormScreen(it) }
        entry<Route.AddList> { AddListScreen(it) }
        entry<Route.AddCards> { AddCardsScreen(it) }
        entry<Route.PullList> { PullListScreen(it) }
        entry<Route.Sets> { SetsScreen() }
        entry<Route.SetDetail> { SetDetailScreen(it) }
        entry<Route.SampleHand> { SampleHandScreen(it) }
        entry<Route.Locations> { LocationsScreen() }
        entry<Route.Location> { LocationScreen(it) }
    }
    // Every tab's entries stay remembered, so their saved state (scroll, text typed) outlives
    // switching to another tab.
    val entries = Tab.entries.associateWith { t ->
        rememberDecoratedNavEntries(
            backStack = stacks.getValue(t),
            entryDecorators = listOf(rememberSaveableStateHolderNavEntryDecorator(rememberSaveableStateHolder())),
            entryProvider = provider,
        )
    }

    val current = Tab.entries[tab]
    val stack = stacks.getValue(current)
    // At the root of another tab, back goes to Decks before it leaves the app.
    BackHandler(enabled = stack.size == 1 && current != Tab.DECKS && !scanning && !counterOpen) { tab = Tab.DECKS.ordinal }

    CompositionLocalProvider(LocalSnacks provides snacks, LocalTabs provides tabs, LocalScanner provides scanner) {
        Box(Modifier.fillMaxSize().background(Lotus.bg)) {
            Scaffold(
                containerColor = Lotus.bg,
                contentWindowInsets = WindowInsets(0),
                snackbarHost = {
                    SnackbarHost(snackHost) { data ->
                        Snackbar(data, containerColor = Lotus.surface3, contentColor = Lotus.text, actionColor = Lotus.gold, shape = androidx.compose.foundation.shape.RoundedCornerShape(14.dp))
                    }
                },
                bottomBar = {
                    Column(Modifier.fillMaxWidth()) {
                        HorizontalDivider(color = Lotus.border, thickness = 0.5.dp)
                        ShortNavigationBar(containerColor = Lotus.surface, contentColor = Lotus.text2) {
                            Tab.entries.forEach { t ->
                                val selected = tab == t.ordinal
                                ShortNavigationBarItem(
                                    selected = selected,
                                    onClick = {
                                        // Tapping the tab you're on goes back to its first screen
                                        if (selected) stacks.getValue(t).let { s -> while (s.size > 1) s.removeAt(s.lastIndex) }
                                        tab = t.ordinal
                                    },
                                    icon = {
                                        BadgedBox(badge = { if (t == Tab.COLLECTION && pending > 0) Badge(containerColor = Lotus.gold, contentColor = Lotus.onGold) { Text("$pending") } }) {
                                            Icon(t.icon, t.label)
                                        }
                                    },
                                    label = { Text(t.label, fontSize = 12.sp, fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium) },
                                    colors = ShortNavigationBarItemDefaults.colors(
                                        selectedIconColor = Lotus.gold, selectedTextColor = Lotus.gold,
                                        selectedIndicatorColor = Lotus.goldSoft,
                                        unselectedIconColor = Lotus.text2, unselectedTextColor = Lotus.text2,
                                        disabledIconColor = Lotus.muted, disabledTextColor = Lotus.muted,
                                    ),
                                )
                            }
                        }
                    }
                },
            ) { padding ->
                Box(Modifier.fillMaxSize().padding(padding)) {
                    // Keyed by tab: switching tabs swaps screens at once instead of animating like a push
                    key(current) {
                        CompositionLocalProvider(LocalNav provides navs.getValue(current)) {
                            NavDisplay(
                                entries = entries.getValue(current),
                                onBack = { navs.getValue(current).back() },
                                transitionSpec = { pushSpec() },
                                popTransitionSpec = { popSpec() },
                                predictivePopTransitionSpec = { popSpec() },
                            )
                        }
                    }
                }
            }

            // The scanner covers the whole app, camera edge to edge; closing it returns to
            // whatever was showing.
            AnimatedVisibility(
                visible = scanning,
                enter = slideInVertically(tween(300, easing = Emphasized)) { it },
                exit = slideOutVertically(tween(240, easing = Emphasized)) { it },
            ) {
                CompositionLocalProvider(LocalNav provides navs.getValue(current)) {
                    ScanScreen(scan, onClose = { scanning = false })
                }
            }

            // The life counter, over everything, the same way. It reopens with the app when a
            // game was showing.
            AnimatedVisibility(
                visible = counterOpen,
                enter = slideInVertically(tween(280, easing = Emphasized)) { it },
                exit = slideOutVertically(tween(220, easing = Emphasized)) { it },
            ) {
                LifeCounterScreen(onOpenDeck = { id, name ->
                    tab = Tab.DECKS.ordinal
                    navs.getValue(Tab.DECKS).push(Route.Deck(id, name))
                })
            }
        }
    }
}
