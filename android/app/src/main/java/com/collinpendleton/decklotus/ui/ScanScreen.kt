package com.collinpendleton.decklotus.ui

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.Settings
import android.util.Size
import android.view.WindowManager
import android.widget.Toast
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.camera.core.Camera
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.Preview
import androidx.camera.core.UseCaseGroup
import androidx.camera.core.resolutionselector.AspectRatioStrategy
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.core.resolutionselector.ResolutionStrategy
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ArrowDropDown
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import coil3.compose.AsyncImage
import com.collinpendleton.decklotus.BuildConfig
import com.collinpendleton.decklotus.DebugInfo
import com.collinpendleton.decklotus.IndexStatus
import com.collinpendleton.decklotus.ScanViewModel
import com.collinpendleton.decklotus.UploadState
import com.collinpendleton.decklotus.core.IndexEntry
import com.collinpendleton.decklotus.data.CopyDetails
import com.collinpendleton.decklotus.data.ScannedCard
import com.collinpendleton.decklotus.scan.FrameState
import com.collinpendleton.decklotus.scan.Phase
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import java.util.concurrent.Executors
import androidx.compose.ui.geometry.Size as GSize

// The scanner is always dark, whatever the app's theme: it's a camera.
private val Scrim = Color(0xB3000000)
private val OnCamera = Color(0xFFF2F3F5)
private val TraySurface = Color(0xFF15171D)
private val TrayRaised = Color(0xFF1D2028)
private val TrayBorder = Color(0xFF2A2E38)
private val TrayText2 = Color(0xFFA7ADB9)
private val TrayMuted = Color(0xFF7B818E)
private val Gold = DarkLotus.gold
private val Green = DarkLotus.success
private val Red = DarkLotus.danger
private val FoilColor = DarkLotus.foil

/**
 * The card scanner, full screen: camera on top with a guide for where the card goes and a line
 * saying what the scanner is doing, the scanned cards in a tray below, and the buttons that put
 * them in the collection or a deck.
 */
@Composable
fun ScanScreen(vm: ScanViewModel, onClose: () -> Unit) {
    // The scanner is dark in either theme, so its sheets and dialogs are too
    LotusTheme(dark = true) { ScanContent(vm, onClose) }
}

