package com.collinpendleton.decklotus

import android.graphics.Color
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.collinpendleton.decklotus.ui.AppRoot
import com.collinpendleton.decklotus.ui.LotusTheme
import com.collinpendleton.decklotus.ui.isDark

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        // OpenCV and the card index load when the scanner first opens, not here: the app opens on
        // the deck list, which needs neither.
        val app = application as DeckLotusApp
        setContent {
            val mode by app.themeMode.collectAsStateWithLifecycle()
            val dark = mode.isDark()
            // Status and navigation bar icons follow the app's theme, not just the phone's
            DisposableEffect(dark) {
                val style = if (dark) SystemBarStyle.dark(Color.TRANSPARENT) else SystemBarStyle.light(Color.TRANSPARENT, Color.TRANSPARENT)
                enableEdgeToEdge(statusBarStyle = style, navigationBarStyle = style)
                onDispose {}
            }
            LotusTheme(dark) { AppRoot() }
        }
    }
}
