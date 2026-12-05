package com.collinpendleton.decklotus.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.InlineTextContent
import androidx.compose.foundation.text.appendInlineContent
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.material3.SnackbarDuration
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.SnackbarResult
import com.collinpendleton.decklotus.data.deckFormat
import com.collinpendleton.decklotus.data.savedLabel
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.Placeholder
import androidx.compose.ui.text.PlaceholderVerticalAlign
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import coil3.compose.AsyncImage
import java.text.NumberFormat
import java.util.Locale

val money: NumberFormat = NumberFormat.getCurrencyInstance(Locale.US)
private val wholeMoney: NumberFormat = NumberFormat.getCurrencyInstance(Locale.US).apply { maximumFractionDigits = 0 }

/** Cents for small amounts, whole dollars once they stop mattering. */
fun shortMoney(v: Double): String = if (v >= 100) wholeMoney.format(v) else money.format(v)

const val CARD_ASPECT = 0.716f

/** "paupercommander" → "Pauper Commander"; null for no format. */
fun formatLabel(f: String?) = f?.takeIf { it.isNotBlank() }?.let { deckFormat(it)?.label ?: it.replaceFirstChar { c -> c.uppercase() } }

/**
 * Short messages along the bottom of the app, above the tabs. They outlive the screen that
 * showed them, so "Undo" still works after going back.
 */
class Snacks(private val host: SnackbarHostState, private val scope: CoroutineScope) {
    fun show(message: String, action: String? = null, long: Boolean = false, onAction: () -> Unit = {}) {
        scope.launch {
            // The newest message replaces the one showing
            host.currentSnackbarData?.dismiss()
            val r = host.showSnackbar(message, action, withDismissAction = false, duration = if (long) SnackbarDuration.Long else SnackbarDuration.Short)
            if (r == SnackbarResult.ActionPerformed) onAction()
        }
    }
}

val LocalSnacks = staticCompositionLocalOf<Snacks> { error("No Snacks provided") }

