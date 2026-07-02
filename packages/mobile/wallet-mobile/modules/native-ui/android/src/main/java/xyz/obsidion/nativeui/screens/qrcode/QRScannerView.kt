package xyz.obsidion.nativeui.screens.qrcode

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.Settings
import androidx.camera.core.Camera
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalLifecycleOwner
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import com.google.mlkit.vision.barcode.BarcodeScannerOptions
import com.google.mlkit.vision.barcode.BarcodeScanning
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.common.InputImage
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import xyz.obsidion.nativeui.components.GlassCircleButton
import xyz.obsidion.nativeui.components.SFSymbol
import xyz.obsidion.nativeui.theme.AppFonts
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.AppTypography
import xyz.obsidion.nativeui.theme.scaleClickable

/**
 * Kotlin port of ios/Screens/QRCode/QRScannerView.swift.
 *
 * Full-screen QR scanner. AVCaptureSession + AVCaptureMetadataOutput become
 * CameraX (Preview + ImageAnalysis) + ML Kit barcode scanning; the
 * gradient-bracket viewfinder, sweep line, "Scanned" confirmation, torch
 * toggle, and permission-denied/restricted states mirror the Swift layout.
 */

// MARK: - Permission + capture state

enum class QRScannerState {
    Preparing,
    Live,
    Scanned,
    Denied,
    Restricted,
}

private const val CAMERA_PERMISSION_REQUEST_CODE = 0xC0DE

@Composable
fun QRScannerView(
    onClose: () -> Unit = {},
    onScanResult: (String) -> Unit = {},
) {
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    val haptics = LocalHapticFeedback.current
    val scope = rememberCoroutineScope()

    var state by remember { mutableStateOf(QRScannerState.Preparing) }
    var torchAvailable by remember { mutableStateOf(false) }
    var flashOn by remember { mutableStateOf(false) }
    var camera by remember { mutableStateOf<Camera?>(null) }
    var permissionRequested by remember { mutableStateOf(false) }
    val hasScanned = remember { java.util.concurrent.atomic.AtomicBoolean(false) }
    val currentOnScanResult by rememberUpdatedState(onScanResult)

    val frameSize = 277.dp

    fun hasCameraPermission(): Boolean =
        ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) ==
            PackageManager.PERMISSION_GRANTED

    // The iOS authorizationStatus switch: granted → live; not-determined →
    // request via the current activity; no activity to ask → denied.
    LaunchedEffect(Unit) {
        if (hasCameraPermission()) {
            state = QRScannerState.Live
        } else {
            val activity = context.findActivity()
            if (activity != null) {
                permissionRequested = true
                ActivityCompat.requestPermissions(
                    activity,
                    arrayOf(Manifest.permission.CAMERA),
                    CAMERA_PERMISSION_REQUEST_CODE,
                )
            } else {
                state = QRScannerState.Denied
            }
        }
    }

    // The permission dialog (and the Settings round-trip from the denied
    // state) pauses/resumes the host activity — re-evaluate on each resume.
    DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) {
                if (hasCameraPermission()) {
                    if (state == QRScannerState.Preparing || state == QRScannerState.Denied) {
                        state = QRScannerState.Live
                    }
                } else if (permissionRequested && state == QRScannerState.Preparing) {
                    state = QRScannerState.Denied
                }
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }

    // Torch follows the toggle; force it off on teardown (mirrors `stop()`).
    LaunchedEffect(flashOn, camera) {
        camera?.cameraControl?.enableTorch(flashOn)
    }

    Box(modifier = Modifier.fillMaxSize().background(Color.Black)) {
        if (state == QRScannerState.Live || state == QRScannerState.Scanned) {
            CameraLayer(
                onCameraReady = { cam ->
                    camera = cam
                    torchAvailable = cam.cameraInfo.hasFlashUnit()
                },
                onBindFailed = { state = QRScannerState.Restricted },
                onQrFound = { payload ->
                    if (hasScanned.compareAndSet(false, true)) {
                        state = QRScannerState.Scanned
                        haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                        scope.launch {
                            delay(700)
                            currentOnScanResult(payload)
                        }
                    }
                },
                modifier = Modifier.fillMaxSize(),
            )

            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .background(
                        Color.Black.copy(alpha = if (state == QRScannerState.Scanned) 0.7f else 0.35f),
                    ),
            )

            Box(modifier = Modifier.align(Alignment.Center).size(frameSize)) {
                if (state == QRScannerState.Live) {
                    ScanFrame()
                } else {
                    ScannedFrame()
                }
            }
        } else if (state == QRScannerState.Denied) {
            Box(
                modifier = Modifier.align(Alignment.Center).padding(horizontal = 32.dp),
            ) {
                DeniedState(onOpenSettings = { openAppSettings(context) })
            }
        } else if (state == QRScannerState.Restricted) {
            Box(
                modifier = Modifier.align(Alignment.Center).padding(horizontal = 32.dp),
            ) {
                RestrictedState()
            }
        }

        // Top nav — close (left) + torch toggle (right, live only).
        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp)
                .padding(top = 60.dp),
        ) {
            GlassCircleButton(onClick = onClose) {
                SFSymbol(name = "xmark", tint = Color.White, fontSize = 15.sp)
            }

            Spacer(modifier = Modifier.weight(1f))

            if (state == QRScannerState.Live && torchAvailable) {
                FlashToggleButton(isOn = flashOn, action = { flashOn = !flashOn })
            }
        }
    }
}

