package xyz.obsidion.nativeui.screens.qrcode

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectVerticalDragGestures
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import xyz.obsidion.nativeui.R
import xyz.obsidion.nativeui.components.SheetSurface
import xyz.obsidion.nativeui.shapes.IconShape
import xyz.obsidion.nativeui.shapes.IconShapes
import xyz.obsidion.nativeui.theme.AppFonts
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.CopyFeedbackButton
import xyz.obsidion.nativeui.theme.scaleClickable

/**
 * Kotlin port of ios/Screens/QRCode/QRCodeView.swift.
 *
 * "Share link to get paid" bottom sheet, reused on Profile and Contacts.
 * Drawn as a custom overlay (dark scrim + slide-up card + drag-to-dismiss) so
 * the host screen mounted behind it shows through the dimmed scrim. The
 * "Scan instead" CTA presents the full-screen [QRScannerView].
 */
@Composable
fun QRCodeView(
    /** Drives the present/dismiss animation; the Expo host stays mounted. */
    visible: Boolean,
    payload: String,
    displayLabel: String? = null,
    /** Called after the dismiss animation completes so React can flip state. */
    onDismiss: () -> Unit,
    onShare: () -> Unit = {},
    onCopy: () -> Unit = {},
    onScanResult: (String) -> Unit = {},
) {
    val density = LocalDensity.current
    val screenHeightPx = with(density) { LocalConfiguration.current.screenHeightDp.dp.toPx() }

    val scrimOpacity = remember { Animatable(0f) }
    val sheetOffset = remember { Animatable(screenHeightPx) }
    var dragOffset by remember { mutableFloatStateOf(0f) }
    var pendingDismissJob by remember { mutableStateOf<Job?>(null) }
    var showingScanner by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()

    fun animateDismiss() {
        pendingDismissJob?.cancel()
        scope.launch { scrimOpacity.animateTo(0f, tween(200)) }
        scope.launch {
            sheetOffset.animateTo(
                screenHeightPx,
                spring(dampingRatio = 0.95f, stiffness = Spring.StiffnessMediumLow),
            )
            dragOffset = 0f
        }
        pendingDismissJob = scope.launch {
            delay(350)
            onDismiss()
        }
    }

    LaunchedEffect(visible) {
        if (visible) {
            pendingDismissJob?.cancel()
            pendingDismissJob = null
            launch { scrimOpacity.animateTo(0.75f, tween(300)) }
            launch {
                sheetOffset.animateTo(0f, spring(dampingRatio = 0.92f, stiffness = Spring.StiffnessMediumLow))
            }
        } else if (scrimOpacity.value > 0f) {
            animateDismiss()
        }
    }

    val interactive = scrimOpacity.value > 0f

    Box(modifier = Modifier.fillMaxSize()) {
        // Scrim dims the host (Profile / Contacts) mounted behind this overlay.
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(Color(0xFF030303).copy(alpha = scrimOpacity.value))
                .then(
                    if (interactive) {
                        Modifier.clickable(
                            interactionSource = remember { MutableInteractionSource() },
                            indication = null,
                        ) { animateDismiss() }
                    } else {
                        Modifier
                    },
                ),
        )

        Column(
            verticalArrangement = Arrangement.Bottom,
            modifier = Modifier.fillMaxSize(),
        ) {
            Box(
                modifier = Modifier
                    // Float above the bottom (rounded all corners, side +
                    // bottom margins) rather than docking flush.
                    .padding(horizontal = 24.dp)
                    .navigationBarsPadding()
                    .padding(bottom = 24.dp)
                    .graphicsLayer { translationY = sheetOffset.value + maxOf(dragOffset, 0f) }
                    .pointerInput(interactive) {
                        var total = 0f
                        detectVerticalDragGestures(
                            onDragStart = { total = 0f },
                            onVerticalDrag = { _, dragAmount ->
                                if (!interactive) return@detectVerticalDragGestures
                                total += dragAmount
                                if (total > 0f) dragOffset = total
                            },
                            onDragEnd = {
                                if (!interactive) return@detectVerticalDragGestures
                                if (dragOffset > with(density) { 100.dp.toPx() }) {
                                    animateDismiss()
                                } else {
                                    dragOffset = 0f
                                }
                            },
                            onDragCancel = { dragOffset = 0f },
                        )
                    },
            ) {
                QRShareSheetContent(
                    payload = payload,
                    displayLabel = displayLabel,
                    onShare = onShare,
                    onCopy = onCopy,
                    onScanInstead = { showingScanner = true },
                )
            }
        }

        // Full-screen scanner cover — the Compose analogue of `.fullScreenCover`.
        if (showingScanner) {
            Box(modifier = Modifier.fillMaxSize()) {
                QRScannerView(
                    onClose = { showingScanner = false },
                    onScanResult = { scanned ->
                        showingScanner = false
                        onScanResult(scanned)
                    },
                )
            }
        }
    }
}

// MARK: - Sheet content

