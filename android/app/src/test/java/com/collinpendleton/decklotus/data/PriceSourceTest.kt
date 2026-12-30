package com.collinpendleton.decklotus.data

import org.junit.Assert.assertEquals
import org.junit.Test

class PriceSourceTest {
    @Test
    fun unknownOrMissingSourcesAreDollars() {
        assertEquals("EUR", PriceSource.of("cardmarket").currency)
        assertEquals(PriceSource.MARKET, PriceSource.of(null))
        assertEquals(PriceSource.MARKET, PriceSource.of("something-newer"))
    }

    @Test
    fun moneyIsShownInItsOwnCurrency() {
        assertEquals("\$1,234.50", formatMoney(1234.5, "USD"))
        assertEquals("€1,234.50", formatMoney(1234.5, "EUR"))
        assertEquals("€235", formatMoney(234.6, "EUR", whole = true))
        assertEquals("€", currencySymbol("EUR"))
        assertEquals("\$", currencySymbol("USD"))
    }
}
