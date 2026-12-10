package com.collinpendleton.decklotus.ui

import coil3.compose.AsyncImage

import androidx.compose.ui.layout.ContentScale

import androidx.compose.ui.graphics.graphicsLayer

import androidx.compose.ui.graphics.Brush

import androidx.compose.ui.draw.shadow

import androidx.compose.ui.draw.blur

import androidx.compose.material3.FilledTonalButton

import com.collinpendleton.decklotus.data.userMessage
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.collinpendleton.decklotus.data.CardDeckUse
import com.collinpendleton.decklotus.data.CardStack
import com.collinpendleton.decklotus.data.CopyDetails
import com.collinpendleton.decklotus.data.CardInfo
import com.collinpendleton.decklotus.data.CardOwnership
import com.collinpendleton.decklotus.data.CardStore
import com.collinpendleton.decklotus.data.OwnedCopy
import com.collinpendleton.decklotus.data.Printing
import com.collinpendleton.decklotus.data.oracleFaces
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

/**
 * One physical printing. Double-faced cards come from the server as a row per face, with the
 * same set, number and image, so those rows are shown as one; [ids] holds both.
 */
private data class PrintingGroup(val main: Printing, val ids: Set<Int>) {
    val key get() = main.physicalKey
}

private fun groupPrintings(card: CardInfo): List<PrintingGroup> =
    card.printings.groupBy { it.physicalKey }.values.map { rows -> PrintingGroup(rows.first(), rows.map { it.id }.toSet()) }

/** The formats shown before "All formats" is tapped. */
private val MAIN_FORMATS = setOf("Standard", "Pioneer", "Modern", "Legacy", "Vintage", "Pauper", "Commander", "Brawl")

private fun rarityLabel(r: String?) = r?.lowercase()?.replaceFirstChar { it.uppercase() }

private fun finishLabel(f: String) = when (f) {
    "foil" -> "Foil"
    "etched" -> "Etched"
    else -> "Nonfoil"
}

@Composable
fun CardScreen(route: Route.Card) {
    val deps = appDeps()
    val nav = nav
    // A card opened by name (a related token, say) is looked up first.
    var id by rememberSaveable(route) { mutableIntStateOf(route.id) }
    var lookupError by remember { mutableStateOf<String?>(null) }
    var lookupTry by remember { mutableIntStateOf(0) }
    if (id == 0) {
        LaunchedEffect(route.name, lookupTry) {
            lookupError = null
            try {
                id = deps.cards.idForName(route.name)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                lookupError = e.userMessage("Couldn't find that card")
            }
        }
        LotusScaffold(route.name, onBack = nav::back) {
            lookupError?.let { ErrorRetry(it, onRetry = { lookupTry++ }) } ?: SkeletonPage()
        }
        return
    }
    CardPage(id, route, deps.cards)
}

