package com.collinpendleton.decklotus.ui

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/** The app's colours: the web app's Lotus theme (dark) and Daylight theme (light). */
@Immutable
data class LotusColors(
    val dark: Boolean,
    val bg: Color,
    val surface: Color,
    val surface2: Color,
    val surface3: Color,
    val border: Color,
    val borderStrong: Color,
    val text: Color,
    val text2: Color,
    val muted: Color,
    val gold: Color,
    val goldSoft: Color,
    val onGold: Color,
    val success: Color,
    val danger: Color,
    val foil: Color,
)

val DarkLotus = LotusColors(
    dark = true,
    bg = Color(0xFF0C0D11),
    surface = Color(0xFF15171D),
    surface2 = Color(0xFF1D2028),
    surface3 = Color(0xFF272B35),
    border = Color(0xFF262A33),
    borderStrong = Color(0xFF3A3F4B),
    text = Color(0xFFECEEF2),
    text2 = Color(0xFFA7ADB9),
    muted = Color(0xFF7B818E),
    gold = Color(0xFFE4A43F),
    goldSoft = Color(0x29E4A43F),
    onGold = Color(0xFF1B1405),
    success = Color(0xFF34B27B),
    danger = Color(0xFFE5534B),
    foil = Color(0xFF9B8CFF),
)

val LightLotus = LotusColors(
    dark = false,
    bg = Color(0xFFF4F5F7),
    surface = Color(0xFFFFFFFF),
    surface2 = Color(0xFFECEEF2),
    surface3 = Color(0xFFE2E5EA),
    border = Color(0xFFE1E4E9),
    borderStrong = Color(0xFFC7CCD4),
    text = Color(0xFF16181D),
    text2 = Color(0xFF4B5260),
    muted = Color(0xFF6B7280),
    gold = Color(0xFFB7791F),
    goldSoft = Color(0x24B7791F),
    onGold = Color(0xFFFFFFFF),
    success = Color(0xFF1F9D63),
    danger = Color(0xFFD0372F),
    foil = Color(0xFF7B6CE0),
)

val LocalLotusColors = staticCompositionLocalOf { DarkLotus }

/** Shorthand for the current theme's colours. */
object Lotus {
    val bg: Color @Composable @ReadOnlyComposable get() = LocalLotusColors.current.bg
    val surface: Color @Composable @ReadOnlyComposable get() = LocalLotusColors.current.surface
    val surface2: Color @Composable @ReadOnlyComposable get() = LocalLotusColors.current.surface2
    val surface3: Color @Composable @ReadOnlyComposable get() = LocalLotusColors.current.surface3
    val border: Color @Composable @ReadOnlyComposable get() = LocalLotusColors.current.border
    val borderStrong: Color @Composable @ReadOnlyComposable get() = LocalLotusColors.current.borderStrong
    val text: Color @Composable @ReadOnlyComposable get() = LocalLotusColors.current.text
    val text2: Color @Composable @ReadOnlyComposable get() = LocalLotusColors.current.text2
    val muted: Color @Composable @ReadOnlyComposable get() = LocalLotusColors.current.muted
    val gold: Color @Composable @ReadOnlyComposable get() = LocalLotusColors.current.gold
    val goldSoft: Color @Composable @ReadOnlyComposable get() = LocalLotusColors.current.goldSoft
    val onGold: Color @Composable @ReadOnlyComposable get() = LocalLotusColors.current.onGold
    val success: Color @Composable @ReadOnlyComposable get() = LocalLotusColors.current.success
    val danger: Color @Composable @ReadOnlyComposable get() = LocalLotusColors.current.danger
    val foil: Color @Composable @ReadOnlyComposable get() = LocalLotusColors.current.foil
    val isDark: Boolean @Composable @ReadOnlyComposable get() = LocalLotusColors.current.dark
}

/** Dark, light, or whatever the phone is set to. */
enum class ThemeMode(val label: String) { SYSTEM("Match the phone"), DARK("Dark"), LIGHT("Light") }

@Composable
fun ThemeMode.isDark(): Boolean = when (this) {
    ThemeMode.SYSTEM -> isSystemInDarkTheme()
    ThemeMode.DARK -> true
    ThemeMode.LIGHT -> false
}

