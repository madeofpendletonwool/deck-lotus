package com.collinpendleton.decklotus.ui

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.PathBuilder
import androidx.compose.ui.graphics.vector.path
import androidx.compose.ui.unit.dp

/** Outline icons for the bottom bar, drawn on a 24-unit grid. */
object LotusIcons {
    private fun icon(name: String, block: ImageVector.Builder.() -> Unit) =
        ImageVector.Builder(name, 24.dp, 24.dp, 24f, 24f).apply(block).build()

    private fun ImageVector.Builder.stroke(build: PathBuilder.() -> Unit) = path(
        fill = null,
        stroke = SolidColor(Color.Black),
        strokeLineWidth = 1.8f,
        strokeLineCap = StrokeCap.Round,
        strokeLineJoin = StrokeJoin.Round,
        pathBuilder = build,
    )

    private fun PathBuilder.roundRect(x: Float, y: Float, w: Float, h: Float, r: Float) {
        moveTo(x + r, y)
        lineTo(x + w - r, y); arcTo(r, r, 0f, false, true, x + w, y + r)
        lineTo(x + w, y + h - r); arcTo(r, r, 0f, false, true, x + w - r, y + h)
        lineTo(x + r, y + h); arcTo(r, r, 0f, false, true, x, y + h - r)
        lineTo(x, y + r); arcTo(r, r, 0f, false, true, x + r, y)
        close()
    }

    private fun PathBuilder.circle(cx: Float, cy: Float, r: Float) {
        moveTo(cx - r, cy)
        arcTo(r, r, 0f, true, true, cx + r, cy)
        arcTo(r, r, 0f, true, true, cx - r, cy)
        close()
    }

    val Scan = icon("Scan") {
        // Viewfinder corners around a card.
        stroke {
            moveTo(3f, 8f); lineTo(3f, 5f); arcTo(2f, 2f, 0f, false, true, 5f, 3f); lineTo(8f, 3f)
            moveTo(16f, 3f); lineTo(19f, 3f); arcTo(2f, 2f, 0f, false, true, 21f, 5f); lineTo(21f, 8f)
            moveTo(21f, 16f); lineTo(21f, 19f); arcTo(2f, 2f, 0f, false, true, 19f, 21f); lineTo(16f, 21f)
            moveTo(8f, 21f); lineTo(5f, 21f); arcTo(2f, 2f, 0f, false, true, 3f, 19f); lineTo(3f, 16f)
        }
        stroke { roundRect(8.5f, 6.5f, 7f, 11f, 1.2f) }
    }

    val Collection = icon("Collection") {
        // A fanned stack of cards.
        stroke { roundRect(9f, 4f, 10f, 15f, 1.5f) }
        stroke {
            moveTo(6.5f, 6.5f); lineTo(6.5f, 19f); arcTo(1.5f, 1.5f, 0f, false, false, 8f, 20.5f); lineTo(16f, 20.5f)
        }
        stroke {
            moveTo(4f, 9f); lineTo(4f, 21f); arcTo(1.5f, 1.5f, 0f, false, false, 5.5f, 22.5f); lineTo(12f, 22.5f)
        }
    }

    val Filter = icon("Filter") {
        // Three sliders.
        stroke {
            moveTo(4f, 7f); lineTo(7f, 7f); moveTo(11f, 7f); lineTo(20f, 7f)
            moveTo(4f, 12f); lineTo(13f, 12f); moveTo(17f, 12f); lineTo(20f, 12f)
            moveTo(4f, 17f); lineTo(6f, 17f); moveTo(10f, 17f); lineTo(20f, 17f)
        }
        stroke { circle(9f, 7f, 2f) }
        stroke { circle(15f, 12f, 2f) }
        stroke { circle(8f, 17f, 2f) }
    }

    val Grid = icon("Grid") {
        stroke { roundRect(4f, 4f, 6.5f, 6.5f, 1.2f) }
        stroke { roundRect(13.5f, 4f, 6.5f, 6.5f, 1.2f) }
        stroke { roundRect(4f, 13.5f, 6.5f, 6.5f, 1.2f) }
        stroke { roundRect(13.5f, 13.5f, 6.5f, 6.5f, 1.2f) }
    }

