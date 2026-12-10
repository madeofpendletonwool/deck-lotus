package com.collinpendleton.decklotus.data

/** A format a deck can be built for, as the server knows them (shared/formats.js). */
data class DeckFormat(val id: String, val label: String, val group: String, val commander: Boolean = false)

val DECK_FORMATS = listOf(
    DeckFormat("standard", "Standard", "Constructed"),
    DeckFormat("pioneer", "Pioneer", "Constructed"),
    DeckFormat("modern", "Modern", "Constructed"),
    DeckFormat("premodern", "Premodern", "Constructed"),
    DeckFormat("legacy", "Legacy", "Constructed"),
    DeckFormat("vintage", "Vintage", "Constructed"),
    DeckFormat("pauper", "Pauper", "Constructed"),
    DeckFormat("timeless", "Timeless", "Constructed"),
    DeckFormat("historic", "Historic", "Constructed"),
    DeckFormat("alchemy", "Alchemy", "Constructed"),
    DeckFormat("penny", "Penny Dreadful", "Constructed"),
    DeckFormat("oldschool", "Old School 93/94", "Constructed"),
    DeckFormat("future", "Future Standard", "Constructed"),
    DeckFormat("commander", "Commander", "Commander", commander = true),
    DeckFormat("duel", "Duel Commander", "Commander", commander = true),
    DeckFormat("paupercommander", "Pauper Commander", "Commander", commander = true),
    DeckFormat("brawl", "Brawl", "Commander", commander = true),
    DeckFormat("standardbrawl", "Standard Brawl", "Commander", commander = true),
    DeckFormat("oathbreaker", "Oathbreaker", "Commander", commander = true),
    DeckFormat("predh", "Pre-EDH", "Commander", commander = true),
    DeckFormat("canlander", "Canadian Highlander", "Highlander"),
    DeckFormat("gladiator", "Gladiator", "Highlander"),
    DeckFormat("twoheadedgiant", "Two-Headed Giant", "Multiplayer"),
    DeckFormat("limited", "Limited (Draft / Sealed)", "Limited"),
    DeckFormat("cube", "Cube", "Cube"),
)

/** The format with this id, or null for none or one the app doesn't know. */
fun deckFormat(id: String?): DeckFormat? = DECK_FORMATS.firstOrNull { it.id.equals(id, ignoreCase = true) }

/** A deck in this format has a commander. */
fun hasCommander(format: String?) = deckFormat(format)?.commander == true
