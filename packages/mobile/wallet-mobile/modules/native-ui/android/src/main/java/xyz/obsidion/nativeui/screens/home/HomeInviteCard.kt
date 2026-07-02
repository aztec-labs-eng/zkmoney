package xyz.obsidion.nativeui.screens.home

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.zIndex
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import xyz.obsidion.nativeui.components.RectCorner
import xyz.obsidion.nativeui.components.RoundedCornersShape
import xyz.obsidion.nativeui.components.SFSymbol
import xyz.obsidion.nativeui.shapes.IconShape
import xyz.obsidion.nativeui.shapes.IconShapes
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.AppTypography
import xyz.obsidion.nativeui.theme.scaleClickable

/** Mirrors the iOS `InvitePage` struct. */
data class InvitePage(
    val message: String,
    val ctaTitle: String,
)

private data class LeavingCard(val idx: Int, val direction: Int)

private const val CARD_HEIGHT = 110
private const val SWIPE_THRESHOLD = 100f // dp
private const val EXIT_TRAVEL = 700f // dp
private const val EXIT_DURATION_MS = 350
private const val RETURN_FADE_MS = 220

/**
 * Kotlin port of ios/Screens/Home/HomeInviteCard.swift — the swipeable
 * stacked deck of invite/verify/recovery cards with a dot indicator.
 *
 * The slot keyframe math (offsetY / scale / inset / opacity per stack slot,
 * interpolated by drag progress) is a direct transcription of the Swift
 * `appearance(forPageAt:)` helpers. The exit / settle choreography uses a
 * dedicated Animatable for the leaving card's X, then fades the card back
 * into its new stack slot, mirroring the iOS `performSwap` timeline.
 */
@Composable
fun HomeInviteCard(
    pages: List<InvitePage>,
    onInviteTap: (Int) -> Unit,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val density = LocalDensity.current
    val scope = rememberCoroutineScope()

    var currentIndex by remember { mutableIntStateOf(0) }
    val dragOffset = remember { Animatable(0f) } // px
    val exitX = remember { Animatable(0f) } // px, leaving card only
    var leavingCard by remember { mutableStateOf<LeavingCard?>(null) }
    var settlingCardIdx by remember { mutableStateOf<Int?>(null) }

    val swipeThresholdPx = with(density) { SWIPE_THRESHOLD.dp.toPx() }
    val exitTravelPx = with(density) { EXIT_TRAVEL.dp.toPx() }

    fun performSwap(direction: Int) {
        if (leavingCard != null) return
        val outgoing = currentIndex
        scope.launch {
            exitX.snapTo(dragOffset.value)
            leavingCard = LeavingCard(idx = outgoing, direction = direction)
            currentIndex = (currentIndex + direction + pages.size) % pages.size
            dragOffset.snapTo(0f)

            exitX.animateTo(
                targetValue = if (direction > 0) -exitTravelPx else exitTravelPx,
                animationSpec = tween(EXIT_DURATION_MS, easing = FastOutSlowInEasing),
            )
            delay(50)
            // Once the outgoing card has flown off-screen, snap it back to its
            // new stack slot invisibly, then fade it in to its peek opacity so
            // the deck cyclically rejoins without a visible return flight.
            settlingCardIdx = outgoing
            leavingCard = null
            exitX.snapTo(0f)
            delay(RETURN_FADE_MS.toLong())
            settlingCardIdx = null
        }
    }

    Column(
        verticalArrangement = Arrangement.spacedBy(8.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        modifier = modifier.fillMaxWidth(),
    ) {
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .height((CARD_HEIGHT + 40).dp)
                .pointerInput(pages.size) {
                    detectHorizontalDragGestures(
                        onHorizontalDrag = { _, dragAmount ->
                            if (leavingCard == null) {
                                scope.launch { dragOffset.snapTo(dragOffset.value + dragAmount) }
                            }
                        },
                        onDragEnd = {
                            if (leavingCard != null) return@detectHorizontalDragGestures
                            val releaseThreshold = swipeThresholdPx * 0.35f
                            when {
                                dragOffset.value < -releaseThreshold -> performSwap(1)
                                dragOffset.value > releaseThreshold -> performSwap(-1)
                                else -> scope.launch {
                                    dragOffset.animateTo(0f, spring(dampingRatio = 0.85f))
                                }
                            }
                        },
                        onDragCancel = {
                            scope.launch { dragOffset.animateTo(0f, spring(dampingRatio = 0.85f)) }
                        },
                    )
                },
        ) {
            pages.indices.forEach { idx ->
                InviteDeckCard(
                    page = pages[idx],
                    index = idx,
                    pageCount = pages.size,
                    currentIndex = currentIndex,
                    dragOffsetPx = dragOffset.value,
                    swipeThresholdPx = swipeThresholdPx,
                    exitXPx = exitX.value,
                    leavingCard = leavingCard,
                    settling = settlingCardIdx == idx,
                    onInviteTap = onInviteTap,
                    onDismiss = onDismiss,
                )
            }
        }

        DotIndicator(count = pages.size, activeIndex = currentIndex)
    }
}