// MARK: - CameraX <-> ML Kit

/**
 * Hosts the CameraX [PreviewView] and binds Preview + ImageAnalysis (ML Kit
 * QR-only barcode scanner) to the composition's lifecycle owner — the
 * Compose/Android analogue of the AVCaptureSession + metadata-output delegate.
 */
@Composable
private fun CameraLayer(
    onCameraReady: (Camera) -> Unit,
    onBindFailed: () -> Unit,
    onQrFound: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val lifecycleOwner = LocalLifecycleOwner.current
    val currentOnCameraReady by rememberUpdatedState(onCameraReady)
    val currentOnBindFailed by rememberUpdatedState(onBindFailed)
    val currentOnQrFound by rememberUpdatedState(onQrFound)
    var cameraProvider by remember { mutableStateOf<ProcessCameraProvider?>(null) }

    AndroidView(
        factory = { ctx ->
            val previewView = PreviewView(ctx).apply {
                scaleType = PreviewView.ScaleType.FILL_CENTER
            }

            val providerFuture = ProcessCameraProvider.getInstance(ctx)
            providerFuture.addListener(
                {
                    val provider = runCatching { providerFuture.get() }.getOrNull()
                    if (provider == null) {
                        currentOnBindFailed()
                        return@addListener
                    }
                    cameraProvider = provider

                    val preview = Preview.Builder().build().also {
                        it.setSurfaceProvider(previewView.surfaceProvider)
                    }

                    val scanner = BarcodeScanning.getClient(
                        BarcodeScannerOptions.Builder()
                            .setBarcodeFormats(Barcode.FORMAT_QR_CODE)
                            .build(),
                    )
                    val analysis = ImageAnalysis.Builder()
                        .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                        .build()
                    analysis.setAnalyzer(ContextCompat.getMainExecutor(ctx)) { imageProxy ->
                        processImageProxy(scanner, imageProxy, currentOnQrFound)
                    }

                    try {
                        provider.unbindAll()
                        val cam = provider.bindToLifecycle(
                            lifecycleOwner,
                            CameraSelector.DEFAULT_BACK_CAMERA,
                            preview,
                            analysis,
                        )
                        currentOnCameraReady(cam)
                    } catch (e: Exception) {
                        currentOnBindFailed()
                    }
                },
                ContextCompat.getMainExecutor(ctx),
            )

            previewView
        },
        modifier = modifier,
    )

    DisposableEffect(Unit) {
        onDispose { cameraProvider?.unbindAll() }
    }
}