@Composable
private fun QRShareSheetContent(
    payload: String,
    displayLabel: String?,
    onShare: () -> Unit,
    onCopy: () -> Unit,
    onScanInstead: () -> Unit,
) {
    SheetSurface {
        Column(modifier = Modifier.fillMaxWidth()) {
            // Clear the floating drag handle (overlaid 8dp from the top).
            Spacer(modifier = Modifier.height(25.dp))

            Column(
                verticalArrangement = Arrangement.spacedBy(20.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 24.dp)
                    .padding(top = 4.dp, bottom = 24.dp),
            ) {
                Column(
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    BasicText(
                        text = "Share link to get paid",
                        style = TextStyle(
                            fontFamily = AppFonts.sen,
                            fontSize = 24.sp,
                            fontWeight = FontWeight.Bold,
                            letterSpacing = 0.3.sp,
                            textAlign = TextAlign.Center,
                            brush = Brush.horizontalGradient(
                                colors = listOf(Color.White, Color(0xFFDEDEDE)),
                            ),
                        ),
                    )

                    BasicText(
                        text = "Scan to get paid by anyone, even if they are not on zk.money",
                        style = TextStyle(
                            fontFamily = AppFonts.sen,
                            fontSize = 14.sp,
                            color = AppTheme.secondaryText,
                            textAlign = TextAlign.Center,
                        ),
                    )
                }

                QRCodeCard(
                    payload = payload,
                    displayLabel = displayLabel,
                    onCopy = onCopy,
                    invert = true,
                    correctionLevel = "M",
                )

                ShareCopyRow(onShare = onShare, onCopy = onCopy)

                ScanInsteadButton(onScanInstead = onScanInstead)
            }
        }
    }
}

/**
 * Mirrors the Share / Copy-link row on the paylink result screen: glass
 * "Share" + gradient "Copy link".
 * Asset mapping: iOS imagesets "icon-share-forward-2-line" /
 * "icon-file-copy-line" → R.drawable.icon_share_forward_2_line /
 * R.drawable.icon_file_copy_line.
 */
@Composable
private fun ShareCopyRow(onShare: () -> Unit, onCopy: () -> Unit) {
    val labelStyle = TextStyle(
        fontFamily = AppFonts.sen,
        fontSize = 18.sp,
        fontWeight = FontWeight.SemiBold,
        color = Color.White,
    )

    Row(
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Row(
            horizontalArrangement = Arrangement.spacedBy(4.dp),
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier
                .weight(1f)
                .height(56.dp)
                .clip(CircleShape)
                .background(Color.White.copy(alpha = 0.1f))
                .border(1.dp, Color.White.copy(alpha = 0.1f), CircleShape)
                .scaleClickable(onClick = onShare),
        ) {
            Spacer(modifier = Modifier.weight(1f))
            Image(
                painter = painterResource(R.drawable.icon_share_forward_2_line),
                contentDescription = null,
                colorFilter = ColorFilter.tint(Color.White),
                modifier = Modifier.size(24.dp),
            )
            BasicText(text = "Share", style = labelStyle)
            Spacer(modifier = Modifier.weight(1f))
        }

        CopyFeedbackButton(
            action = onCopy,
            modifier = Modifier.weight(1f),
        ) { copied ->
            Row(
                horizontalArrangement = Arrangement.spacedBy(4.dp),
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier
                    .fillMaxWidth()
                    .height(56.dp)
                    .clip(CircleShape)
                    .background(AppTheme.purpleCyanGradient),
            ) {
                Spacer(modifier = Modifier.weight(1f))
                if (copied) {
                    BasicText(
                        text = "✓",
                        style = TextStyle(
                            fontSize = 20.sp,
                            fontWeight = FontWeight.SemiBold,
                            color = Color.White,
                        ),
                    )
                } else {
                    Image(
                        painter = painterResource(R.drawable.icon_file_copy_line),
                        contentDescription = null,
                        colorFilter = ColorFilter.tint(Color.White),
                        modifier = Modifier.size(24.dp),
                    )
                }
                BasicText(text = if (copied) "Copied!" else "Copy link", style = labelStyle)
                Spacer(modifier = Modifier.weight(1f))
            }
        }
    }
}

/** "Paying someone? Scan instead →" — opens the full-screen QR scanner. */
@Composable
private fun ScanInsteadButton(onScanInstead: () -> Unit) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier.clickable(
            interactionSource = remember { MutableInteractionSource() },
            indication = null,
            onClick = onScanInstead,
        ),
    ) {
        val base = TextStyle(fontFamily = AppFonts.sen, fontSize = 14.sp)
        BasicText(
            text = "Paying someone? ",
            style = base.copy(color = AppTheme.secondaryText),
        )
        BasicText(
            text = "Scan instead",
            style = base.copy(color = Color.White, fontWeight = FontWeight.SemiBold),
        )
        IconShape(
            path = IconShapes::arrowRightShapePath,
            tint = Color.White,
            modifier = Modifier.size(13.dp),
        )
    }
}
