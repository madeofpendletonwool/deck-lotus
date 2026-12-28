package com.collinpendleton.decklotus.ui

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil3.compose.AsyncImage
import com.collinpendleton.decklotus.data.GameState
import com.collinpendleton.decklotus.data.PlanarFace
import com.collinpendleton.decklotus.data.TableCard
import com.collinpendleton.decklotus.data.rollPlanar
import kotlinx.coroutines.delay
import kotlin.random.Random

/** A dark overlay with a card-sized column in the middle; tapping outside closes it. */
@Composable
private fun CardOverlay(onClose: () -> Unit, content: @Composable () -> Unit) {
    Box(
        Modifier.fillMaxSize().background(Color.Black.copy(alpha = 0.82f)).systemBarsPadding()
            .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null, onClick = onClose),
        Alignment.Center,
    ) {
        Column(
            Modifier.widthIn(max = 520.dp).fillMaxWidth().verticalScroll(rememberScrollState()).padding(16.dp)
                .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null) {},
            horizontalAlignment = Alignment.CenterHorizontally,
        ) { content() }
    }
}

@Composable
private fun CardFace(card: TableCard, sideways: Boolean, modifier: Modifier = Modifier) {
    // Planes and phenomena are printed sideways; turned upright they fill the width
    Box(modifier.fillMaxWidth().aspectRatio(if (sideways) 1.4f else 0.716f).clip(RoundedCornerShape(18.dp)).background(Color(0xFF1B1C20)), Alignment.Center) {
        AsyncImage(
            model = card.image ?: card.art, contentDescription = card.name, contentScale = ContentScale.Fit,
            modifier = if (sideways) Modifier.fillMaxSize().graphicsLayer { rotationZ = 90f; scaleX = 1.4f; scaleY = 1.4f } else Modifier.fillMaxSize(),
        )
    }
}

/** Planechase: the plane you're on, the planar die (and what the next roll costs), planeswalking. */
@Composable
fun PlaneSheet(g: GameState, reduced: Boolean, onRoll: (PlanarFace) -> Unit, onNewTurn: () -> Unit, onPlaneswalk: () -> Unit, onClose: () -> Unit) {
    var face by remember { mutableStateOf<PlanarFace?>(null) }
    var rolling by remember { mutableIntStateOf(0) }
    val spin = remember { Animatable(0f) }
    LaunchedEffect(rolling) {
        if (rolling == 0) return@LaunchedEffect
        val result = rollPlanar(Random.Default)
        if (!reduced) {
            spin.snapTo(0f)
            spin.animateTo(1f, tween(700, easing = FastOutSlowInEasing))
        }
        face = result
        onRoll(result)
        if (result == PlanarFace.PLANESWALK) {
            delay(900)
            onPlaneswalk()
        }
    }
    CardOverlay(onClose) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            TableIcon(TI.Planechase, null, Color.White, Modifier.size(24.dp))
            Text("Planechase", color = Color.White, fontSize = 26.sp, style = TableName, modifier = Modifier.weight(1f).padding(start = 8.dp))
            Box(Modifier.size(44.dp).clip(CircleShape).clickable(onClick = onClose), Alignment.Center) { TableIcon(TI.Close, "Close", Color.White, Modifier.size(22.dp)) }
        }
        val plane = g.plane
        if (plane == null) {
            Text("No plane yet. Reveal the first one to start.", color = Color.White.copy(alpha = 0.75f), fontSize = 15.sp, modifier = Modifier.padding(vertical = 24.dp))
        } else {
            CardFace(plane, sideways = true, modifier = Modifier.padding(top = 12.dp))
            Text(plane.name, color = Color.White, fontSize = 22.sp, style = TableName, modifier = Modifier.padding(top = 10.dp))
        }
        Row(Modifier.fillMaxWidth().padding(top = 16.dp), horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
            // The die and what it showed
            Box(Modifier.size(84.dp).clip(RoundedCornerShape(20.dp)).background(Color.White.copy(alpha = 0.1f)).clickable(enabled = plane != null) { rolling++ }, Alignment.Center) {
                val shown = face
                TableIcon(
                    when (shown) { PlanarFace.CHAOS -> TI.Chaos; PlanarFace.PLANESWALK -> TI.Planeswalk; else -> TI.PlanarDie }, "Roll the planar die",
                    Color.White, Modifier.size(46.dp).graphicsLayer { rotationZ = spin.value * 540f; val s = 1f + 0.3f * kotlin.math.sin(spin.value * Math.PI.toFloat()); scaleX = s; scaleY = s },
                )
            }
            Column(Modifier.weight(1f)) {
                Text(
                    when (face) {
                        null -> "Roll the planar die"
                        PlanarFace.BLANK -> "Blank"
                        PlanarFace.CHAOS -> "Chaos!"
                        PlanarFace.PLANESWALK -> "Planeswalk!"
                    },
                    color = Color.White, fontSize = 22.sp, style = TableName,
                )
                Text(
                    if (g.planarRolls == 0) "The first roll each turn is free" else "The next roll costs {${g.planarRolls}}",
                    color = Color.White.copy(alpha = 0.7f), fontSize = 14.sp,
                )
            }
        }
        if (g.planarRolls > 0) WideButton("New turn: free roll", TI.Redo, Color.White, modifier = Modifier.padding(top = 12.dp)) { face = null; onNewTurn() }
        WideButton(if (plane == null) "Reveal the first plane" else "Planeswalk", TI.Planeswalk, Lotus.gold, filled = true, modifier = Modifier.padding(top = 16.dp), onClick = onPlaneswalk)
    }
}