    val List = icon("List") {
        stroke { roundRect(4f, 5f, 3f, 4f, 0.8f) }
        stroke { roundRect(4f, 15f, 3f, 4f, 0.8f) }
        stroke { moveTo(10f, 7f); lineTo(20f, 7f); moveTo(10f, 17f); lineTo(20f, 17f) }
    }

    val Decks = icon("Decks") {
        // A deck box with a card standing out of the top.
        stroke { roundRect(4.5f, 9f, 15f, 12f, 2f) }
        stroke { moveTo(4.5f, 13f); lineTo(19.5f, 13f) }
        stroke { moveTo(8f, 9f); lineTo(8f, 4.5f); arcTo(1.2f, 1.2f, 0f, false, true, 9.2f, 3.3f); lineTo(14.8f, 3.3f); arcTo(1.2f, 1.2f, 0f, false, true, 16f, 4.5f); lineTo(16f, 9f) }
    }

    val Shop = icon("Shop") {
        // A shopping bag.
        stroke {
            moveTo(5f, 8f); lineTo(19f, 8f); lineTo(18.2f, 19.3f); arcTo(1.8f, 1.8f, 0f, false, true, 16.4f, 21f)
            lineTo(7.6f, 21f); arcTo(1.8f, 1.8f, 0f, false, true, 5.8f, 19.3f); close()
        }
        stroke { moveTo(9f, 11f); lineTo(9f, 6.5f); arcTo(3f, 3f, 0f, false, true, 15f, 6.5f); lineTo(15f, 11f) }
    }

    val Account = icon("Account") {
        stroke { circle(12f, 8.5f, 4f) }
        stroke {
            moveTo(4.5f, 20.5f)
            curveTo(5.5f, 16.5f, 8.5f, 14.5f, 12f, 14.5f)
            curveTo(15.5f, 14.5f, 18.5f, 16.5f, 19.5f, 20.5f)
        }
    }

    /** Filled versions of the tab icons, for the selected tab. */
    private fun ImageVector.Builder.fill(build: PathBuilder.() -> Unit) = path(fill = SolidColor(Color.Black), pathBuilder = build)

    val Torch = icon("Torch") {
        stroke { moveTo(13f, 2.5f); lineTo(5f, 13.5f); lineTo(11.5f, 13.5f); lineTo(10.5f, 21.5f); lineTo(19f, 10.5f); lineTo(12.5f, 10.5f); close() }
    }

    val TorchOn = icon("TorchOn") {
        fill { moveTo(13f, 2.5f); lineTo(5f, 13.5f); lineTo(11.5f, 13.5f); lineTo(10.5f, 21.5f); lineTo(19f, 10.5f); lineTo(12.5f, 10.5f); close() }
    }

    val Foil = icon("Foil") {
        // A four-pointed sparkle and a small one.
        stroke {
            moveTo(10f, 3f)
            curveTo(10.6f, 7.6f, 12.4f, 9.4f, 17f, 10f)
            curveTo(12.4f, 10.6f, 10.6f, 12.4f, 10f, 17f)
            curveTo(9.4f, 12.4f, 7.6f, 10.6f, 3f, 10f)
            curveTo(7.6f, 9.4f, 9.4f, 7.6f, 10f, 3f)
            close()
        }
        stroke { moveTo(18f, 15f); lineTo(18f, 21f); moveTo(15f, 18f); lineTo(21f, 18f) }
    }

    val Undo = icon("Undo") {
        stroke { moveTo(9f, 14f); lineTo(4f, 9f); lineTo(9f, 4f) }
        stroke { moveTo(4f, 9f); lineTo(14.5f, 9f); arcTo(5.5f, 5.5f, 0f, false, true, 14.5f, 20f); lineTo(11f, 20f) }
    }

    val Camera = icon("Camera") {
        stroke {
            moveTo(3f, 9f); arcTo(2f, 2f, 0f, false, true, 5f, 7f); lineTo(7.5f, 7f); lineTo(9f, 4.5f); lineTo(15f, 4.5f); lineTo(16.5f, 7f)
            lineTo(19f, 7f); arcTo(2f, 2f, 0f, false, true, 21f, 9f); lineTo(21f, 18f); arcTo(2f, 2f, 0f, false, true, 19f, 20f)
            lineTo(5f, 20f); arcTo(2f, 2f, 0f, false, true, 3f, 18f); close()
        }
        stroke { circle(12f, 13f, 3.5f) }
    }