@androidx.annotation.OptIn(androidx.camera.core.ExperimentalGetImage::class)
private fun processImageProxy(
    scanner: com.google.mlkit.vision.barcode.BarcodeScanner,
    imageProxy: ImageProxy,
    onQrFound: (String) -> Unit,
) {
    val mediaImage = imageProxy.image
    if (mediaImage == null) {
        imageProxy.close()
        return
    }
    val input = InputImage.fromMediaImage(mediaImage, imageProxy.imageInfo.rotationDegrees)
    scanner.process(input)
        .addOnSuccessListener { barcodes ->
            val payload = barcodes.firstOrNull { !it.rawValue.isNullOrEmpty() }?.rawValue
            if (!payload.isNullOrEmpty()) onQrFound(payload)
        }
        .addOnCompleteListener { imageProxy.close() }
}

// MARK: - Viewfinder frame

private const val BRACKET_ARM_LENGTH = 48f
private const val BRACKET_LINE_WIDTH = 4f
private const val BRACKET_CORNER_RADIUS = 8f

@Composable
private fun ScanFrame() {
    Box(modifier = Modifier.fillMaxSize().clipToBounds()) {
        ScanCornerBrackets()

        // Sinusoidal sweep 0 → 1 → 0 with easeInOut characteristics — the
        // TimelineView drive on iOS becomes an infinite reversing tween.
        val transition = rememberInfiniteTransition(label = "scanSweep")
        val progress by transition.animateFloat(
            initialValue = 0f,
            targetValue = 1f,
            animationSpec = infiniteRepeatable(
                animation = tween(durationMillis = 1800, easing = androidx.compose.animation.core.FastOutSlowInEasing),
                repeatMode = RepeatMode.Reverse,
            ),
            label = "scanSweepProgress",
        )

        val frame = 277.dp
        Box(
            modifier = Modifier
                .align(Alignment.Center)
                .offset {
                    val frameW = frame.toPx()
                    IntOffset(((progress - 0.5f) * frameW).toInt(), 0)
                }
                .width(32.dp)
                .height(frame),
        ) {
            ScanLine()
        }
    }
}