// MARK: - Slot keyframes (transcribed from the Swift helpers)

private data class Keyframe(
    val offsetY: Float, // dp
    val scale: Float,
    val inset: Float, // dp
    val opacity: Float,
)

private fun keyframe(slot: Int): Keyframe = when {
    slot <= 0 -> Keyframe(0f, 1.0f, 0f, 1.0f)
    slot == 1 -> Keyframe(-22f, 0.95f, 14f, 0.35f)
    else -> Keyframe(-40f, 0.90f, 28f, 0.15f)
}

private fun interpolatedKeyframe(slot: Float): Keyframe {
    val lower = kotlin.math.floor(slot).toInt()
    val t = slot - lower
    val a = keyframe(lower)
    val b = keyframe(lower + 1)
    return Keyframe(
        offsetY = a.offsetY + (b.offsetY - a.offsetY) * t,
        scale = a.scale + (b.scale - a.scale) * t,
        inset = a.inset + (b.inset - a.inset) * t,
        opacity = a.opacity + (b.opacity - a.opacity) * t,
    )
}

@Composable
private fun BoxScope.InviteDeckCard(
    page: InvitePage,
    index: Int,
    pageCount: Int,
    currentIndex: Int,
    dragOffsetPx: Float,
    swipeThresholdPx: Float,
    exitXPx: Float,
    leavingCard: LeavingCard?,
    settling: Boolean,
    onInviteTap: (Int) -> Unit,
    onDismiss: () -> Unit,
) {
    val isLeaving = leavingCard?.idx == index

    val currentSlot = ((index - currentIndex) % pageCount + pageCount) % pageCount
    val isDraggedFront = currentSlot == 0 && dragOffsetPx != 0f && !isLeaving

    // Slot interpolation while dragging: cards drift toward the slot they'd
    // occupy if the drag completed (mirrors the Swift `appearance` math).
    val progress = (-dragOffsetPx / swipeThresholdPx).coerceIn(-1f, 1f)
    val direction = if (progress >= 0f) 1 else -1
    val nextIndex = (currentIndex + direction + pageCount) % pageCount
    val targetSlot = ((index - nextIndex) % pageCount + pageCount) % pageCount
    val t = kotlin.math.abs(progress)
    val effectiveSlot = currentSlot + (targetSlot - currentSlot) * t

    val kf = when {
        isLeaving -> Keyframe(0f, 1.0f, 0f, 0f)
        isDraggedFront -> keyframe(0).copy(opacity = 1f)
        else -> interpolatedKeyframe(effectiveSlot)
    }

    val targetOpacity = if (settling) 0f else kf.opacity

    // Discrete slot changes (a swap) animate with a spring; during a drag the
    // targets move continuously and the spring simply tracks them.
    val animatedOffsetY by animateFloatAsState(
        targetValue = kf.offsetY,
        animationSpec = spring(dampingRatio = 0.85f, stiffness = 380f),
        label = "inviteCardOffsetY",
    )
    val animatedScale by animateFloatAsState(
        targetValue = kf.scale,
        animationSpec = spring(dampingRatio = 0.85f, stiffness = 380f),
        label = "inviteCardScale",
    )
    val animatedInset by animateDpAsState(
        targetValue = kf.inset.dp,
        animationSpec = spring(dampingRatio = 0.85f, stiffness = 380f),
        label = "inviteCardInset",
    )
    val animatedOpacity by animateFloatAsState(
        targetValue = targetOpacity,
        animationSpec = tween(RETURN_FADE_MS),
        label = "inviteCardOpacity",
    )

    val offsetX = when {
        isLeaving -> exitXPx
        isDraggedFront -> dragOffsetPx
        else -> 0f
    }
    val zSlot = if (isLeaving || isDraggedFront) -1f else effectiveSlot

    Box(
        modifier = Modifier
            .align(Alignment.BottomCenter)
            .zIndex(-zSlot)
            .padding(horizontal = animatedInset)
            .graphicsLayer {
                // GraphicsLayerScope is a Density — dp→px converts in-scope.
                translationX = offsetX
                translationY = animatedOffsetY.dp.toPx()
                scaleX = animatedScale
                scaleY = animatedScale
                alpha = animatedOpacity
            }
            .fillMaxWidth()
            .height(CARD_HEIGHT.dp),
    ) {
        ActiveCard(page = page, index = index, onInviteTap = onInviteTap, onDismiss = onDismiss)
    }
}

