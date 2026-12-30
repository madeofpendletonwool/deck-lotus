package com.collinpendleton.decklotus.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.navigation3.runtime.NavBackStack
import androidx.navigation3.runtime.NavKey
import kotlinx.serialization.Serializable

/** The screens. Each tab has its own back stack of these, starting at the tab's root. */
@Serializable
sealed interface Route : NavKey {
    @Serializable data object Collection : Route
    @Serializable data object Decks : Route
    @Serializable data object Shop : Route
    @Serializable data object Account : Route

    /**
     * A card, by [id], or by [name] when that's all that's known (related cards). [printingId]
     * shows that printing first. [nonce] keeps two visits to the same card in one stack apart.
     */
    @Serializable
    data class Card(
        val id: Int = 0,
        val name: String = "",
        val printingId: Int = 0,
        val nonce: Long = System.nanoTime(),
    ) : Route

    @Serializable
    data class Deck(val id: Int, val name: String, val nonce: Long = System.nanoTime()) : Route

    /** A new deck ([deckId] 0, a cube when [cube]), or an existing one's name, format and description. */
    @Serializable
    data class DeckForm(val deckId: Int = 0, val cube: Boolean = false, val nonce: Long = System.nanoTime()) : Route

    /** Find cards and add them to a deck. */
    @Serializable
    data class AddCards(val deckId: Int, val deckName: String, val board: String = "mainboard", val nonce: Long = System.nanoTime()) : Route

    /** Paste a list, or a link to one, into a deck. */
    @Serializable
    data class AddList(val deckId: Int, val deckName: String, val nonce: Long = System.nanoTime()) : Route

    /** Find any card, not just ones you own. */
    @Serializable
    data class CardSearch(val nonce: Long = System.nanoTime()) : Route

    /** Where to find each copy a deck holds, ticked off as you pull them. */
    @Serializable
    data class PullList(val deckId: Int, val deckName: String, val nonce: Long = System.nanoTime()) : Route

    /** How much of each set you own. */
    @Serializable
    data class Sets(val nonce: Long = System.nanoTime()) : Route

    /** One set, card by card. */
    @Serializable
    data class SetDetail(val code: String, val name: String, val nonce: Long = System.nanoTime()) : Route

    /** Opening hands drawn from a deck. */
    @Serializable
    data class SampleHand(val deckId: Int, val deckName: String, val nonce: Long = System.nanoTime()) : Route

    /** Binders, boxes and deck boxes. */
    @Serializable
    data class Locations(val nonce: Long = System.nanoTime()) : Route

    /** What's in one location; [id] 0 for copies not put away anywhere. */
    @Serializable
    data class Location(val id: Int, val name: String, val nonce: Long = System.nanoTime()) : Route
}

/** Moves around within the current tab. */
class Nav(private val stack: NavBackStack<NavKey>) {
    fun push(route: Route) {
        stack.add(route)
    }

    fun back() {
        if (stack.size > 1) stack.removeAt(stack.lastIndex)
    }

    /** Swaps the current screen for [route], so back skips it (a finished form, say). */
    fun replace(route: Route) {
        if (stack.size > 1) stack.removeAt(stack.lastIndex)
        stack.add(route)
    }

    /** [name] is only for the title while the card loads. */
    fun openCard(id: Int, printingId: Int = 0, name: String = "") = push(Route.Card(id = id, name = name, printingId = printingId))
    fun openCardNamed(name: String) = push(Route.Card(name = name))
    fun openDeck(id: Int, name: String) = push(Route.Deck(id, name))
}

val LocalNav = staticCompositionLocalOf<Nav> { error("No Nav provided") }

/** The [Nav] of the tab this screen is in. */
val nav: Nav
    @Composable get() = LocalNav.current

/** Switches to the tab whose first screen is [root], at that screen. */
fun interface Tabs {
    fun show(root: Route)
}

val LocalTabs = staticCompositionLocalOf<Tabs> { error("No Tabs provided") }

/** Opens the card scanner over the whole app. */
fun interface Scanner {
    fun open()
}

val LocalScanner = staticCompositionLocalOf<Scanner> { error("No Scanner provided") }