private fun scheme(c: LotusColors) = if (c.dark) {
    darkColorScheme(
        primary = c.gold, onPrimary = c.onGold,
        primaryContainer = Color(0xFF3A2C14), onPrimaryContainer = Color(0xFFF0BF72),
        secondary = Color(0xFFF0BF72), onSecondary = c.onGold,
        secondaryContainer = Color(0xFF332818), onSecondaryContainer = Color(0xFFF0BF72),
        tertiary = c.foil, onTertiary = Color.Black,
        background = c.bg, onBackground = c.text,
        surface = c.bg, onSurface = c.text,
        surfaceVariant = c.surface2, onSurfaceVariant = c.text2,
        surfaceTint = Color.Transparent,
        surfaceDim = c.bg, surfaceBright = c.surface3,
        surfaceContainerLowest = Color(0xFF08090C), surfaceContainerLow = c.surface,
        surfaceContainer = c.surface, surfaceContainerHigh = c.surface2, surfaceContainerHighest = c.surface3,
        inverseSurface = c.text, inverseOnSurface = c.surface, inversePrimary = Color(0xFFB7791F),
        outline = c.borderStrong, outlineVariant = c.border,
        error = c.danger, onError = Color.White,
        scrim = Color.Black,
    )
} else {
    lightColorScheme(
        primary = c.gold, onPrimary = c.onGold,
        primaryContainer = Color(0xFFFBE9C9), onPrimaryContainer = Color(0xFF5C3B08),
        secondary = Color(0xFF8A5A12), onSecondary = Color.White,
        secondaryContainer = Color(0xFFF8E6C6), onSecondaryContainer = Color(0xFF5C3B08),
        tertiary = c.foil, onTertiary = Color.White,
        background = c.bg, onBackground = c.text,
        surface = c.bg, onSurface = c.text,
        surfaceVariant = c.surface2, onSurfaceVariant = c.text2,
        surfaceTint = Color.Transparent,
        surfaceDim = c.surface3, surfaceBright = c.surface,
        surfaceContainerLowest = Color.White, surfaceContainerLow = c.surface,
        surfaceContainer = c.surface, surfaceContainerHigh = c.surface, surfaceContainerHighest = c.surface2,
        inverseSurface = Color(0xFF23262D), inverseOnSurface = Color(0xFFF1F2F4), inversePrimary = Color(0xFFE4A43F),
        outline = c.borderStrong, outlineVariant = c.border,
        error = c.danger, onError = Color.White,
        scrim = Color.Black,
    )
}

private val base = Typography()

/** Material's type scale, a little tighter and bolder in the titles. */
private val LotusType = Typography(
    displaySmall = base.displaySmall.copy(fontWeight = FontWeight.SemiBold, letterSpacing = (-0.5).sp),
    headlineLarge = base.headlineLarge.copy(fontWeight = FontWeight.SemiBold, letterSpacing = (-0.5).sp),
    headlineMedium = base.headlineMedium.copy(fontWeight = FontWeight.SemiBold, letterSpacing = (-0.4).sp),
    headlineSmall = base.headlineSmall.copy(fontWeight = FontWeight.SemiBold, letterSpacing = (-0.3).sp),
    titleLarge = base.titleLarge.copy(fontWeight = FontWeight.SemiBold, letterSpacing = (-0.2).sp),
    titleMedium = base.titleMedium.copy(fontWeight = FontWeight.SemiBold),
    titleSmall = base.titleSmall.copy(fontWeight = FontWeight.SemiBold),
    labelLarge = base.labelLarge.copy(fontWeight = FontWeight.SemiBold),
    bodyLarge = base.bodyLarge,
    bodyMedium = base.bodyMedium,
    bodySmall = base.bodySmall,
    labelMedium = base.labelMedium,
    labelSmall = base.labelSmall,
    displayLarge = base.displayLarge,
    displayMedium = base.displayMedium,
)

private val LotusShapes = Shapes(
    extraSmall = RoundedCornerShape(12.dp),
    small = RoundedCornerShape(14.dp),
    medium = RoundedCornerShape(14.dp),
    large = RoundedCornerShape(20.dp),
    extraLarge = RoundedCornerShape(28.dp),
)

@Composable
fun LotusTheme(dark: Boolean = true, content: @Composable () -> Unit) {
    val colors = if (dark) DarkLotus else LightLotus
    CompositionLocalProvider(LocalLotusColors provides colors) {
        MaterialTheme(colorScheme = scheme(colors), typography = LotusType, shapes = LotusShapes, content = content)
    }
}

/** A small caps-like label style for section headers. */
val SectionLabelStyle = TextStyle(fontSize = 13.sp, fontWeight = FontWeight.SemiBold, letterSpacing = 0.2.sp)
