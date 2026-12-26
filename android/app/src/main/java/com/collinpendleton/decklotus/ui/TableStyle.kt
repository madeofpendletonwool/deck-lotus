package com.collinpendleton.decklotus.ui

import android.provider.Settings
import androidx.annotation.DrawableRes
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorMatrix
import androidx.compose.ui.graphics.Shadow
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.vectorResource
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import com.collinpendleton.decklotus.R
import com.collinpendleton.decklotus.data.CounterKind
import com.collinpendleton.decklotus.data.identityTones

/** The life counter's display face (shared with the web counter): Medium for names, SemiBold for numbers. */
val Barlow = FontFamily(
    Font(R.font.barlow_condensed_medium, FontWeight.Medium),
    Font(R.font.barlow_condensed_semibold, FontWeight.SemiBold),
)

/** Life totals: tabular figures, so a total doesn't jitter as it changes. */
val LifeDigits = TextStyle(
    fontFamily = Barlow, fontWeight = FontWeight.SemiBold, fontFeatureSettings = "tnum",
    shadow = Shadow(Color.Black.copy(alpha = 0.55f), Offset(0f, 2f), blurRadius = 14f),
)

val TableName = TextStyle(fontFamily = Barlow, fontWeight = FontWeight.Medium, shadow = Shadow(Color.Black.copy(alpha = 0.6f), blurRadius = 8f))

/** The web counter's icon set (shared/icons/table), by its file name. */
enum class TI(@param:DrawableRes val res: Int) {
    Archenemy(R.drawable.ic_table_archenemy), Art(R.drawable.ic_table_art), Blitz(R.drawable.ic_table_blitz),
    Chaos(R.drawable.ic_table_chaos), Check(R.drawable.ic_table_check), ChessClock(R.drawable.ic_table_chess_clock),
    Blessing(R.drawable.ic_table_city_blessing), BlessingOn(R.drawable.ic_table_city_blessing_filled),
    Close(R.drawable.ic_table_close), Coin(R.drawable.ic_table_coin),
    Commander(R.drawable.ic_table_commander_damage), CommanderOn(R.drawable.ic_table_commander_damage_filled),
    Tax(R.drawable.ic_table_commander_tax), Concede(R.drawable.ic_table_concede), D20(R.drawable.ic_table_d20), D6(R.drawable.ic_table_d6),
    Day(R.drawable.ic_table_day), DayOn(R.drawable.ic_table_day_filled), Deck(R.drawable.ic_table_deck), Edit(R.drawable.ic_table_edit),
    EndGame(R.drawable.ic_table_end_game), Energy(R.drawable.ic_table_energy), Experience(R.drawable.ic_table_experience),
    FirstPlayer(R.drawable.ic_table_first_player), History(R.drawable.ic_table_history),
    Initiative(R.drawable.ic_table_initiative), InitiativeOn(R.drawable.ic_table_initiative_filled),
    Ko(R.drawable.ic_table_ko), Life(R.drawable.ic_table_life), LifeOn(R.drawable.ic_table_life_filled), Log(R.drawable.ic_table_log),
    Menu(R.drawable.ic_table_menu), Minus(R.drawable.ic_table_minus), Monarch(R.drawable.ic_table_monarch), MonarchOn(R.drawable.ic_table_monarch_filled),
    Night(R.drawable.ic_table_night), NightOn(R.drawable.ic_table_night_filled), Partner(R.drawable.ic_table_partner), Pause(R.drawable.ic_table_pause),
    PlanarDie(R.drawable.ic_table_planar_die), Planechase(R.drawable.ic_table_planechase), Planeswalk(R.drawable.ic_table_planeswalk),
    Play(R.drawable.ic_table_play), Players(R.drawable.ic_table_players), Plus(R.drawable.ic_table_plus),
    Poison(R.drawable.ic_table_poison), PoisonOn(R.drawable.ic_table_poison_filled), Rad(R.drawable.ic_table_rad), Random(R.drawable.ic_table_random),
    Redo(R.drawable.ic_table_redo), Ring(R.drawable.ic_table_ring), RingOn(R.drawable.ic_table_ring_filled), Scheme(R.drawable.ic_table_scheme),
    Settings(R.drawable.ic_table_settings), Stats(R.drawable.ic_table_stats), Storm(R.drawable.ic_table_storm), Swap(R.drawable.ic_table_swap_seats),
    Team(R.drawable.ic_table_team), Timer(R.drawable.ic_table_timer), Trophy(R.drawable.ic_table_trophy), Undo(R.drawable.ic_table_undo),
    ;

    val vector: ImageVector @Composable get() = ImageVector.vectorResource(res)
}

@Composable
fun TableIcon(icon: TI, contentDescription: String?, tint: Color, modifier: Modifier = Modifier) =
    Icon(icon.vector, contentDescription, modifier, tint)

fun CounterKind.icon(): TI = when (this) {
    CounterKind.POISON -> TI.Poison
    CounterKind.ENERGY -> TI.Energy
    CounterKind.EXPERIENCE -> TI.Experience
    CounterKind.RAD -> TI.Rad
    CounterKind.TAX, CounterKind.TAX2 -> TI.Tax
    CounterKind.STORM -> TI.Storm
}

/** A panel's tones with no art: its deck's identity tones (the web's identityTones). */
fun toneColors(colors: String): List<Color> = identityTones(colors).map { Color(it) }

/** The background for a panel with no art: its identity tones blended corner to corner. */
fun toneBrush(colors: String): Brush {
    val tones = toneColors(colors)
    return if (tones.size == 1) {
        val c = tones[0]
        Brush.linearGradient(listOf(lerpColor(c, Color.White, 0.08f), c, lerpColor(c, Color.Black, 0.45f)))
    } else {
        Brush.linearGradient(tones.map { lerpColor(it, Color.Black, 0.12f) })
    }
}

/** The accent for a player's rings and glows: the brightest of their tones, lifted a little. */
fun accentFor(colors: String): Color = toneColors(colors).maxBy { it.red + it.green + it.blue }.let { lerpColor(it, Color.White, 0.35f) }

fun lerpColor(a: Color, b: Color, t: Float) = androidx.compose.ui.graphics.lerp(a, b, t)

val Desaturate = ColorMatrix().apply { setToSaturation(0f) }

val DamageRed = Color(0xFFFF4D4D)
val HealGreen = Color(0xFF4DFF9A)

/** The phone's "remove animations" setting: motion is cut to the essentials. */
@Composable
fun reducedMotion(): Boolean {
    val context = LocalContext.current
    return remember { Settings.Global.getFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f }
}
