package com.collinpendleton.decklotus.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.Badge
import androidx.compose.material3.BadgedBox
import androidx.compose.material3.Icon
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.Scaffold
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
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.navigation3.runtime.NavBackStack
import androidx.navigation3.runtime.NavEntry
import androidx.navigation3.runtime.NavKey
import androidx.navigation3.runtime.entryProvider
import androidx.navigation3.runtime.rememberDecoratedNavEntries
import androidx.navigation3.runtime.rememberNavBackStack
import androidx.navigation3.runtime.rememberSaveableStateHolderNavEntryDecorator
import androidx.navigation3.ui.NavDisplay
import com.collinpendleton.decklotus.AppViewModel
import com.collinpendleton.decklotus.CollectionViewModel
import com.collinpendleton.decklotus.DeckLotusApp
import com.collinpendleton.decklotus.ScanViewModel
import com.collinpendleton.decklotus.UploadState
import com.collinpendleton.decklotus.data.Account
import com.collinpendleton.decklotus.data.Change

private enum class Tab(val label: String, val icon: ImageVector, val root: Route) {
    SCAN("Scan", LotusIcons.Scan, Route.Scan),
    COLLECTION("Collection", LotusIcons.Collection, Route.Collection),
    DECKS("Decks", LotusIcons.Decks, Route.Decks),
    SHOP("Shop", LotusIcons.Shop, Route.Shop),
    ACCOUNT("Account", LotusIcons.Account, Route.Account),
}

@Composable
fun AppRoot(app: AppViewModel = viewModel()) {
    val account by app.account.collectAsStateWithLifecycle()
    val login by app.login.collectAsStateWithLifecycle()
    val signedIn = account
    if (signedIn == null) {
        LoginScreen(login, app.lastServer, app.lastUsername, app.lastAllowSelfSigned, app::signIn)
    } else {
        MainShell(signedIn, onSignOut = app::signOut)
    }
}

/** The app's stores, for screens that read from them directly. */
@Composable
fun appDeps(): DeckLotusApp = LocalContext.current.applicationContext as DeckLotusApp

@Composable
private fun MainShell(account: Account, onSignOut: () -> Unit) {
    val deps = appDeps()
    // Activity-scoped, so the camera pipeline, scan list and collection survive tab switches.
    val scan: ScanViewModel = viewModel()
    val collection: CollectionViewModel = viewModel()
    var tab by rememberSaveable { mutableIntStateOf(Tab.SCAN.ordinal) }
    val pending by scan.pendingCount.collectAsStateWithLifecycle()
    val upload by scan.upload.collectAsStateWithLifecycle()
    val index by scan.indexStatus.collectAsStateWithLifecycle()

    // Signing back in finishes uploads that stalled on an expired session.
    LaunchedEffect(account.username, account.serverUrl) { if (pending > 0) scan.retryUploads() }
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

    val snackHost = remember { SnackbarHostState() }
    val snackScope = rememberCoroutineScope()
    val snacks = remember { Snacks(snackHost, snackScope) }

    val provider: (NavKey) -> NavEntry<NavKey> = entryProvider {
        entry<Route.Scan> { ScanScreen(scan) }
        entry<Route.Collection> { CollectionScreen(collection, collectionGrid, collectionList) }
        entry<Route.Decks> { DecksScreen(decksList) }
        entry<Route.Shop> { ShopScreen(shopList) }
        entry<Route.Account> { AccountScreen(account, index, pending, onSignOut) }
        entry<Route.Card> { CardScreen(it) }
        entry<Route.Deck> { DeckScreen(it) }
        entry<Route.CardSearch> { CardSearchScreen() }
        entry<Route.DeckForm> { DeckFormScreen(it) }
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
    // At the root of another tab, back goes to Scan before it leaves the app.
    BackHandler(enabled = stack.size == 1 && current != Tab.SCAN) { tab = Tab.SCAN.ordinal }

    Scaffold(
        containerColor = Lotus.bg,
        contentWindowInsets = WindowInsets(0),
        snackbarHost = {
            SnackbarHost(snackHost) { data ->
                Snackbar(data, containerColor = Lotus.surface2, contentColor = Lotus.text, actionColor = Lotus.gold)
            }
        },
        bottomBar = {
            NavigationBar(containerColor = Lotus.surface) {
                Tab.entries.forEach { t ->
                    NavigationBarItem(
                        selected = tab == t.ordinal,
                        onClick = {
                            // Tapping the tab you're on goes back to its first screen
                            if (tab == t.ordinal) stacks.getValue(t).let { s -> while (s.size > 1) s.removeAt(s.lastIndex) }
                            tab = t.ordinal
                        },
                        icon = {
                            BadgedBox(badge = { if (t == Tab.ACCOUNT && pending > 0) Badge { Text("$pending") } }) {
                                Icon(t.icon, t.label)
                            }
                        },
                        label = { Text(t.label) },
                        colors = NavigationBarItemDefaults.colors(
                            selectedIconColor = Lotus.gold, selectedTextColor = Lotus.gold,
                            indicatorColor = Lotus.goldSoft,
                            unselectedIconColor = Lotus.text2, unselectedTextColor = Lotus.text2,
                        ),
                    )
                }
            }
        },
    ) { padding ->
        Box(Modifier.fillMaxSize().padding(padding)) {
            // Keyed by tab: switching tabs swaps screens outright instead of animating like a push
            key(current) {
                CompositionLocalProvider(LocalNav provides navs.getValue(current), LocalSnacks provides snacks, LocalTabs provides tabs) {
                    NavDisplay(
                        entries = entries.getValue(current),
                        onBack = { navs.getValue(current).back() },
                    )
                }
            }
        }
    }
}