@Composable
private fun ScanContent(vm: ScanViewModel, onClose: () -> Unit) {
    val context = LocalContext.current
    LaunchedEffect(Unit) { vm.start() }
    BackHandler(onBack = onClose)
    // A phone on a stand scanning a stack shouldn't go to sleep mid-pile
    DisposableEffect(Unit) {
        val window = (context as? Activity)?.window
        window?.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        // Light status bar icons over the camera, whatever the app's theme
        val bars = window?.let { androidx.core.view.WindowCompat.getInsetsController(it, it.decorView) }
        val wasLight = bars?.isAppearanceLightStatusBars ?: false
        bars?.isAppearanceLightStatusBars = false
        onDispose {
            window?.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            bars?.isAppearanceLightStatusBars = wasLight
        }
    }

    var granted by remember {
        mutableStateOf(ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED)
    }
    var asked by remember { mutableStateOf(false) }
    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted = it; asked = true }
    LaunchedEffect(Unit) { if (!granted) launcher.launch(Manifest.permission.CAMERA) }

    val frame by vm.frame.collectAsStateWithLifecycle()
    val index by vm.indexStatus.collectAsStateWithLifecycle()
    val session by vm.session.collectAsStateWithLifecycle()
    val foilMode by vm.foilMode.collectAsStateWithLifecycle()
    val debug by vm.debug.collectAsStateWithLifecycle()
    val upload by vm.upload.collectAsStateWithLifecycle()
    val total = session.sumOf { it.count }

    var torch by remember { mutableStateOf(false) }
    var diagnostics by remember { mutableStateOf(false) }
    var picking by remember { mutableStateOf<ScannedCard?>(null) }
    var confirmClear by remember { mutableStateOf(false) }
    var pickingDeck by remember { mutableStateOf(false) }
    var camera by remember { mutableStateOf<Camera?>(null) }

    // With storage locations on, scanned copies can go straight into one
    val copies = appDeps().copies
    val copySettings by copies.settings.collectAsStateWithLifecycle()
    val locState by copies.locations.collectAsStateWithLifecycle()
    val scanLocation by vm.scanLocation.collectAsStateWithLifecycle()
    LaunchedEffect(Unit) { copies.loadSettings() }
    LaunchedEffect(copySettings?.trackLocations) { if (copySettings?.trackLocations == true && locState.response == null) copies.loadLocations() }
    val locations = remember(locState.response) { CopyDetails.pickerOrder(locState.response?.locations.orEmpty()) }
    val showLocations = copySettings?.trackLocations == true && locations.isNotEmpty()

    BoxWithConstraints(Modifier.fillMaxSize().background(Color.Black)) {
        // The tray keeps one height while scanning: the camera's viewport is fixed when it starts,
        // so the preview mustn't change size under it.
        val trayHeight = (maxHeight * 0.42f).coerceIn(300.dp, 440.dp)
        val cameraHeight = maxHeight - trayHeight + 28.dp
        val narrow = maxWidth < 360.dp

        Box(Modifier.fillMaxWidth().height(cameraHeight)) {
            if (granted) {
                CameraPreview(vm, onCamera = { camera = it })
                CardGuide(frame)
            } else {
                PermissionPrompt(
                    denied = asked,
                    onAllow = { launcher.launch(Manifest.permission.CAMERA) },
                    onSettings = {
                        context.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null)))
                    },
                    modifier = Modifier.align(Alignment.Center),
                )
            }
            // Keeps the controls readable over a bright mat
            Box(Modifier.fillMaxWidth().height(140.dp).background(Brush.verticalGradient(listOf(Color(0x99000000), Color.Transparent))))

            Row(
                Modifier.fillMaxWidth().statusBarsPadding().padding(horizontal = 12.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                RoundButton(onClick = onClose) { Icon(Icons.Default.Close, "Close the scanner", tint = OnCamera) }
                Spacer(Modifier.weight(1f))
                FoilToggle(foilMode, compact = narrow) { vm.setFoilMode(!foilMode) }
                Spacer(Modifier.width(8.dp))
                RoundButton(
                    onClick = { torch = !torch; camera?.cameraControl?.enableTorch(torch) },
                    active = torch, enabled = camera?.cameraInfo?.hasFlashUnit() != false,
                ) { Icon(if (torch) LotusIcons.TorchOn else LotusIcons.Torch, if (torch) "Turn the light off" else "Turn the light on", tint = if (torch) Color.Black else OnCamera) }
            }

            (index as? IndexStatus.Missing)?.let { missing ->
                Column(
                    Modifier.align(Alignment.Center).padding(32.dp).clip(RoundedCornerShape(20.dp)).background(Scrim).padding(20.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Icon(Icons.Default.Warning, null, tint = Gold)
                    Text("Card data is missing", color = OnCamera, fontSize = 16.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(top = 8.dp))
                    Text(
                        if (BuildConfig.DEBUG) missing.message else "This copy of the app can't identify cards. Install the latest release.",
                        color = TrayText2, fontSize = 13.sp, textAlign = TextAlign.Center, modifier = Modifier.padding(top = 4.dp),
                    )
                }
            }

            if (diagnostics) Diagnostics(vm, frame, index, debug, Modifier.align(Alignment.TopStart).statusBarsPadding().padding(top = 64.dp, start = 12.dp, end = 12.dp))

            StatusLine(
                frame.phase, index, granted,
                onLongPress = { diagnostics = !diagnostics },
                modifier = Modifier.align(Alignment.BottomCenter).padding(bottom = 44.dp, start = 24.dp, end = 24.dp),
            )
        }

        Tray(
            session = session,
            upload = upload,
            narrow = narrow,
            onFoil = vm::toggleFoil,
            onRemove = vm::remove,
            onCount = vm::setCount,
            onPick = { picking = it },
            onUndo = vm::undo,
            onShare = {
                val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, vm.exportText())
                context.startActivity(Intent.createChooser(send, "Export scanned cards"))
            },
            onClear = { confirmClear = true },
            onAdd = vm::addToCollection,
            onAddToDeck = { vm.loadDecks(); pickingDeck = true },
            onRetry = vm::retryUploads,
            onDismissUpload = vm::dismissUploadMessage,
            diagnosticsItem = if (BuildConfig.DEBUG) ({ diagnostics = !diagnostics }) else null,
            location = if (showLocations) {
                {
                    LocationRow(
                        current = locations.firstOrNull { it.id == scanLocation }?.shownLabel ?: "Not put away",
                        enabled = upload != UploadState.Sending,
                        options = listOf("Not put away" to { vm.setScanLocation(null) }) + locations.map { l -> l.shownLabel to { vm.setScanLocation(l.id) } },
                    )
                }
            } else null,
            modifier = Modifier.align(Alignment.BottomCenter).fillMaxWidth().height(trayHeight),
        )
    }

    picking?.let { card ->
        PrintingSheet(card, vm.printingsFor(card), onDismiss = { picking = null }) {
            vm.choosePrinting(card.key, it)
            picking = null
        }
    }
    if (pickingDeck) {
        val decks by vm.decks.collectAsStateWithLifecycle()
        val decksError by vm.decksError.collectAsStateWithLifecycle()
        DeckPickerSheet(
            count = total, decks = decks, error = decksError, initial = vm.lastDeckChoice,
            onRetry = vm::loadDecks, onDismiss = { pickingDeck = false },
        ) { target -> vm.addToDeck(target); pickingDeck = false }
    }
    if (confirmClear) {
        AlertDialog(
            onDismissRequest = { confirmClear = false },
            title = { Text("Clear ${total} scanned cards?") },
            text = { Text("They haven't been added to your collection yet. Export them first if you want to keep them.") },
            confirmButton = { TextButton(onClick = { vm.clear(); confirmClear = false }) { Text("Clear", color = Lotus.danger) } },
            dismissButton = { TextButton(onClick = { confirmClear = false }) { Text("Cancel") } },
        )
    }
}