@Composable
private fun ScannedFrame() {
    Box(modifier = Modifier.fillMaxSize()) {
        ScanCornerBrackets()

        Column(
            verticalArrangement = Arrangement.spacedBy(16.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            modifier = Modifier.align(Alignment.Center),
        ) {
            BasicText(
                text = "✓",
                style = TextStyle(
                    fontSize = 72.sp,
                    fontWeight = FontWeight.SemiBold,
                    brush = AppTheme.purpleCyanGradient,
                ),
            )

            BasicText(
                text = "Scanned",
                style = AppTypography.appSectionHead.copy(color = Color.White),
            )
        }
    }
}

/** Four gradient corner brackets of the 277dp viewfinder square. */
@Composable
private fun ScanCornerBrackets() {
    Canvas(modifier = Modifier.fillMaxSize()) {
        val arm = BRACKET_ARM_LENGTH.dp.toPx()
        val r = BRACKET_CORNER_RADIUS.dp.toPx()
        val strokeWidth = BRACKET_LINE_WIDTH.dp.toPx()
        val w = size.width
        val h = size.height
        val stroke = Stroke(width = strokeWidth, cap = StrokeCap.Round, join = StrokeJoin.Round)

        fun bracketBrush(left: Float, right: Float) = Brush.linearGradient(
            colors = listOf(AppTheme.purpleAccent, AppTheme.cyanAccent),
            start = Offset(left, 0f),
            end = Offset(right, 0f),
        )

        // Top-left
        val tl = Path().apply {
            moveTo(0f, arm)
            lineTo(0f, r)
            arcTo(androidx.compose.ui.geometry.Rect(0f, 0f, 2 * r, 2 * r), 180f, 90f, false)
            lineTo(arm, 0f)
        }
        drawPath(tl, bracketBrush(0f, arm), style = stroke)

        // Top-right
        val tr = Path().apply {
            moveTo(w - arm, 0f)
            lineTo(w - r, 0f)
            arcTo(androidx.compose.ui.geometry.Rect(w - 2 * r, 0f, w, 2 * r), 270f, 90f, false)
            lineTo(w, arm)
        }
        drawPath(tr, bracketBrush(w - arm, w), style = stroke)

        // Bottom-right
        val br = Path().apply {
            moveTo(w, h - arm)
            lineTo(w, h - r)
            arcTo(androidx.compose.ui.geometry.Rect(w - 2 * r, h - 2 * r, w, h), 0f, 90f, false)
            lineTo(w - arm, h)
        }
        drawPath(br, bracketBrush(w - arm, w), style = stroke)

        // Bottom-left
        val bl = Path().apply {
            moveTo(arm, h)
            lineTo(r, h)
            arcTo(androidx.compose.ui.geometry.Rect(0f, h - 2 * r, 2 * r, h), 90f, 90f, false)
            lineTo(0f, h - arm)
        }
        drawPath(bl, bracketBrush(0f, arm), style = stroke)
    }
}

/**
 * Two-layer scan beam (Figma `Scan`): a soft violet glow fading trailing-edge
 * right, plus a sharp 2dp leading-edge line with a vertical violet→cyan
 * gradient.
 */
@Composable
private fun ScanLine() {
    Box(modifier = Modifier.fillMaxSize()) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(
                    Brush.horizontalGradient(
                        colors = listOf(
                            Color(0xFFA000FF).copy(alpha = 0.5f),
                            Color(0xFF0099FF).copy(alpha = 0f),
                        ),
                    ),
                ),
        )

        Box(
            modifier = Modifier
                .align(Alignment.CenterStart)
                .width(2.dp)
                .fillMaxSize()
                .background(
                    Brush.verticalGradient(
                        colors = listOf(Color(0xFFAD33FF), Color(0xFF0396FF)),
                    ),
                ),
        )
    }
}

// MARK: - Flash toggle

@Composable
private fun FlashToggleButton(isOn: Boolean, action: () -> Unit) {
    val background = if (isOn) {
        AppTheme.purpleCyanGradient
    } else {
        Brush.horizontalGradient(
            colors = listOf(
                AppTheme.purpleAccent.copy(alpha = 0.15f),
                AppTheme.cyanAccent.copy(alpha = 0.15f),
            ),
        )
    }

    Box(
        modifier = Modifier
            .size(40.dp)
            .clip(CircleShape)
            .background(background)
            .border(1.dp, Color.White.copy(alpha = if (isOn) 0f else 0.1f), CircleShape)
            .scaleClickable(onClick = action),
        contentAlignment = Alignment.Center,
    ) {
        BoltIcon(slashed = !isOn, modifier = Modifier.size(16.dp))
    }
}

/** Minimal lightning-bolt glyph; slashed variant mirrors `bolt.slash.fill`. */
@Composable
private fun BoltIcon(slashed: Boolean, modifier: Modifier = Modifier) {
    Canvas(modifier = modifier) {
        val w = size.width
        val h = size.height
        val bolt = Path().apply {
            moveTo(0.58f * w, 0f)
            lineTo(0.18f * w, 0.58f * h)
            lineTo(0.44f * w, 0.58f * h)
            lineTo(0.40f * w, 1f * h)
            lineTo(0.82f * w, 0.40f * h)
            lineTo(0.55f * w, 0.40f * h)
            lineTo(0.60f * w, 0f)
            close()
        }
        drawPath(bolt, Color.White)

        if (slashed) {
            drawLine(
                color = Color.White,
                start = Offset(0.05f * w, 0.05f * h),
                end = Offset(0.95f * w, 0.95f * h),
                strokeWidth = 0.09f * w,
                cap = StrokeCap.Round,
            )
        }
    }
}

