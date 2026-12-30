package com.collinpendleton.decklotus.data

import java.text.NumberFormat
import java.util.Currency
import java.util.Locale

/**
 * Where the account's prices come from, set on the website (Settings → Prices). Every request names
 * it and every price is shown in its currency, so the number and the symbol belong together. The
 * ids match the server's shared/priceSources.js.
 */
data class PriceSource(val id: String, val currency: String) {
    companion object {
        val MARKET = PriceSource("market", "USD")
        private val ALL = listOf(
            MARKET, PriceSource("tcgplayer", "USD"), PriceSource("cardkingdom", "USD"),
            PriceSource("manapool", "USD"), PriceSource("cardmarket", "EUR"),
        )

        /** The source for an id. A server from before price sources sends none, and has dollars. */
        fun of(id: String?): PriceSource = ALL.firstOrNull { it.id == id } ?: MARKET

        /** The signed-in account's, kept up to date by [AuthStore]. */
        @Volatile var current: PriceSource = MARKET
    }
}

/** "$1,234.50" or "€1,234.50"; [whole] leaves out the cents. */
fun formatMoney(v: Double, currency: String, whole: Boolean = false): String =
    NumberFormat.getCurrencyInstance(Locale.US).apply {
        this.currency = Currency.getInstance(currency)
        if (whole) maximumFractionDigits = 0
    }.format(v)

fun currencySymbol(currency: String): String = Currency.getInstance(currency).getSymbol(Locale.US)