@Composable
private fun CameraPreview(vm: ScanViewModel, onCamera: (Camera) -> Unit) {
    val context = LocalContext.current
    val owner = LocalLifecycleOwner.current
    val previewView = remember { PreviewView(context).apply { scaleType = PreviewView.ScaleType.FILL_CENTER } }
    val executor = remember { Executors.newSingleThreadExecutor() }
    var bound by remember { mutableStateOf<ProcessCameraProvider?>(null) }
    DisposableEffect(Unit) { onDispose { executor.shutdown() } }

    LaunchedEffect(owner) {
        val provider = withContext(Dispatchers.IO) { ProcessCameraProvider.getInstance(context).get() }
        fun selector() = ResolutionSelector.Builder()
            .setAspectRatioStrategy(AspectRatioStrategy.RATIO_16_9_FALLBACK_AUTO_STRATEGY)
            // 1080p keeps the collector line readable without making each frame expensive.
            .setResolutionStrategy(ResolutionStrategy(Size(1920, 1080), ResolutionStrategy.FALLBACK_RULE_CLOSEST_HIGHER_THEN_LOWER))
            .build()
        val preview = Preview.Builder().setResolutionSelector(selector()).build()
        preview.setSurfaceProvider(previewView.surfaceProvider)
        val analysis = ImageAnalysis.Builder()
            .setResolutionSelector(selector())
            .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
            .setOutputImageFormat(ImageAnalysis.OUTPUT_IMAGE_FORMAT_RGBA_8888)
            .build()
        // OpenCV has to be loaded before the pipeline exists
        vm.awaitReady()
        analysis.setAnalyzer(executor, vm.pipeline)
        // The viewport exists once the preview has been laid out. Sharing it
        // makes the analysis frames' cropRect match exactly what's on screen.
        while (previewView.viewPort == null) delay(16)
        val group = UseCaseGroup.Builder()
            .setViewPort(previewView.viewPort!!)
            .addUseCase(preview)
            .addUseCase(analysis)
            .build()
        provider.unbindAll()
        bound = provider
        onCamera(provider.bindToLifecycle(owner, CameraSelector.DEFAULT_BACK_CAMERA, group))
    }
    // Leaving the scanner: let go of the camera (and stop analysing frames).
    DisposableEffect(Unit) { onDispose { bound?.unbindAll() } }
    AndroidView({ previewView }, Modifier.fillMaxSize())
}

/**
 * Where to put the card: corner marks in a card-shaped frame while nothing's found, then the
 * outline of the card the scanner sees, coloured by how it's going.
 */