@Composable
private fun ActiveCard(
    page: InvitePage,
    index: Int,
    onInviteTap: (Int) -> Unit,
    onDismiss: () -> Unit,
) {
    // Top section overlaps the gradient CTA by 19dp so the rounded bottom
    // corners of the top section let the gradient peek through — matches the
    // Figma "card stack" composition (node 3399:15998).
    Column(verticalArrangement = Arrangement.spacedBy((-19).dp)) {
        Row(
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier
                .zIndex(1f)
                .fillMaxWidth()
                .height(63.dp)
                // iOS pre-26 fallback for the white-tinted Liquid Glass:
                // rgba(255,255,255,0.3) frosted fill, all corners rounded.
                .clip(RoundedCornerShape(12.dp))
                .background(Color.White.copy(alpha = 0.3f))
                .padding(horizontal = 16.dp),
        ) {
            Box(
                modifier = Modifier
                    .size(40.dp)
                    .clip(CircleShape)
                    .background(AppTheme.purpleCyanGradient),
                contentAlignment = Alignment.Center,
            ) {
                IconShape(
                    path = IconShapes::giftFillIconShapePath,
                    tint = Color.White,
                    evenOdd = true,
                    modifier = Modifier.size(width = 18.dp, height = 16.dp),
                )
            }

            BasicText(
                text = page.message,
                style = AppTypography.appCardTitle.copy(color = AppTheme.primaryText),
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )

            Box(modifier = Modifier.scaleClickable(onClick = onDismiss)) {
                SFSymbol(
                    name = "xmark.circle.fill",
                    tint = AppTheme.secondaryText,
                    fontSize = 20.sp,
                )
            }
        }

        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier
                .zIndex(0f)
                .fillMaxWidth()
                .clip(
                    RoundedCornersShape(
                        radius = 12.dp,
                        corners = setOf(RectCorner.BottomLeft, RectCorner.BottomRight),
                    ),
                )
                .background(AppTheme.purpleCyanGradient)
                .scaleClickable(onClick = { onInviteTap(index) })
                .padding(start = 16.dp, end = 16.dp, top = 32.dp, bottom = 12.dp),
        ) {
            BasicText(
                text = page.ctaTitle,
                style = AppTypography.appCardTitle.copy(color = AppTheme.primaryText),
            )
            Spacer(modifier = Modifier.weight(1f))
            SFSymbol(
                name = "chevron.right",
                tint = Color.White,
                fontSize = 14.sp,
            )
        }
    }
}

@Composable
private fun DotIndicator(count: Int, activeIndex: Int) {
    Row(horizontalArrangement = Arrangement.spacedBy(5.dp)) {
        repeat(count) { i ->
            val width by animateDpAsState(
                targetValue = if (i == activeIndex) 14.dp else 6.dp,
                animationSpec = tween(200),
                label = "inviteDotWidth",
            )
            Box(
                modifier = Modifier
                    .size(width = width, height = 6.dp)
                    .clip(CircleShape)
                    .background(
                        if (i == activeIndex) AppTheme.purpleCyanGradient
                        else androidx.compose.ui.graphics.SolidColor(Color.White.copy(alpha = 0.3f)),
                    ),
            )
        }
    }
}