@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
private fun CardPage(id: Int, route: Route.Card, store: CardStore) {
    val nav = nav
    val s by remember(id) { store.observe(id) }.collectAsStateWithLifecycle()
    val card = s.card
    val own = s.ownership

    LotusScaffold(card?.name ?: route.name.ifEmpty { "Card" }, subtitle = card?.typeLine, onBack = nav::back) {
        // As a snackbar: the copies may be scrolled well away from the top
        val snacks = LocalSnacks.current
        s.saveError?.let { err ->
            LaunchedEffect(err) {
                snacks.show(err)
                store.clearSaveError(id)
            }
        }
        s.savedAt?.let { OfflineNote(it, onRetry = { store.load(id) }) }
        when {
            card == null && s.loading -> SkeletonPage()
            card == null -> ErrorRetry(s.error ?: "Couldn't load that card", onRetry = { store.load(id) })
            else -> PullToRefreshBox(isRefreshing = s.loading, onRefresh = { store.load(id) }, modifier = Modifier.fillMaxSize()) {
                CardBody(card, own, route.printingId, store)
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun CardBody(card: CardInfo, own: CardOwnership?, startPrinting: Int, store: CardStore) {
    val nav = nav
    val groups = remember(card) { groupPrintings(card) }
    val groupOf = remember(groups) { groups.flatMap { g -> g.ids.map { it to g } }.toMap() }
    val ownedBy = remember(own, groupOf) {
        own?.ownedPrintings.orEmpty().groupBy { groupOf[it.printingId]?.key }.mapValues { (_, rows) -> rows.sumOf { it.quantity } }
    }
    // The printing on show: the one asked for, else one you own, else the default printing
    var selectedKey by rememberSaveable(card.id) {
        mutableStateOf(
            groupOf[startPrinting]?.key
                ?: own?.ownedPrintings?.firstOrNull()?.let { groupOf[it.printingId]?.key }
                ?: groups.firstOrNull()?.key,
        )
    }
    val selected = groups.firstOrNull { it.key == selectedKey } ?: groups.firstOrNull()
    var flipped by rememberSaveable(card.id) { mutableStateOf(false) }
    var allFormats by rememberSaveable(card.id) { mutableStateOf(false) }
    var showRulings by rememberSaveable(card.id) { mutableStateOf(false) }
    val listState = rememberLazyListState()
    val scope = rememberCoroutineScope()
    val select = { g: PrintingGroup ->
        selectedKey = g.key
        flipped = false
        scope.launch { listState.animateScrollToItem(0) }
    }
    val setQty = { printingId: Int, finish: String, q: Int -> store.setQuantity(card.id, printingId, finish, q) }
    // Copy details: each stack's condition, language and location
    val deps = appDeps()
    val settings by deps.copies.settings.collectAsStateWithLifecycle()
    LaunchedEffect(Unit) { if (settings == null) deps.copies.loadSettings() }
    var stacks by remember(card.id) { mutableStateOf<List<CardStack>?>(null) }
    var stacksError by remember(card.id) { mutableStateOf<String?>(null) }
    var stacksTry by remember(card.id) { mutableIntStateOf(0) }
    LaunchedEffect(card.id, own, stacksTry) {
        if (own == null) return@LaunchedEffect
        if (own.ownedPrintings.isEmpty()) { stacks = emptyList(); return@LaunchedEffect }
        stacksError = null
        try {
            stacks = deps.api.cardStacks(card.id).stacks
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            stacksError = e.userMessage("Couldn't load your copies")
        }
    }
    // The copy (printing:finish) whose sheet is open
    var editing by rememberSaveable(card.id) { mutableStateOf<String?>(null) }
    editing?.let { key ->
        val c = own?.ownedPrintings?.firstOrNull { "${it.printingId}:${it.finish}" == key }
        if (c == null) {
            LaunchedEffect(key) { editing = null }
        } else {
            val g = groupOf[c.printingId]
            CopiesSheet(
                card.id, card.name, c, g?.ids ?: setOf(c.printingId), stacks, stacksError,
                otherFinish = otherFinish(c, g?.main),
                onChanged = { stacksTry++ },
                onFinish = { to -> editing = null; store.changeFinish(card.id, c.printingId, c.finish, to) },
                onShowPrinting = { g?.let(select) },
                onDismiss = { editing = null },
            )
        }
    }
    var addingToDeck by rememberSaveable(card.id) { mutableStateOf(false) }
    if (addingToDeck && selected != null) {
        val p = selected.main
        AddToDeckSheet(card.id, card.name, p.id, "${p.setCode.uppercase()} #${p.collectorNumber ?: "?"}", onDismiss = { addingToDeck = false })
    }

    LazyColumn(state = listState, modifier = Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 32.dp)) {
        // ---- Image and the printing on show ----
        item(key = "image") {
            val url = selected?.main?.imageUrl?.let { if (flipped) it.replace("/front/", "/back/") else it }
            Box(Modifier.fillMaxWidth().padding(bottom = 4.dp), Alignment.Center) {
                // The art, blurred, behind the card
                Box(Modifier.matchParentSize()) {
                    AsyncImage(
                        model = artCrop(url), contentDescription = null, contentScale = ContentScale.Crop,
                        modifier = Modifier.fillMaxSize().blur(36.dp).graphicsLayer { alpha = 0.55f },
                    )
                    Box(Modifier.fillMaxSize().background(Brush.verticalGradient(0f to Lotus.bg.copy(alpha = 0.2f), 1f to Lotus.bg)))
                }
                Box(Modifier.padding(vertical = 16.dp).fillMaxWidth(0.68f).aspectRatio(CARD_ASPECT).shadow(18.dp, RoundedCornerShape(14.dp))) {
                    CardImage(url, card.name, Modifier.fillMaxSize().let { if (card.flippable) it.clickable { flipped = !flipped } else it }, nameSize = 15, corner = 14)
                    if (card.flippable) {
                        IconButton(
                            onClick = { flipped = !flipped },
                            colors = IconButtonDefaults.iconButtonColors(containerColor = Color(0xCC0C0D11), contentColor = Color.White),
                            modifier = Modifier.align(Alignment.BottomEnd).padding(8.dp).size(40.dp),
                        ) { Icon(Icons.Default.Refresh, "Turn the card over") }
                    }
                }
            }
        }
        if (selected != null) item(key = "printing") {
            SelectedPrinting(selected, ownedBy[selected.key] ?: 0, own, onAdd = { finish ->
                // Add to whichever face row already holds that finish, so copies stay in one place
                val row = own?.ownedPrintings?.firstOrNull { it.printingId in selected.ids && it.finish == finish }
                setQty(row?.printingId ?: selected.main.id, finish, (row?.quantity ?: 0) + 1)
            }, onAddToDeck = { addingToDeck = true })
        }

        // ---- Rules ----
        item(key = "rules") { Rules(card, selected?.main) }

        // ---- Your copies ----
        item(key = "copies-h") {
            SectionHeader(
                "Your copies", Modifier.padding(horizontal = 16.dp),
                hint = own?.let { o ->
                    if (o.totalOwned == 0) null
                    else listOfNotNull("${o.totalOwned} owned", o.totalInDecks.takeIf { it > 0 }?.let { "$it in decks" }, "${o.available.coerceAtLeast(0)} free").joinToString(" · ")
                },
            )
        }
        val copies = own?.ownedPrintings.orEmpty()
        if (own != null && copies.isEmpty()) item(key = "copies-none") {
            Text("You don't own this card. Add a copy with the buttons above.", color = Lotus.muted, fontSize = 13.sp, modifier = Modifier.padding(horizontal = 16.dp))
        }
        items(copies, key = { "own-${it.printingId}-${it.finish}" }) { c ->
            val g = groupOf[c.printingId]
            val ids = g?.ids ?: setOf(c.printingId)
            CopyRow(
                c, g?.main,
                details = settings?.let { st -> stacks?.filter { it.printingId in ids && it.finish == c.finish }?.let { CopyDetails.stacksLine(it, st) } },
                onOpen = { editing = "${c.printingId}:${c.finish}" },
                onQuantity = { q -> setQty(c.printingId, c.finish, q) },
            )
        }

        // ---- Decks ----
        val decks = own?.deckUsage.orEmpty()
        if (decks.isNotEmpty()) {
            item(key = "decks-h") { SectionHeader("In your decks", Modifier.padding(horizontal = 16.dp)) }
            items(decks, key = { "deck-${it.id}" }) { d -> DeckUseRow(d) { nav.openDeck(d.id, d.name) } }
        }

        // ---- Related cards ----
        val related = card.namedRelatedCards
        if (related.isNotEmpty()) {
            item(key = "related-h") { SectionHeader("Related cards", Modifier.padding(horizontal = 16.dp)) }
            items(related, key = { "rel-${it.name}-${it.relation}" }) { r ->
                // Tokens aren't cards on the server, so only the others open
                Row(Modifier.fillMaxWidth().clickable(enabled = !r.isToken) { nav.openCardNamed(r.name) }.padding(horizontal = 16.dp, vertical = 10.dp)) {
                    Text(r.name, color = if (r.isToken) Lotus.text2 else Lotus.text, fontSize = 14.sp, modifier = Modifier.weight(1f))
                    r.relationLabel?.let { Text(it, color = Lotus.muted, fontSize = 12.sp) }
                }
            }
        }

        // ---- Legality ----
        val legal = card.legality()
        if (legal.isNotEmpty()) {
            item(key = "legal") {
                Column(Modifier.padding(horizontal = 16.dp)) {
                    SectionHeader("Legality")
                    val shown = if (allFormats) legal else legal.filter { it.first in MAIN_FORMATS }
                    shown.chunked(2).forEach { pair ->
                        Row(Modifier.fillMaxWidth().padding(vertical = 3.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                            pair.forEach { (label, status) -> LegalityCell(label, status, Modifier.weight(1f)) }
                            if (pair.size == 1) Spacer(Modifier.weight(1f))
                        }
                    }
                    if (legal.size > shown.size || allFormats) {
                        TextButton(onClick = { allFormats = !allFormats }) { Text(if (allFormats) "Fewer formats" else "All ${legal.size} formats") }
                    }
                }
            }
        }

        // ---- Rulings ----
        if (card.rulings.isNotEmpty()) {
            item(key = "rulings-h") {
                Row(Modifier.fillMaxWidth().clickable { showRulings = !showRulings }.padding(horizontal = 16.dp), verticalAlignment = Alignment.CenterVertically) {
                    SectionHeader("Rulings", Modifier.weight(1f), hint = "${card.rulings.size}")
                    Text(if (showRulings) "Hide" else "Show", color = Lotus.gold, fontSize = 13.sp, modifier = Modifier.padding(top = 14.dp))
                }
            }
            if (showRulings) items(card.rulings.size, key = { "ruling-$it" }) { i ->
                val r = card.rulings[i]
                Column(Modifier.padding(horizontal = 16.dp, vertical = 6.dp)) {
                    r.date?.let { Text(it, color = Lotus.muted, fontSize = 11.sp) }
                    RulesText(r.text, fontSize = 13.sp, color = Lotus.text2)
                }
            }
        }

        // ---- Every printing ----
        item(key = "printings-h") { SectionHeader("Printings", Modifier.padding(horizontal = 16.dp), hint = "${groups.size}") }
        items(groups, key = { "p-${it.key}" }) { g ->
            PrintingRow(g, selected = g.key == selected?.key, owned = ownedBy[g.key] ?: 0) { select(g) }
        }
    }
}

/** The printing on show: where it's from, what it costs, and buttons to add a copy. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun SelectedPrinting(g: PrintingGroup, owned: Int, own: CardOwnership?, onAdd: (String) -> Unit, onAddToDeck: () -> Unit) {
    val p = g.main
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp)) {
        Text(p.setName ?: p.setCode.uppercase(), color = Lotus.text, fontSize = 18.sp, fontWeight = FontWeight.SemiBold)
        Text(
            listOfNotNull("${p.setCode.uppercase()} #${p.collectorNumber ?: "?"}", rarityLabel(p.rarity), p.releaseDate?.take(4), p.artist?.let { "Illus. $it" }).joinToString(" · "),
            color = Lotus.muted, fontSize = 13.sp,
        )
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.padding(top = 12.dp)) {
            p.finishList.forEach { f ->
                val price = p.price(f)
                // Only finishes this printing was made in can be added
                FilledTonalButton(onClick = { onAdd(f) }, enabled = own != null, contentPadding = PaddingValues(start = 12.dp, end = 14.dp)) {
                    Icon(Icons.Default.Add, null, Modifier.size(18.dp))
                    Text(" ${finishLabel(f)}", fontSize = 14.sp)
                    Text(if (price != null) "  ${money.format(price)}" else "  —", fontSize = 13.sp, fontWeight = FontWeight.Normal)
                }
            }
            OutlinedButton(onClick = onAddToDeck, contentPadding = PaddingValues(start = 12.dp, end = 14.dp), border = hairline()) {
                Icon(LotusIcons.Decks, null, Modifier.size(18.dp))
                Text(" Add to deck", fontSize = 14.sp)
            }
        }
        if (owned > 0) Text("You own $owned of this printing", color = Lotus.success, fontSize = 12.sp, modifier = Modifier.padding(top = 6.dp))
    }
}

@Composable
private fun Rules(card: CardInfo, printing: Printing?) {
    Column(
        Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp).clip(RoundedCornerShape(18.dp)).background(Lotus.surface).padding(16.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(card.name, color = Lotus.text, fontSize = 17.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f, fill = false))
            ManaCost(card.manaCost, Modifier.padding(start = 8.dp), pip = 16)
        }
        card.typeLine?.let { Text(it, color = Lotus.text2, fontSize = 13.sp, modifier = Modifier.padding(top = 2.dp)) }
        card.oracleText?.takeIf { it.isNotBlank() }?.let { text ->
            val faces = oracleFaces(text)
            HorizontalDivider(color = Lotus.border, modifier = Modifier.padding(vertical = 10.dp))
            if (faces[0].text.isNotEmpty()) RulesText(faces[0].text)
            faces.drop(1).forEach { face ->
                HorizontalDivider(color = Lotus.border, modifier = Modifier.padding(vertical = 10.dp))
                face.name?.let { Text(it, color = Lotus.text, fontSize = 15.sp, fontWeight = FontWeight.SemiBold) }
                if (face.text.isNotBlank()) RulesText(face.text, Modifier.padding(top = 4.dp))
            }
        }
        printing?.flavorText?.takeIf { it.isNotBlank() }?.let {
            Text(it, color = Lotus.muted, fontSize = 13.sp, fontStyle = FontStyle.Italic, modifier = Modifier.padding(top = 10.dp))
        }
        val stats = when {
            card.power != null && card.toughness != null -> "${card.power}/${card.toughness}"
            card.loyalty != null -> "Loyalty ${card.loyalty}"
            else -> null
        }
        val notes = listOfNotNull(card.leadership(), if (card.isReserved != 0) "On the Reserved List" else null)
        if (stats != null || notes.isNotEmpty()) {
            Row(Modifier.fillMaxWidth().padding(top = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(notes.joinToString(" · "), color = Lotus.gold, fontSize = 12.sp, modifier = Modifier.weight(1f))
                stats?.let { Text(it, color = Lotus.text, fontSize = 15.sp, fontWeight = FontWeight.SemiBold) }
            }
        }
    }
}

/** Switching finish only offers what the printing was actually made in. */
private fun otherFinish(c: OwnedCopy, printing: Printing?): String? =
    printing?.finishList?.firstOrNull { it != c.finish && (c.finish == "nonfoil") == (it != "nonfoil") }

@Composable
private fun CopyRow(c: OwnedCopy, printing: Printing?, details: String?, onOpen: () -> Unit, onQuantity: (Int) -> Unit) {
    Row(Modifier.fillMaxWidth().clickable(onClick = onOpen).padding(horizontal = 16.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        CardImage(c.imageUrl, "", Modifier.width(36.dp).aspectRatio(CARD_ASPECT), corner = 4, small = true)
        Column(Modifier.weight(1f).padding(start = 10.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("${c.setCode.uppercase()} #${c.collectorNumber ?: "?"}", color = Lotus.text, fontSize = 14.sp)
                FinishTag(c.finish)
            }
            Text(
                listOfNotNull(c.setName, printing?.price(c.finish)?.let(money::format)).joinToString(" · "),
                color = Lotus.muted, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis,
            )
            Text(
                details?.takeIf { it.isNotEmpty() } ?: "Edit", color = if (details.isNullOrEmpty()) Lotus.gold else Lotus.text2, fontSize = 12.sp,
                maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(vertical = 2.dp),
            )
        }
        Stepper(c.quantity, onChange = onQuantity)
    }
}

@Composable
private fun DeckUseRow(d: CardDeckUse, onClick: () -> Unit) {
    Row(Modifier.fillMaxWidth().clickable(onClick = onClick).padding(horizontal = 16.dp, vertical = 9.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(d.name, color = Lotus.text, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            formatLabel(d.format)?.let { Text(it, color = Lotus.muted, fontSize = 12.sp) }
        }
        Column(horizontalAlignment = Alignment.End) {
            Text("×${d.quantity}", color = Lotus.text, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
            val short = d.quantity - d.held - d.proxies
            Text(
                listOfNotNull("${d.held} of ${d.quantity} yours", d.proxies.takeIf { it > 0 }?.let { "$it proxy" }).joinToString(" · "),
                color = if (short > 0) Lotus.gold else Lotus.muted, fontSize = 11.sp,
            )
        }
    }
}

@Composable
private fun LegalityCell(label: String, status: String, modifier: Modifier) {
    val color = when (status) {
        "Legal" -> Lotus.success
        "Banned" -> Lotus.danger
        "Restricted" -> Lotus.gold
        else -> Lotus.muted
    }
    Row(modifier.clip(RoundedCornerShape(12.dp)).background(Lotus.surface).padding(horizontal = 12.dp, vertical = 9.dp), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(8.dp).clip(CircleShape).background(color))
        Text(label, color = Lotus.text, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f).padding(start = 8.dp))
        Text(if (status == "Not legal") "—" else status, color = color, fontSize = 12.sp)
    }
}

@Composable
private fun PrintingRow(g: PrintingGroup, selected: Boolean, owned: Int, onClick: () -> Unit) {
    val p = g.main
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 2.dp).clip(RoundedCornerShape(14.dp))
            .background(if (selected) Lotus.goldSoft else Color.Transparent)
            .let { if (selected) it.border(1.dp, Lotus.gold.copy(alpha = 0.5f), RoundedCornerShape(14.dp)) else it }
            .clickable(onClick = onClick).padding(horizontal = 6.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        CardImage(p.imageUrl, "", Modifier.width(34.dp).aspectRatio(CARD_ASPECT), corner = 4, small = true)
        Column(Modifier.weight(1f).padding(start = 10.dp)) {
            Text(p.setName ?: p.setCode.uppercase(), color = Lotus.text, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(
                listOfNotNull("${p.setCode.uppercase()} #${p.collectorNumber ?: "?"}", rarityLabel(p.rarity), p.releaseDate?.take(4)).joinToString(" · "),
                color = Lotus.muted, fontSize = 12.sp, maxLines = 1,
            )
        }
        Column(horizontalAlignment = Alignment.End, modifier = Modifier.padding(start = 8.dp)) {
            Text(p.priceNormal?.let(money::format) ?: if (p.priceFoil == null) "—" else "", color = Lotus.text, fontSize = 13.sp)
            p.priceFoil?.let { Text("Foil ${money.format(it)}", color = Lotus.muted, fontSize = 11.sp) }
        }
        Box(Modifier.width(34.dp), Alignment.CenterEnd) {
            if (owned > 0) Text(
                "$owned", color = Color.White, fontSize = 11.sp, fontWeight = FontWeight.Bold,
                modifier = Modifier.clip(RoundedCornerShape(10.dp)).background(Lotus.success).padding(horizontal = 7.dp, vertical = 1.dp),
            )
        }
    }
}