// MARK: - Denied / restricted states

@Composable
private fun DeniedState(onOpenSettings: () -> Unit) {
    Column(
        verticalArrangement = Arrangement.spacedBy(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        modifier = Modifier.fillMaxWidth(),
    ) {
        VideoSlashIcon(modifier = Modifier.size(44.dp))

        Column(
            verticalArrangement = Arrangement.spacedBy(8.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            BasicText(
                text = "Camera access is off",
                style = TextStyle(
                    fontFamily = AppFonts.inter,
                    fontSize = 22.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = Color.White,
                    textAlign = TextAlign.Center,
                ),
            )
            BasicText(
                text = "Turn it on in Settings to scan QR codes.",
                style = TextStyle(
                    fontFamily = AppFonts.inter,
                    fontSize = 15.sp,
                    color = Color.White.copy(alpha = 0.6f),
                    textAlign = TextAlign.Center,
                ),
            )
        }

        BasicText(
            text = "Open Settings",
            style = AppTypography.appCardTitle.copy(color = Color.White),
            modifier = Modifier
                .clip(CircleShape)
                .background(AppTheme.purpleCyanGradient)
                .scaleClickable(onClick = onOpenSettings)
                .padding(horizontal = 28.dp, vertical = 14.dp),
        )
    }
}

@Composable
private fun RestrictedState() {
    Column(
        verticalArrangement = Arrangement.spacedBy(16.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        modifier = Modifier.fillMaxWidth(),
    ) {
        VideoSlashIcon(modifier = Modifier.size(44.dp))

        BasicText(
            text = "Camera is unavailable on this device.",
            style = TextStyle(
                fontFamily = AppFonts.inter,
                fontSize = 17.sp,
                fontWeight = FontWeight.Medium,
                color = Color.White,
                textAlign = TextAlign.Center,
            ),
        )
    }
}

/** Minimal `video.slash.fill` glyph — camera body + lens wedge + slash. */
@Composable
private fun VideoSlashIcon(modifier: Modifier = Modifier) {
    Canvas(modifier = modifier) {
        val w = size.width
        val h = size.height
        val tint = Color.White.copy(alpha = 0.8f)

        // Camera body
        val body = Path().apply {
            addRoundRect(
                androidx.compose.ui.geometry.RoundRect(
                    left = 0.05f * w,
                    top = 0.28f * h,
                    right = 0.62f * w,
                    bottom = 0.72f * h,
                    radiusX = 0.08f * w,
                    radiusY = 0.08f * h,
                ),
            )
        }
        drawPath(body, tint)

        // Lens wedge
        val wedge = Path().apply {
            moveTo(0.68f * w, 0.44f * h)
            lineTo(0.95f * w, 0.30f * h)
            lineTo(0.95f * w, 0.70f * h)
            lineTo(0.68f * w, 0.56f * h)
            close()
        }
        drawPath(wedge, tint)

        // Slash
        drawLine(
            color = Color.Black,
            start = Offset(0.10f * w, 0.10f * h),
            end = Offset(0.90f * w, 0.90f * h),
            strokeWidth = 0.16f * w,
            cap = StrokeCap.Round,
        )
        drawLine(
            color = tint,
            start = Offset(0.12f * w, 0.14f * h),
            end = Offset(0.88f * w, 0.90f * h),
            strokeWidth = 0.07f * w,
            cap = StrokeCap.Round,
        )
    }
}

// MARK: - Helpers

private fun openAppSettings(context: Context) {
    val intent = Intent(
        Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
        Uri.fromParts("package", context.packageName, null),
    ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    runCatching { context.startActivity(intent) }
}

internal tailrec fun Context.findActivity(): Activity? = when (this) {
    is Activity -> this
    is ContextWrapper -> baseContext.findActivity()
    else -> null
}