    val Box = icon("Box") {
        // A storage box.
        stroke { roundRect(3.5f, 4f, 17f, 5f, 1.2f) }
        stroke { moveTo(5f, 9f); lineTo(5f, 18.5f); arcTo(1.5f, 1.5f, 0f, false, false, 6.5f, 20f); lineTo(17.5f, 20f); arcTo(1.5f, 1.5f, 0f, false, false, 19f, 18.5f); lineTo(19f, 9f) }
        stroke { moveTo(10f, 13f); lineTo(14f, 13f) }
    }

    val Sets = icon("Sets") {
        // Stacked layers.
        stroke { moveTo(12f, 3.5f); lineTo(21f, 8f); lineTo(12f, 12.5f); lineTo(3f, 8f); close() }
        stroke { moveTo(3f, 12.5f); lineTo(12f, 17f); lineTo(21f, 12.5f) }
        stroke { moveTo(3f, 16.5f); lineTo(12f, 21f); lineTo(21f, 16.5f) }
    }

    val Hand = icon("Hand") {
        // Three fanned cards.
        stroke { roundRect(8.5f, 3.5f, 7f, 11f, 1.2f) }
        stroke { moveTo(6.8f, 6.2f); lineTo(3.6f, 7.4f); lineTo(6.6f, 17.6f); lineTo(10f, 16.8f) }
        stroke { moveTo(17.2f, 6.2f); lineTo(20.4f, 7.4f); lineTo(17.4f, 17.6f); lineTo(14f, 16.8f) }
        stroke { moveTo(8f, 20.5f); lineTo(16f, 20.5f) }
    }

    val Pull = icon("Pull") {
        // A checklist.
        stroke { moveTo(4f, 6.5f); lineTo(5.5f, 8f); lineTo(8f, 5f) }
        stroke { moveTo(4f, 12.5f); lineTo(5.5f, 14f); lineTo(8f, 11f) }
        stroke { moveTo(4f, 18.5f); lineTo(5.5f, 20f); lineTo(8f, 17f) }
        stroke { moveTo(11f, 7f); lineTo(20f, 7f); moveTo(11f, 13f); lineTo(20f, 13f); moveTo(11f, 19f); lineTo(20f, 19f) }
    }

    val Link = icon("Link") {
        stroke { moveTo(10f, 14f); lineTo(14f, 10f) }
        stroke { moveTo(8.5f, 11f); lineTo(6.5f, 13f); arcTo(3.5f, 3.5f, 0f, false, false, 11f, 17.5f); lineTo(13f, 15.5f) }
        stroke { moveTo(15.5f, 13f); lineTo(17.5f, 11f); arcTo(3.5f, 3.5f, 0f, false, false, 13f, 6.5f); lineTo(11f, 8.5f) }
    }

    val Open = icon("Open") {
        // Open in another app.
        stroke { moveTo(13f, 4f); lineTo(20f, 4f); lineTo(20f, 11f) }
        stroke { moveTo(20f, 4f); lineTo(11f, 13f) }
        stroke { moveTo(18f, 14f); lineTo(18f, 18.5f); arcTo(1.5f, 1.5f, 0f, false, true, 16.5f, 20f); lineTo(5.5f, 20f); arcTo(1.5f, 1.5f, 0f, false, true, 4f, 18.5f); lineTo(4f, 7.5f); arcTo(1.5f, 1.5f, 0f, false, true, 5.5f, 6f); lineTo(10f, 6f) }
    }

    val Theme = icon("Theme") {
        // Half-filled circle.
        stroke { circle(12f, 12f, 8.5f) }
        fill { moveTo(12f, 3.5f); arcTo(8.5f, 8.5f, 0f, false, true, 12f, 20.5f); close() }
    }

    val Empty = icon("Empty") {
        // An empty card outline with a plus.
        stroke { roundRect(6f, 3f, 12f, 18f, 2f) }
        stroke { moveTo(12f, 9f); lineTo(12f, 15f); moveTo(9f, 12f); lineTo(15f, 12f) }
    }

    val Sort = icon("Sort") {
        stroke { moveTo(4f, 7f); lineTo(20f, 7f); moveTo(4f, 12f); lineTo(15f, 12f); moveTo(4f, 17f); lineTo(10f, 17f) }
    }

    // ---- Life counter ----

