package com.collinpendleton.decklotus.ui

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.InlineTextContent
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.appendInlineContent
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Clear
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarDuration
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.SnackbarResult
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.TopAppBarScrollBehavior
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.layout
import androidx.compose.ui.text.Placeholder
import androidx.compose.ui.text.PlaceholderVerticalAlign
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import coil3.compose.AsyncImage
import com.collinpendleton.decklotus.data.PriceSource
import com.collinpendleton.decklotus.data.deckFormat
import com.collinpendleton.decklotus.data.formatMoney
import com.collinpendleton.decklotus.data.savedLabel
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

/** Formats prices in the currency of the account's price source ([PriceSource.current]). */
object money {
    fun format(v: Double): String = formatMoney(v, PriceSource.current.currency)
}

/** Cents for small amounts, whole units once they stop mattering. */
fun shortMoney(v: Double): String = formatMoney(v, PriceSource.current.currency, whole = v >= 100)

const val CARD_ASPECT = 0.716f

/** "paupercommander" → "Pauper Commander"; null for no format. */
fun formatLabel(f: String?) = f?.takeIf { it.isNotBlank() }?.let { deckFormat(it)?.label ?: it.replaceFirstChar { c -> c.uppercase() } }

/**
 * Scryfall serves every card image in several sizes. Lists only need the small one (146 px wide,
 * about a sixth of the bytes of "normal"), which loads far quicker on a phone connection.
 */
fun smallImage(url: String?): String? = url?.replace("/normal/", "/small/")

/** The card's art alone, cropped from the frame, for banners. */
fun artCrop(url: String?): String? = url?.takeIf { "/normal/" in it }?.replace("/normal/", "/art_crop/")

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

// ---------------------------------------------------------------------------------------------
// Screen frame
// ---------------------------------------------------------------------------------------------

/**
 * A screen with its top bar. Top-level and list screens get a large title that shrinks into the
 * bar as the content scrolls; [large] false keeps a compact bar (detail pages, forms).
 * [content] fills the space under the bar; anything scrollable in it drives the collapse.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun LotusScaffold(
    title: String,
    subtitle: String? = null,
    onBack: (() -> Unit)? = null,
    large: Boolean = onBack == null,
    /** Art shown behind the large title, fading as it collapses. */
    backdrop: String? = null,
    actions: @Composable RowScope.() -> Unit = {},
    floatingActionButton: @Composable () -> Unit = {},
    bottomBar: @Composable () -> Unit = {},
    content: @Composable ColumnScope.() -> Unit,
) {
    val behavior = if (large) TopAppBarDefaults.exitUntilCollapsedScrollBehavior() else TopAppBarDefaults.pinnedScrollBehavior()
    Scaffold(
        modifier = Modifier.nestedScroll(behavior.nestedScrollConnection),
        containerColor = Lotus.bg,
        contentWindowInsets = WindowInsets(0),
        topBar = { LotusTopBar(title, subtitle, onBack, large, behavior, actions, backdrop) },
        floatingActionButton = floatingActionButton,
        bottomBar = bottomBar,
    ) { padding ->
        Column(Modifier.fillMaxSize().padding(padding), content = content)
    }
}