/** Archenemy: the scheme in motion, the ongoing ones (abandon when done), and the next. */
@Composable
fun SchemeSheet(g: GameState, onNext: () -> Unit, onAbandon: (Int) -> Unit, onClose: () -> Unit) {
    CardOverlay(onClose) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            TableIcon(TI.Archenemy, null, Color(0xFFFF8A80), Modifier.size(24.dp))
            Text(
                "Schemes · " + (g.archenemy?.let { g.players.getOrNull(it)?.name } ?: "Archenemy"), color = Color.White, fontSize = 24.sp, style = TableName,
                modifier = Modifier.weight(1f).padding(start = 8.dp),
            )
            Box(Modifier.size(44.dp).clip(CircleShape).clickable(onClick = onClose), Alignment.Center) { TableIcon(TI.Close, "Close", Color.White, Modifier.size(22.dp)) }
        }
        val scheme = g.scheme
        if (scheme == null) {
            Text("The archenemy sets a scheme in motion at the start of each of their turns.", color = Color.White.copy(alpha = 0.75f), fontSize = 15.sp, textAlign = TextAlign.Center, modifier = Modifier.padding(vertical = 24.dp))
        } else {
            CardFace(scheme, sideways = false, modifier = Modifier.padding(top = 12.dp).widthIn(max = 340.dp))
        }
        if (g.ongoing.isNotEmpty()) {
            Text("ONGOING", color = Color.White.copy(alpha = 0.6f), fontSize = 13.sp, letterSpacing = 0.8.sp, style = TableName, modifier = Modifier.fillMaxWidth().padding(top = 16.dp, bottom = 6.dp))
            g.ongoing.forEach { c ->
                Row(Modifier.fillMaxWidth().padding(vertical = 3.dp).clip(RoundedCornerShape(14.dp)).background(Color.White.copy(alpha = 0.08f)).padding(start = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                    TableIcon(TI.Scheme, null, Color.White, Modifier.size(18.dp))
                    Text(c.name, color = Color.White, fontSize = 17.sp, style = TableName, modifier = Modifier.weight(1f).padding(start = 8.dp))
                    Text(
                        "Abandon", color = Color(0xFFFFD36B), fontSize = 16.sp, style = TableName,
                        modifier = Modifier.clickable { onAbandon(c.id) }.padding(horizontal = 14.dp, vertical = 12.dp),
                    )
                }
            }
        }
        WideButton("Set a scheme in motion", TI.Scheme, Lotus.gold, filled = true, modifier = Modifier.padding(top = 16.dp).height(50.dp), onClick = onNext)
    }
}