    val Heart = icon("Heart") {
        stroke {
            moveTo(12f, 20f); lineTo(4.6f, 12.6f); arcTo(4.2f, 4.2f, 0f, false, true, 12f, 6.8f)
            arcTo(4.2f, 4.2f, 0f, false, true, 19.4f, 12.6f); close()
        }
    }

    val Die = icon("Die") {
        stroke { roundRect(4f, 4f, 16f, 16f, 3f) }
        fill { circle(8.5f, 8.5f, 1.4f) }
        fill { circle(12f, 12f, 1.4f) }
        fill { circle(15.5f, 15.5f, 1.4f) }
    }

    val Coin = icon("Coin") {
        stroke { circle(12f, 12f, 8.5f) }
        stroke { circle(12f, 12f, 5f) }
    }

    val Crown = icon("Crown") {
        stroke { moveTo(4f, 17f); lineTo(3f, 7.5f); lineTo(8f, 11f); lineTo(12f, 5f); lineTo(16f, 11f); lineTo(21f, 7.5f); lineTo(20f, 17f); close() }
        stroke { moveTo(4.5f, 20f); lineTo(19.5f, 20f) }
    }

    /** The Initiative: a dungeon door. */
    val Door = icon("Door") {
        stroke { moveTo(6f, 21f); lineTo(6f, 9f); arcTo(6f, 6f, 0f, false, true, 18f, 9f); lineTo(18f, 21f) }
        stroke { moveTo(3.5f, 21f); lineTo(20.5f, 21f); moveTo(14.5f, 14.5f); lineTo(14.5f, 15.5f) }
    }

    val Ring = icon("Ring") {
        stroke { circle(12f, 13.5f, 6.5f) }
        stroke { moveTo(9.5f, 5.5f); lineTo(12f, 3f); lineTo(14.5f, 5.5f) }
    }

    val Sun = icon("Sun") {
        stroke { circle(12f, 12f, 4f) }
        stroke {
            moveTo(12f, 2.5f); lineTo(12f, 4.5f); moveTo(12f, 19.5f); lineTo(12f, 21.5f)
            moveTo(2.5f, 12f); lineTo(4.5f, 12f); moveTo(19.5f, 12f); lineTo(21.5f, 12f)
            moveTo(5.3f, 5.3f); lineTo(6.7f, 6.7f); moveTo(17.3f, 17.3f); lineTo(18.7f, 18.7f)
            moveTo(5.3f, 18.7f); lineTo(6.7f, 17.3f); moveTo(17.3f, 6.7f); lineTo(18.7f, 5.3f)
        }
    }

    val Moon = icon("Moon") {
        stroke { moveTo(19.5f, 14.5f); arcTo(8f, 8f, 0f, true, true, 9.5f, 4.5f); arcTo(6.5f, 6.5f, 0f, false, false, 19.5f, 14.5f); close() }
    }

    val Timer = icon("Timer") {
        stroke { circle(12f, 13.5f, 7.5f) }
        stroke { moveTo(12f, 13.5f); lineTo(12f, 9.5f); moveTo(9.5f, 2.5f); lineTo(14.5f, 2.5f) }
    }

    val History = icon("History") {
        stroke { moveTo(4f, 12f); arcTo(8f, 8f, 0f, true, false, 6.4f, 6.3f); lineTo(4f, 8.5f) }
        stroke { moveTo(4f, 4.5f); lineTo(4f, 8.5f); lineTo(8f, 8.5f) }
        stroke { moveTo(12f, 8f); lineTo(12f, 12f); lineTo(14.8f, 14.8f) }
    }

    val Menu = icon("Menu") {
        stroke { moveTo(5f, 7f); lineTo(19f, 7f); moveTo(5f, 12f); lineTo(19f, 12f); moveTo(5f, 17f); lineTo(19f, 17f) }
    }

    val Flag = icon("Flag") {
        stroke { moveTo(5f, 21f); lineTo(5f, 4f) }
        stroke { moveTo(5f, 4.5f); lineTo(18f, 4.5f); lineTo(15f, 8.5f); lineTo(18f, 12.5f); lineTo(5f, 12.5f) }
    }

    val More = icon("More") {
        fill { circle(5.5f, 12f, 1.8f) }
        fill { circle(12f, 12f, 1.8f) }
        fill { circle(18.5f, 12f, 1.8f) }
    }
}