/**
 * The top bar: back arrow, title and actions in a 64 dp row; with [large], a big title and
 * subtitle under it that scroll away into the row's title. It takes on a surface tint once
 * content has scrolled under it. A [backdrop] image sits behind the large title.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun LotusTopBar(
    title: String,
    subtitle: String?,
    onBack: (() -> Unit)?,
    large: Boolean,
    behavior: TopAppBarScrollBehavior?,
    actions: @Composable RowScope.() -> Unit = {},
    backdrop: String? = null,
) {
    val state = behavior?.state
    val collapsed = if (large) state?.collapsedFraction ?: 0f else 1f
    val scrolled = (state?.overlappedFraction ?: 0f) > 0.01f || (large && collapsed > 0.98f)
    val bg by animateColorAsState(if (scrolled) Lotus.surface else Lotus.bg, tween(160), label = "bar")
    val art = backdrop != null && large
    Box(Modifier.fillMaxWidth().background(bg)) {
        if (art) {
            Box(Modifier.matchParentSize().graphicsLayer { alpha = 1f - collapsed }) {
                AsyncImage(model = backdrop, contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
                Box(Modifier.fillMaxSize().background(Brush.verticalGradient(0f to Lotus.bg.copy(alpha = 0.55f), 0.45f to Lotus.bg.copy(alpha = 0.35f), 1f to Lotus.bg)))
            }
        }
        Column(Modifier.fillMaxWidth().statusBarsPadding()) {
            // A tab's own page has no back arrow, so its top row can be shorter
            Row(Modifier.fillMaxWidth().height(if (large && onBack == null) 52.dp else 64.dp).padding(start = if (onBack == null) 16.dp else 4.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                if (onBack != null) IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back", tint = Lotus.text) }
                Column(Modifier.weight(1f).padding(start = if (onBack == null) 0.dp else 4.dp).graphicsLayer { alpha = if (large) ((collapsed - 0.5f) * 2f).coerceIn(0f, 1f) else 1f }) {
                    Text(title, color = Lotus.text, fontSize = 20.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis, letterSpacing = (-0.2).sp)
                    if (!large) subtitle?.let { Text(it, color = Lotus.muted, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis) }
                }
                Row(verticalAlignment = Alignment.CenterVertically, content = actions)
            }
            if (large) {
                Column(
                    Modifier.fillMaxWidth().clipToBounds()
                        .layout { measurable, constraints ->
                            val p = measurable.measure(constraints)
                            // The bar can scroll away exactly this much
                            state?.let { if (it.heightOffsetLimit != -p.height.toFloat()) it.heightOffsetLimit = -p.height.toFloat() }
                            val h = (p.height + (state?.heightOffset ?: 0f)).toInt().coerceIn(0, p.height)
                            layout(p.width, h) { p.place(0, h - p.height) }
                        }
                        .graphicsLayer { alpha = 1f - (collapsed * 1.6f).coerceAtMost(1f) }
                        .padding(start = 20.dp, end = 20.dp, top = if (art) 56.dp else 0.dp, bottom = 12.dp),
                ) {
                    Text(
                        title, color = Lotus.text, fontSize = 30.sp, lineHeight = 36.sp, fontWeight = FontWeight.SemiBold, letterSpacing = (-0.6).sp,
                        maxLines = if (art) 2 else 1, overflow = TextOverflow.Ellipsis,
                    )
                    subtitle?.let { Text(it, color = Lotus.text2, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(top = 2.dp)) }
                }
            }
        }
    }
}

/** A pushed screen's header: back arrow, title, optional subtitle and actions. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun TopBar(title: String, subtitle: String? = null, onBack: (() -> Unit)?, actions: @Composable () -> Unit = {}) {
    LotusTopBar(title, subtitle, onBack, large = false, behavior = null, actions = { actions() })
}

// ---------------------------------------------------------------------------------------------
// Building blocks
// ---------------------------------------------------------------------------------------------

/** A rounded surface that groups related content. */
@Composable
fun Panel(
    modifier: Modifier = Modifier,
    onClick: (() -> Unit)? = null,
    color: Color = Lotus.surface,
    padding: PaddingValues = PaddingValues(16.dp),
    content: @Composable ColumnScope.() -> Unit,
) {
    Column(
        modifier.fillMaxWidth().clip(RoundedCornerShape(18.dp)).background(color)
            .let { if (onClick != null) it.clickable(onClick = onClick) else it }
            .padding(padding),
        content = content,
    )
}