@Composable
private fun CardGuide(frame: FrameState) {
    val corners = frame.corners
    val guideAlpha by animateFloatAsState(if (corners == null) 1f else 0f, tween(180), label = "guide")
    val color by animateColorAsState(
        when (frame.phase) {
            Phase.HOLDING -> Green
            Phase.READING, Phase.CHECKING_PRINTING, Phase.STEADYING -> Gold
            Phase.UNKNOWN -> Red
            else -> Color.White
        },
        tween(150), label = "outline",
    )
    Canvas(Modifier.fillMaxSize()) {
        if (guideAlpha > 0f) {
            // Leaves room for the controls above and the status line below
            val h = (size.height - 230.dp.toPx()).coerceAtLeast(size.height * 0.5f)
            val w = minOf(size.width * 0.62f, h * CARD_ASPECT)
            val gh = w / CARD_ASPECT
            val left = (size.width - w) / 2
            val top = (size.height - gh) / 2 - 6.dp.toPx()
            val r = 18.dp.toPx()
            val arm = minOf(w, gh) * 0.16f
            val stroke = Stroke(width = 3.5.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round)
            val c = Color.White.copy(alpha = 0.9f * guideAlpha)
            drawRoundRect(Color.White.copy(alpha = 0.06f * guideAlpha), Offset(left, top), GSize(w, gh), CornerRadius(r))
            fun corner(x: Float, y: Float, sx: Float, sy: Float) {
                val p = Path().apply {
                    moveTo(x, y + sy * (r + arm))
                    lineTo(x, y + sy * r)
                    quadraticTo(x, y, x + sx * r, y)
                    lineTo(x + sx * (r + arm), y)
                }
                drawPath(p, c, style = stroke)
            }
            corner(left, top, 1f, 1f)
            corner(left + w, top, -1f, 1f)
            corner(left, top + gh, 1f, -1f)
            corner(left + w, top + gh, -1f, -1f)
        }
        corners ?: return@Canvas
        // The preview is FILL_CENTER scaled; the corners are 0..1 in the upright frame
        val fw = frame.frameAspect
        val scale = maxOf(size.width / fw, size.height)
        val ox = (size.width - fw * scale) / 2
        val oy = (size.height - scale) / 2
        val pts = corners.map { (x, y) -> Offset(ox + x * fw * scale, oy + y * scale) }
        val path = Path().apply {
            moveTo(pts[0].x, pts[0].y)
            pts.drop(1).forEach { lineTo(it.x, it.y) }
            close()
        }
        drawPath(path, color.copy(alpha = 0.16f))
        drawPath(path, color, style = Stroke(width = 3.dp.toPx(), join = StrokeJoin.Round))
    }
}

private data class Status(val text: String, val color: Color, val busy: Boolean = false)