/** A card image with its name drawn underneath, so a missing or slow image still says what it is. */
@Composable
fun CardImage(url: String?, name: String, modifier: Modifier, nameSize: Int = 11, corner: Int = 6) {
    Box(modifier.clip(RoundedCornerShape(corner.dp)).background(Lotus.surface2), Alignment.Center) {
        Text(name, color = Lotus.muted, fontSize = nameSize.sp, textAlign = TextAlign.Center, maxLines = 4, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(6.dp))
        AsyncImage(model = url, contentDescription = name.ifEmpty { null }, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
    }
}

@Composable
fun FinishTag(finish: String, modifier: Modifier = Modifier.padding(start = 6.dp)) {
    if (finish == "nonfoil") return
    Text(
        if (finish == "etched") "ETCHED" else "FOIL", fontSize = 10.sp, fontWeight = FontWeight.Bold, color = Color.Black,
        modifier = modifier.clip(RoundedCornerShape(5.dp)).background(Lotus.foil).padding(horizontal = 6.dp, vertical = 2.dp),
    )
}

/** − value +, where − at 1 becomes ✕ (remove). Without [removable], it stays within [min]..[max]. */
@Composable
fun Stepper(value: Int, onChange: (Int) -> Unit, removable: Boolean = true, min: Int = 1, max: Int = Int.MAX_VALUE) {
    Row(
        Modifier.clip(RoundedCornerShape(8.dp)).border(1.dp, Lotus.border, RoundedCornerShape(8.dp)),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        val removes = removable && value <= 1
        val canLower = removes || value > min
        Text(
            if (removes) "✕" else "−", color = if (removes) Lotus.danger else if (canLower) Lotus.text else Lotus.muted, fontSize = 18.sp,
            modifier = Modifier.clickable(enabled = canLower) { onChange(value - 1) }.padding(horizontal = 14.dp, vertical = 6.dp),
        )
        Text("$value", color = Lotus.text, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(horizontal = 4.dp))
        Text(
            "+", color = if (value < max) Lotus.text else Lotus.muted, fontSize = 18.sp,
            modifier = Modifier.clickable(enabled = value < max) { onChange(value + 1) }.padding(horizontal = 14.dp, vertical = 6.dp),
        )
    }
}

/** A pushed screen's header: back arrow, title, optional subtitle and actions. */
@Composable
fun TopBar(title: String, subtitle: String? = null, onBack: (() -> Unit)?, actions: @Composable () -> Unit = {}) {
    Row(
        Modifier.fillMaxWidth().statusBarsPadding().padding(start = if (onBack == null) 16.dp else 0.dp, end = 4.dp, top = 4.dp, bottom = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (onBack != null) IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back", tint = Lotus.text) }
        Column(Modifier.weight(1f)) {
            Text(title, color = Lotus.text, fontSize = 20.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
            subtitle?.let { Text(it, color = Lotus.muted, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis) }
        }
        actions()
    }
}

@Composable
fun SectionHeader(title: String, modifier: Modifier = Modifier, hint: String? = null) {
    Row(modifier.padding(top = 20.dp, bottom = 6.dp), verticalAlignment = Alignment.Bottom) {
        Text(title, color = Lotus.text2, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
        hint?.let { Text(it, color = Lotus.muted, fontSize = 12.sp, modifier = Modifier.padding(start = 8.dp)) }
    }
}

@Composable
fun Loading(modifier: Modifier = Modifier.fillMaxSize()) {
    Box(modifier, Alignment.Center) { CircularProgressIndicator() }
}

@Composable
fun ErrorRetry(message: String, onRetry: () -> Unit, modifier: Modifier = Modifier.fillMaxSize()) {
    Column(modifier.padding(32.dp), verticalArrangement = Arrangement.Center, horizontalAlignment = Alignment.CenterHorizontally) {
        Text(message, color = Lotus.danger, fontSize = 14.sp, textAlign = TextAlign.Center)
        TextButton(onClick = onRetry) { Text("Retry") }
    }
}

private val SYMBOL = Regex("""\{([^}]+)\}""")

/**
 * Rules text with its mana and tap symbols drawn as pips, and reminder text (in parentheses)
 * in italics, as on the card.
 */
@Composable
fun RulesText(text: String, modifier: Modifier = Modifier, color: Color = Lotus.text, fontSize: TextUnit = 15.sp) {
    val (annotated, symbols) = remember(text) {
        val found = LinkedHashSet<String>()
        val s = buildAnnotatedString {
            var italic = 0
            var i = 0
            while (i < text.length) {
                val m = SYMBOL.find(text, i)?.takeIf { it.range.first == i }
                if (m != null) {
                    val sym = m.groupValues[1]
                    found += sym
                    appendInlineContent("sym:$sym", "{$sym}")
                    i = m.range.last + 1
                    continue
                }
                val ch = text[i]
                if (ch == '(') italic++
                if (italic > 0) withStyle(SpanStyle(fontStyle = FontStyle.Italic, color = Lotus.text2)) { append(ch) } else append(ch)
                if (ch == ')' && italic > 0) italic--
                i++
            }
        }
        s to found.toList()
    }
    val inline = remember(symbols) {
        symbols.associate { sym ->
            "sym:$sym" to InlineTextContent(Placeholder(1.05.em, 1.05.em, PlaceholderVerticalAlign.TextCenter)) {
                Box(Modifier.fillMaxSize(), Alignment.Center) { ManaPip(sym, pip = (fontSize.value * 0.95).toInt()) }
            }
        }
    }
    Text(annotated, inlineContent = inline, color = color, fontSize = fontSize, lineHeight = fontSize * 1.4, modifier = modifier)
}

/** Shown over a saved copy: when it was saved, and a way to try the server again. */
@Composable
fun OfflineNote(savedAt: Long, onRetry: () -> Unit, modifier: Modifier = Modifier, extra: String? = null) {
    Row(
        modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp).clip(RoundedCornerShape(8.dp))
            .background(Lotus.surface2).padding(start = 12.dp, end = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f).padding(vertical = 8.dp)) {
            Text(
                "Offline. Showing the copy saved ${savedLabel(savedAt, System.currentTimeMillis())}.",
                color = Lotus.text2, fontSize = 13.sp,
            )
            extra?.let { Text(it, color = Lotus.muted, fontSize = 12.sp) }
        }
        TextButton(onClick = onRetry) { Text("Retry") }
    }
}