/** A search box shaped like a pill, as in current Android apps. */
@Composable
fun SearchField(
    value: String,
    onValueChange: (String) -> Unit,
    placeholder: String,
    modifier: Modifier = Modifier,
    trailing: (@Composable () -> Unit)? = null,
    focusRequester: FocusRequester? = null,
    words: Boolean = false,
    /** The keyboard's search (enter) key. */
    onSearch: (() -> Unit)? = null,
) {
    Row(
        modifier.fillMaxWidth().height(50.dp).clip(RoundedCornerShape(25.dp)).background(Lotus.surface2).padding(start = 16.dp, end = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(Icons.Default.Search, null, tint = Lotus.muted, modifier = Modifier.size(22.dp))
        Box(Modifier.weight(1f).padding(horizontal = 12.dp)) {
            if (value.isEmpty()) Text(placeholder, color = Lotus.muted, fontSize = 16.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            BasicTextField(
                value = value, onValueChange = onValueChange, singleLine = true,
                textStyle = TextStyle(color = Lotus.text, fontSize = 16.sp),
                cursorBrush = SolidColor(Lotus.gold),
                keyboardOptions = KeyboardOptions(capitalization = if (words) KeyboardCapitalization.Words else KeyboardCapitalization.None, imeAction = ImeAction.Search),
                keyboardActions = androidx.compose.foundation.text.KeyboardActions(onSearch = { onSearch?.invoke() }),
                modifier = Modifier.fillMaxWidth().let { m -> focusRequester?.let { m.focusRequester(it) } ?: m },
            )
        }
        if (value.isNotEmpty()) IconButton(onClick = { onValueChange(""); focusRequester?.requestFocus() }) { Icon(Icons.Default.Clear, "Clear search", tint = Lotus.text2) }
        trailing?.invoke()
    }
}

/** A chip for choosing a sort, view or filter. */
@Composable
fun LotusChip(selected: Boolean, label: String, onClick: () -> Unit, modifier: Modifier = Modifier, leading: ImageVector? = null, count: Int? = null) {
    FilterChip(
        selected = selected, onClick = onClick, modifier = modifier.height(36.dp),
        label = {
            Text(label, maxLines = 1, fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium)
            count?.let { Text("  $it", maxLines = 1, color = if (selected) Lotus.gold.copy(alpha = 0.75f) else Lotus.muted) }
        },
        leadingIcon = when {
            leading != null -> ({ Icon(leading, null, Modifier.size(18.dp)) })
            selected -> ({ Icon(Icons.Default.Check, null, Modifier.size(18.dp)) })
            else -> null
        },
        shape = RoundedCornerShape(18.dp),
        colors = FilterChipDefaults.filterChipColors(
            containerColor = Lotus.surface, labelColor = Lotus.text2, iconColor = Lotus.text2,
            selectedContainerColor = Lotus.goldSoft, selectedLabelColor = Lotus.gold, selectedLeadingIconColor = Lotus.gold,
        ),
        border = FilterChipDefaults.filterChipBorder(
            enabled = true, selected = selected,
            borderColor = Lotus.border, selectedBorderColor = Color.Transparent, borderWidth = 1.dp, selectedBorderWidth = 0.dp,
        ),
    )
}

/** A row of chips that scrolls sideways. */
@Composable
fun ChipRow(modifier: Modifier = Modifier, content: LazyListScope.() -> Unit) {
    LazyRow(
        modifier = modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        contentPadding = PaddingValues(horizontal = 16.dp),
        verticalAlignment = Alignment.CenterVertically,
        content = content,
    )
}

/** A short coloured label: "missing", "shared", "3 of 4". */
@Composable
fun StatusPill(text: String, color: Color, modifier: Modifier = Modifier) {
    Text(
        text, color = color, fontSize = 11.sp, fontWeight = FontWeight.SemiBold, maxLines = 1,
        modifier = modifier.clip(RoundedCornerShape(8.dp)).background(color.copy(alpha = 0.14f)).padding(horizontal = 8.dp, vertical = 3.dp),
    )
}

/** A card image with its name drawn underneath, so a missing or slow image still says what it is. */
@Composable
fun CardImage(url: String?, name: String, modifier: Modifier, nameSize: Int = 11, corner: Int = 6, small: Boolean = false) {
    Box(modifier.clip(RoundedCornerShape(corner.dp)).background(Lotus.surface2), Alignment.Center) {
        if (name.isNotEmpty()) Text(name, color = Lotus.muted, fontSize = nameSize.sp, textAlign = TextAlign.Center, maxLines = 4, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(6.dp))
        AsyncImage(model = if (small) smallImage(url) else url, contentDescription = name.ifEmpty { null }, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
    }
}

/** A small card picture for list rows. */
@Composable
fun CardThumb(url: String?, width: Dp = 40.dp, corner: Int = 5) {
    CardImage(url, "", Modifier.width(width).aspectRatio(CARD_ASPECT), corner = corner, small = true)
}

@Composable
fun FinishTag(finish: String, modifier: Modifier = Modifier.padding(start = 6.dp)) {
    if (finish == "nonfoil") return
    Text(
        if (finish == "etched") "ETCHED" else "FOIL", fontSize = 9.sp, fontWeight = FontWeight.Bold, color = Color.Black, letterSpacing = 0.5.sp,
        modifier = modifier.clip(RoundedCornerShape(5.dp))
            .background(Brush.linearGradient(listOf(Color(0xFFB9AEFF), Color(0xFF8FD3FF), Color(0xFFFFC6E8))))
            .padding(horizontal = 6.dp, vertical = 2.dp),
    )
}

/** − value +, where − at 1 becomes ✕ (remove). Without [removable], it stays within [min]..[max]. */
@Composable
fun Stepper(value: Int, onChange: (Int) -> Unit, removable: Boolean = true, min: Int = 1, max: Int = Int.MAX_VALUE) {
    Row(
        Modifier.height(38.dp).clip(RoundedCornerShape(19.dp)).background(Lotus.surface2),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        val removes = removable && value <= 1
        val canLower = removes || value > min
        Box(
            Modifier.size(42.dp, 38.dp).clickable(enabled = canLower) { onChange(value - 1) },
            Alignment.Center,
        ) { Text(if (removes) "✕" else "−", color = if (removes) Lotus.danger else if (canLower) Lotus.text else Lotus.muted, fontSize = if (removes) 14.sp else 20.sp) }
        Text("$value", color = Lotus.text, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, textAlign = TextAlign.Center, modifier = Modifier.width(26.dp))
        Box(
            Modifier.size(42.dp, 38.dp).clickable(enabled = value < max) { onChange(value + 1) },
            Alignment.Center,
        ) { Text("+", color = if (value < max) Lotus.text else Lotus.muted, fontSize = 20.sp) }
    }
}

@Composable
fun SectionHeader(title: String, modifier: Modifier = Modifier, hint: String? = null, action: (@Composable () -> Unit)? = null) {
    Row(modifier.fillMaxWidth().padding(top = 22.dp, bottom = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(title, color = Lotus.text, fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
        hint?.let { Text(it, color = Lotus.muted, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false).padding(start = 8.dp)) }
        if (action != null) {
            Spacer(Modifier.weight(1f))
            action()
        }
    }
}

/** A small muted label above a group of controls. */
@Composable
fun FieldLabel(text: String, modifier: Modifier = Modifier) {
    Text(text, color = Lotus.text2, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, modifier = modifier)
}

// ---------------------------------------------------------------------------------------------
// Loading, empty and error states
// ---------------------------------------------------------------------------------------------

/** A gentle moving highlight for placeholder shapes. */
@Composable
fun shimmer(): Brush {
    val t = rememberInfiniteTransition(label = "shimmer")
    val x by t.animateFloat(-1f, 2f, infiniteRepeatable(tween(1300, easing = LinearEasing), RepeatMode.Restart), label = "x")
    val base = Lotus.surface2
    val hi = if (Lotus.isDark) Lotus.surface3 else Color.White
    return Brush.linearGradient(listOf(base, hi, base), start = Offset(x * 800f, 0f), end = Offset(x * 800f + 600f, 300f))
}

/** Placeholder rows shaped like the list that's loading, instead of a spinner. */
@Composable
fun SkeletonList(rows: Int = 8, thumb: Dp = 40.dp, modifier: Modifier = Modifier) {
    val brush = shimmer()
    Column(modifier.fillMaxSize().padding(top = 8.dp)) {
        repeat(rows) { i ->
            Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 9.dp), verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.width(thumb).aspectRatio(CARD_ASPECT).clip(RoundedCornerShape(5.dp)).background(brush))
                Column(Modifier.weight(1f).padding(start = 14.dp)) {
                    Box(Modifier.fillMaxWidth(if (i % 3 == 0) 0.62f else if (i % 3 == 1) 0.48f else 0.7f).height(14.dp).clip(RoundedCornerShape(7.dp)).background(brush))
                    Box(Modifier.padding(top = 8.dp).fillMaxWidth(0.32f).height(10.dp).clip(RoundedCornerShape(5.dp)).background(brush))
                }
            }
        }
    }
}

/** Placeholder card tiles for a grid that's loading. */
@Composable
fun SkeletonGrid(tiles: Int = 9, modifier: Modifier = Modifier) {
    val brush = shimmer()
    Column(modifier.fillMaxSize().padding(horizontal = 12.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        repeat((tiles + 2) / 3) {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                repeat(3) { Box(Modifier.weight(1f).aspectRatio(CARD_ASPECT).clip(RoundedCornerShape(8.dp)).background(brush)) }
            }
        }
    }
}

/** Placeholder for a detail page: a block for the picture and a few lines. */
@Composable
fun SkeletonPage(modifier: Modifier = Modifier) {
    val brush = shimmer()
    Column(modifier.fillMaxSize().padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Box(Modifier.fillMaxWidth().height(120.dp).clip(RoundedCornerShape(18.dp)).background(brush))
        repeat(6) { i -> Box(Modifier.fillMaxWidth(if (i % 2 == 0) 0.9f else 0.6f).height(14.dp).clip(RoundedCornerShape(7.dp)).background(brush)) }
    }
}

@Composable
fun Loading(modifier: Modifier = Modifier.fillMaxSize()) {
    SkeletonList(modifier = modifier)
}

/** An icon, a line saying what's (not) here, a hint, and what to do about it. */
@Composable
fun EmptyState(
    title: String,
    modifier: Modifier = Modifier,
    message: String? = null,
    icon: ImageVector? = LotusIcons.Empty,
    actions: @Composable ColumnScope.() -> Unit = {},
) {
    Column(modifier.fillMaxWidth().padding(horizontal = 32.dp, vertical = 40.dp), verticalArrangement = Arrangement.Center, horizontalAlignment = Alignment.CenterHorizontally) {
        icon?.let {
            Box(Modifier.size(72.dp).clip(CircleShape).background(Lotus.goldSoft), Alignment.Center) {
                Icon(it, null, tint = Lotus.gold, modifier = Modifier.size(34.dp))
            }
            Spacer(Modifier.height(18.dp))
        }
        Text(title, color = Lotus.text, fontSize = 18.sp, fontWeight = FontWeight.SemiBold, textAlign = TextAlign.Center)
        message?.let { Text(it, color = Lotus.text2, fontSize = 14.sp, textAlign = TextAlign.Center, lineHeight = 20.sp, modifier = Modifier.padding(top = 6.dp)) }
        Spacer(Modifier.height(18.dp))
        actions()
    }
}

@Composable
fun ErrorRetry(message: String, onRetry: () -> Unit, modifier: Modifier = Modifier.fillMaxSize()) {
    Box(modifier, Alignment.Center) {
        EmptyState(title = "Something went wrong", message = message, icon = Icons.Default.Warning) {
            FilledTonalButton(onClick = onRetry) { Text("Try again") }
        }
    }
}

/** A one-line error with a retry, over content that's still showing. */
@Composable
fun InlineError(message: String, onRetry: () -> Unit, modifier: Modifier = Modifier) {
    Row(
        modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp).clip(RoundedCornerShape(14.dp))
            .background(Lotus.danger.copy(alpha = 0.12f)).padding(start = 14.dp, end = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(message, color = Lotus.danger, fontSize = 13.sp, modifier = Modifier.weight(1f).padding(vertical = 10.dp))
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
    val reminder = Lotus.text2
    val (annotated, symbols) = remember(text, reminder) {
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
                if (italic > 0) withStyle(SpanStyle(fontStyle = FontStyle.Italic, color = reminder)) { append(ch) } else append(ch)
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
        modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp).clip(RoundedCornerShape(14.dp))
            .background(Lotus.surface2).padding(start = 14.dp, end = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(8.dp).clip(CircleShape).background(Lotus.gold))
        Column(Modifier.weight(1f).padding(start = 10.dp, top = 8.dp, bottom = 8.dp)) {
            Text(
                "Offline. Showing the copy saved ${savedLabel(savedAt, System.currentTimeMillis())}.",
                color = Lotus.text2, fontSize = 13.sp,
            )
            extra?.let { Text(it, color = Lotus.muted, fontSize = 12.sp) }
        }
        TextButton(onClick = onRetry) { Text("Retry") }
    }
}

/** A thin outline for buttons that sit on a surface. */
@Composable
fun hairline() = BorderStroke(1.dp, Lotus.borderStrong)

/** A row of equal-width choices, one picked: boards, kinds, modes. */
@Composable
fun <T> Segmented(options: List<Pair<T, String>>, selected: T, onSelect: (T) -> Unit, modifier: Modifier = Modifier) {
    Row(modifier.fillMaxWidth().height(40.dp).clip(RoundedCornerShape(20.dp)).background(Lotus.surface2).padding(3.dp)) {
        options.forEach { (value, label) ->
            val on = value == selected
            Box(
                Modifier.weight(1f).fillMaxHeight().clip(RoundedCornerShape(17.dp))
                    .background(if (on) Lotus.surface else Color.Transparent)
                    .let { if (on) it.border(1.dp, Lotus.border, RoundedCornerShape(17.dp)) else it }
                    .clickable { onSelect(value) },
                Alignment.Center,
            ) {
                Text(
                    label, color = if (on) Lotus.text else Lotus.text2, fontSize = 13.sp,
                    fontWeight = if (on) FontWeight.SemiBold else FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.padding(horizontal = 6.dp),
                )
            }
        }
    }
}