/** One short line saying what the scanner is doing. Holding it shows the diagnostics. */
@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun StatusLine(phase: Phase, index: IndexStatus, granted: Boolean, onLongPress: () -> Unit, modifier: Modifier) {
    val s = when {
        !granted -> null
        index is IndexStatus.Missing -> null
        index !is IndexStatus.Ready -> Status("Getting the scanner ready", OnCamera, busy = true)
        else -> when (phase) {
            Phase.NO_INDEX -> Status("Starting the camera", OnCamera, busy = true)
            Phase.SEARCHING -> Status("Lay a card in the frame", OnCamera)
            Phase.STEADYING -> Status("Hold still", OnCamera)
            Phase.BLURRY -> Status("Too blurry. Add light or hold steady", Gold)
            Phase.READING -> Status("Reading the card", Gold, busy = true)
            Phase.CHECKING_PRINTING -> Status("Checking the printing", Gold, busy = true)
            Phase.HOLDING -> Status("Got it. Next card, or tap + for another copy", Green)
            Phase.UNKNOWN -> Status("Can't tell which card. Try less glare", Red)
        }
    } ?: return
    AnimatedContent(s, transitionSpec = { fadeIn(tween(120)) togetherWith fadeOut(tween(90)) }, modifier = modifier, label = "status") { st ->
        Row(
            Modifier.widthIn(max = 420.dp).clip(RoundedCornerShape(20.dp)).background(Scrim)
                .combinedClickable(onClick = {}, onLongClick = onLongPress)
                .padding(horizontal = 14.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (st.busy) CircularProgressIndicator(Modifier.size(14.dp), color = st.color, strokeWidth = 2.dp)
            else Box(Modifier.size(8.dp).clip(CircleShape).background(st.color))
            Text(
                st.text, color = st.color, fontSize = 14.sp, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis,
                modifier = Modifier.padding(start = 10.dp),
            )
        }
    }
}

@Composable
private fun RoundButton(onClick: () -> Unit, active: Boolean = false, enabled: Boolean = true, content: @Composable () -> Unit) {
    Box(
        Modifier.size(44.dp).clip(CircleShape).background(if (active) Gold else Scrim).clickable(enabled = enabled, onClick = onClick),
        Alignment.Center,
    ) { content() }
}

/** Foil mode: new scans are marked foil (where the printing comes in foil). */
@Composable
private fun FoilToggle(on: Boolean, compact: Boolean, onClick: () -> Unit) {
    Row(
        Modifier.height(44.dp).clip(RoundedCornerShape(22.dp)).background(if (on) FoilColor else Scrim)
            .clickable(onClick = onClick).padding(horizontal = if (compact) 12.dp else 14.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(LotusIcons.Foil, null, tint = if (on) Color.Black else OnCamera, modifier = Modifier.size(20.dp))
        Text(
            if (!compact && on) "Foil on" else "Foil",
            color = if (on) Color.Black else OnCamera, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, maxLines = 1,
            modifier = Modifier.padding(start = 6.dp),
        )
    }
}

@Composable
private fun PermissionPrompt(denied: Boolean, onAllow: () -> Unit, onSettings: () -> Unit, modifier: Modifier) {
    Column(modifier.padding(32.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Box(Modifier.size(72.dp).clip(CircleShape).background(Color(0x33E4A43F)), Alignment.Center) {
            Icon(LotusIcons.Camera, null, tint = Gold, modifier = Modifier.size(34.dp))
        }
        Text("Scan with the camera", color = OnCamera, fontSize = 18.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(top = 16.dp))
        Text(
            "Cards are recognised on the phone as you lay them down. Nothing is recorded.",
            color = TrayText2, fontSize = 14.sp, textAlign = TextAlign.Center, modifier = Modifier.padding(top = 6.dp),
        )
        Button(onClick = onAllow, modifier = Modifier.padding(top = 18.dp)) { Text("Allow camera") }
        if (denied) TextButton(onClick = onSettings) { Text("Open settings") }
    }
}

/** For tuning the scanner: what it last saw and read. Hidden unless asked for. */
@Composable
private fun Diagnostics(vm: ScanViewModel, frame: FrameState, index: IndexStatus, debug: DebugInfo?, modifier: Modifier) {
    val context = LocalContext.current
    Column(modifier.widthIn(max = 420.dp).clip(RoundedCornerShape(14.dp)).background(Color(0xE6000000)).padding(10.dp)) {
        Text(
            listOfNotNull(
                (index as? IndexStatus.Ready)?.let { "%,d printings · %.1f s".format(it.size, it.loadMillis / 1000.0) },
                frame.fps.takeIf { it > 0 }?.let { "%.0f fps".format(it) },
                frame.sharpness.takeIf { it > 0 }?.let { "sharp $it" },
            ).joinToString(" · ").ifEmpty { "No frames yet" },
            color = TrayText2, fontSize = 11.sp, maxLines = 1, overflow = TextOverflow.Ellipsis,
        )
        debug?.let { d ->
            Row(Modifier.padding(top = 6.dp)) {
                Image(d.thumb.asImageBitmap(), null, Modifier.width(72.dp).clip(RoundedCornerShape(4.dp)))
                Column(Modifier.padding(start = 8.dp)) {
                    Text(d.summary, color = OnCamera, fontSize = 11.sp, maxLines = 3, overflow = TextOverflow.Ellipsis)
                    Text("name: ${d.nameText.ifEmpty { "-" }}", color = TrayText2, fontSize = 11.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text("collector: ${d.collectorText.joinToString(" | ").ifEmpty { "-" }}", color = TrayText2, fontSize = 11.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    TextButton(onClick = {
                        val f = vm.saveDebugFrame()
                        Toast.makeText(context, f?.let { "Saved to $it" } ?: "Couldn't save", Toast.LENGTH_SHORT).show()
                    }, contentPadding = PaddingValues(horizontal = 0.dp)) { Text("Save frame") }
                }
            }
        }
    }
}

/** The scanned cards: newest large, the rest in a list, and what to do with them. */
@Composable
private fun Tray(
    session: List<ScannedCard>,
    upload: UploadState,
    narrow: Boolean,
    onFoil: (Long) -> Unit,
    onRemove: (Long) -> Unit,
    onCount: (Long, Int) -> Unit,
    onPick: (ScannedCard) -> Unit,
    onUndo: () -> Unit,
    onShare: () -> Unit,
    onClear: () -> Unit,
    onAdd: () -> Unit,
    onAddToDeck: () -> Unit,
    onRetry: () -> Unit,
    onDismissUpload: () -> Unit,
    diagnosticsItem: (() -> Unit)?,
    location: (@Composable () -> Unit)?,
    modifier: Modifier,
) {
    var menu by remember { mutableStateOf(false) }
    val total = session.sumOf { it.count }
    Column(modifier.clip(RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp)).background(TraySurface).navigationBarsPadding()) {
        Box(Modifier.fillMaxWidth().padding(top = 8.dp), Alignment.Center) {
            Box(Modifier.size(width = 36.dp, height = 4.dp).clip(RoundedCornerShape(2.dp)).background(TrayBorder))
        }
        Row(Modifier.fillMaxWidth().padding(start = 20.dp, end = 4.dp, top = 2.dp), verticalAlignment = Alignment.CenterVertically) {
            val review = session.count { it.needsReview }
            Text(
                if (session.isEmpty()) "Scanned cards" else "${total} scanned",
                color = OnCamera, fontSize = 17.sp, fontWeight = FontWeight.SemiBold, maxLines = 1,
            )
            if (review > 0) Text(
                "$review to check", color = Gold, fontSize = 12.sp, fontWeight = FontWeight.SemiBold, maxLines = 1,
                modifier = Modifier.padding(start = 8.dp).clip(RoundedCornerShape(8.dp)).background(Color(0x29E4A43F)).padding(horizontal = 7.dp, vertical = 2.dp),
            )
            Spacer(Modifier.weight(1f))
            IconButton(onClick = onUndo, enabled = session.isNotEmpty()) {
                Icon(LotusIcons.Undo, "Undo the last scan", tint = if (session.isNotEmpty()) OnCamera else TrayBorder)
            }
            Box {
                IconButton(onClick = { menu = true }) { Icon(Icons.Default.MoreVert, "More", tint = OnCamera) }
                DropdownMenu(expanded = menu, onDismissRequest = { menu = false }, containerColor = TrayRaised) {
                    DropdownMenuItem(text = { Text("Export as text") }, enabled = session.isNotEmpty(), onClick = { menu = false; onShare() })
                    DropdownMenuItem(text = { Text("Clear the list", color = if (session.isEmpty()) TrayMuted else Red) }, enabled = session.isNotEmpty(), onClick = { menu = false; onClear() })
                    diagnosticsItem?.let { toggle -> DropdownMenuItem(text = { Text("Scanner diagnostics") }, onClick = { menu = false; toggle() }) }
                }
            }
        }

        UploadBanner(upload, onRetry, onDismissUpload)

        Box(Modifier.weight(1f).fillMaxWidth()) {
            if (session.isEmpty()) {
                Column(Modifier.fillMaxSize().padding(horizontal = 28.dp), verticalArrangement = Arrangement.Center, horizontalAlignment = Alignment.CenterHorizontally) {
                    Text("Lay a card under the camera", color = OnCamera, fontSize = 15.sp, fontWeight = FontWeight.Medium, textAlign = TextAlign.Center)
                    Text(
                        "It's read as soon as it's still, no button needed. A plain mat that contrasts with the card's border works best.",
                        color = TrayMuted, fontSize = 13.sp, textAlign = TextAlign.Center, lineHeight = 18.sp, modifier = Modifier.padding(top = 4.dp),
                    )
                }
            } else {
                // New scans go on top; keep the newest in view instead of staying where the list was
                val listState = rememberLazyListState()
                val newest = session.first().key
                LaunchedEffect(newest) { listState.scrollToItem(0) }
                LazyColumn(Modifier.fillMaxSize(), state = listState, contentPadding = PaddingValues(bottom = 8.dp)) {
                    item(key = newest) { LatestCard(session.first(), onFoil, onPick, onRemove, onCount) }
                    items(session.drop(1), key = { it.key }) { c -> CardRow(c, onFoil, onPick, onRemove, onCount) }
                }
            }
        }

        if (session.isNotEmpty()) {
            val sending = upload == UploadState.Sending
            location?.invoke()
            Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 10.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                Button(onClick = onAdd, enabled = !sending, modifier = Modifier.weight(1f).height(48.dp)) {
                    Text(
                        when {
                            sending -> "Adding…"
                            narrow -> "Add ${total}"
                            total == 1 -> "Add 1 to collection"
                            else -> "Add ${total} to collection"
                        },
                        maxLines = 1, overflow = TextOverflow.Ellipsis,
                    )
                }
                FilledTonalButton(onClick = onAddToDeck, enabled = !sending, modifier = Modifier.height(48.dp)) { Text("To a deck", maxLines = 1) }
            }
        }
    }
}

/** How the last batch went: added, or saved on the phone to send later. */
@Composable
private fun UploadBanner(upload: UploadState, onRetry: () -> Unit, onDismiss: () -> Unit) {
    when (upload) {
        is UploadState.Waiting -> Row(
            Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp).clip(RoundedCornerShape(14.dp)).background(Color(0x29E4A43F)).padding(start = 14.dp, end = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text("${upload.count} cards saved on this phone. ${upload.message}.", color = OnCamera, fontSize = 13.sp, modifier = Modifier.weight(1f).padding(vertical = 8.dp))
            TextButton(onClick = onRetry) { Text("Retry") }
        }
        is UploadState.Sent -> Row(
            Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp).clip(RoundedCornerShape(14.dp)).background(Color(0x2234B27B))
                .clickable(onClick = onDismiss).padding(horizontal = 14.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(Modifier.size(8.dp).clip(CircleShape).background(Green))
            Text(upload.message, color = Green, fontSize = 13.sp, modifier = Modifier.padding(start = 10.dp))
        }
        else -> Unit
    }
}

@Composable
private fun LatestCard(c: ScannedCard, onFoil: (Long) -> Unit, onPick: (ScannedCard) -> Unit, onRemove: (Long) -> Unit, onCount: (Long, Int) -> Unit) {
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp).clip(RoundedCornerShape(18.dp)).background(TrayRaised)
            .clickable { onPick(c) }.padding(10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.width(62.dp).aspectRatio(CARD_ASPECT).clip(RoundedCornerShape(6.dp)).background(TrayBorder)) {
            AsyncImage(model = smallImage(c.imageUrl), contentDescription = c.cardName, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
        }
        Column(Modifier.weight(1f).padding(start = 12.dp)) {
            Text(c.cardName, color = OnCamera, fontSize = 16.sp, fontWeight = FontWeight.SemiBold, maxLines = 2, overflow = TextOverflow.Ellipsis, lineHeight = 20.sp)
            Text("${c.setCode.uppercase()} · #${c.collectorNumber}", color = TrayText2, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (c.needsReview) Text(
                if (c.printingCertain) "Unsure. Check it's the right card" else "Same art in several sets. Tap to check",
                color = Gold, fontSize = 12.sp, maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(top = 2.dp),
            )
        }
        Column(horizontalAlignment = Alignment.End, modifier = Modifier.padding(start = 8.dp)) {
            IconButton(onClick = { onRemove(c.key) }, modifier = Modifier.size(32.dp)) { Icon(Icons.Default.Close, "Remove ${c.cardName}", tint = TrayMuted, modifier = Modifier.size(18.dp)) }
            Spacer(Modifier.height(6.dp))
            FoilChip(c, onFoil)
            Spacer(Modifier.height(6.dp))
            CountStepper(c, onCount)
        }
    }
}

@Composable
private fun CardRow(c: ScannedCard, onFoil: (Long) -> Unit, onPick: (ScannedCard) -> Unit, onRemove: (Long) -> Unit, onCount: (Long, Int) -> Unit) {
    Row(
        Modifier.fillMaxWidth().clickable { onPick(c) }.padding(start = 20.dp, end = 8.dp, top = 6.dp, bottom = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(width = 30.dp, height = 42.dp).clip(RoundedCornerShape(4.dp)).background(TrayBorder)) {
            AsyncImage(model = smallImage(c.imageUrl), contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
        }
        Column(Modifier.weight(1f).padding(start = 12.dp)) {
            Text(c.cardName, color = OnCamera, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(
                "${c.setCode.uppercase()} · #${c.collectorNumber}" + if (c.needsReview) " · check" else "",
                color = if (c.needsReview) Gold else TrayMuted, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis,
            )
        }
        FoilChip(c, onFoil)
        Spacer(Modifier.width(6.dp))
        CountStepper(c, onCount)
        IconButton(onClick = { onRemove(c.key) }, modifier = Modifier.size(40.dp)) { Icon(Icons.Default.Close, "Remove ${c.cardName}", tint = TrayMuted, modifier = Modifier.size(18.dp)) }
    }
}

/** How many copies of this card: - and + around the number. Removing the card is the X. */
@Composable
private fun CountStepper(c: ScannedCard, onCount: (Long, Int) -> Unit) {
    Row(Modifier.height(30.dp).clip(RoundedCornerShape(15.dp)).border(1.dp, TrayBorder, RoundedCornerShape(15.dp)), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(30.dp).clickable(enabled = c.count > 1) { onCount(c.key, c.count - 1) }, Alignment.Center) {
            Text("\u2212", color = if (c.count > 1) OnCamera else TrayBorder, fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
        }
        Text("${c.count}", color = OnCamera, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, textAlign = TextAlign.Center, modifier = Modifier.widthIn(min = 18.dp))
        Box(Modifier.size(30.dp).clickable(enabled = c.count < 99) { onCount(c.key, c.count + 1) }, Alignment.Center) {
            Text("+", color = if (c.count < 99) OnCamera else TrayBorder, fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
        }
    }
}

/** Marks one scanned copy foil; greyed out when the printing has no foil. */
@Composable
private fun FoilChip(c: ScannedCard, onFoil: (Long) -> Unit) {
    val foilable = c.finishes and IndexEntry.FINISH_FOIL != 0
    val ink = when { c.foil -> Color.Black; foilable -> TrayText2; else -> TrayBorder }
    Row(
        Modifier.height(30.dp).clip(RoundedCornerShape(15.dp))
            .background(if (c.foil) FoilColor else Color.Transparent)
            .border(1.dp, if (c.foil) FoilColor else TrayBorder, RoundedCornerShape(15.dp))
            .clickable(enabled = foilable) { onFoil(c.key) }.padding(horizontal = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(LotusIcons.Foil, null, tint = ink, modifier = Modifier.size(14.dp))
        Text("Foil", fontSize = 12.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, color = ink, modifier = Modifier.padding(start = 4.dp))
    }
}

/** "Put them in [location]", when the account keeps track of storage locations. */
@Composable
private fun LocationRow(current: String, enabled: Boolean, options: List<Pair<String, () -> Unit>>) {
    var open by remember { mutableStateOf(false) }
    Row(Modifier.fillMaxWidth().padding(start = 20.dp, end = 16.dp, top = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        Text("Put them in", color = TrayText2, fontSize = 13.sp, maxLines = 1)
        Spacer(Modifier.width(10.dp))
        Box(Modifier.weight(1f)) {
            Row(
                Modifier.clip(RoundedCornerShape(12.dp)).background(TrayRaised).clickable(enabled = enabled) { open = true }
                    .padding(horizontal = 12.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(LotusIcons.Box, null, tint = TrayText2, modifier = Modifier.size(16.dp))
                Text(current, color = if (enabled) OnCamera else TrayMuted, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(start = 8.dp).weight(1f, fill = false))
                Icon(Icons.Default.ArrowDropDown, null, tint = TrayText2, modifier = Modifier.size(20.dp))
            }
            DropdownMenu(expanded = open, onDismissRequest = { open = false }, containerColor = TrayRaised) {
                options.forEach { (label, action) -> DropdownMenuItem(text = { Text(label) }, onClick = { open = false; action() }) }
            }
        }
    }
}

/** Other printings of a scanned card, closest picture match first. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun PrintingSheet(card: ScannedCard, printings: List<IndexEntry>, onDismiss: () -> Unit, onChoose: (IndexEntry) -> Unit) {
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true), containerColor = Lotus.surface) {
        Column(Modifier.fillMaxWidth()) {
            Text(card.cardName, color = Lotus.text, fontSize = 19.sp, fontWeight = FontWeight.SemiBold, maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(horizontal = 20.dp))
            Text(
                if (printings.size <= 1) "Only one printing" else "Pick the printing in front of you. Closest match first.",
                color = Lotus.muted, fontSize = 13.sp, modifier = Modifier.padding(horizontal = 20.dp, vertical = 2.dp),
            )
            LazyColumn(Modifier.fillMaxWidth().heightIn(max = 520.dp).padding(top = 8.dp), contentPadding = PaddingValues(start = 12.dp, end = 12.dp, bottom = 24.dp)) {
                items(printings, key = { "${it.scryfallId}-${it.face}" }) { p ->
                    val current = p.scryfallId.toString() == card.scryfallId
                    Row(
                        Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp))
                            .background(if (current) Lotus.goldSoft else Color.Transparent)
                            .clickable { onChoose(p) }.padding(8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        CardImage(p.imageUrl, "", Modifier.width(46.dp).aspectRatio(CARD_ASPECT), corner = 5, small = true)
                        Column(Modifier.weight(1f).padding(start = 12.dp)) {
                            Text("${p.setCode.uppercase()} · #${p.collectorNumber}", color = Lotus.text, fontSize = 15.sp, fontWeight = FontWeight.Medium)
                            val finishes = buildList {
                                if (p.finishes and IndexEntry.FINISH_NONFOIL != 0) add("Nonfoil")
                                if (p.finishes and IndexEntry.FINISH_FOIL != 0) add("Foil")
                                if (p.finishes and IndexEntry.FINISH_ETCHED != 0) add("Etched")
                            }
                            Text(finishes.joinToString(" · "), color = Lotus.muted, fontSize = 12.sp)
                        }
                        if (current) StatusPill("Chosen", Lotus.gold)
                    }
                }
            }
        }
    }
}
