package xyz.obsidion.nativeui.components

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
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
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import xyz.obsidion.nativeui.R
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.AppTypography

/**
 * Kotlin port of ios/Components/Modal/ConfirmationSheetParts.swift.
 *
 * Shared building blocks for transaction-confirmation bottom sheets. Each
 * sheet composes these in its own order — the goal is consistent typography /
 * spacing across confirmation surfaces, not a single fixed layout.
 *
 * N/A pieces from the iOS file:
 * - `appSheetPresentation()` and `FixedHeightSheetPresentationModifier` style
 *   the system SwiftUI `.sheet` platter — Android sheets in this module are
 *   custom overlays, so use [SheetSurface] / [FloatingSheet] instead.
 * - `SheetScrollDismissBridge` introspects the backing `UIScrollView`; its
 *   behaviour (scroll ↔ drag-to-dismiss in one pan) is folded directly into
 *   [ScrollableSheetBody]'s drag handling here.
 */

// MARK: - Shell

/**
 * Standard confirmation sheet chrome: handle, header, body, and bottom action.
 * Kotlin port of the iOS `ConfirmationSheetShell`.
 */
@Composable
fun ConfirmationSheetShell(
    title: String,
    onClose: (() -> Unit)? = {},
    accessibilityIdentifier: String,
    modifier: Modifier = Modifier,
    content: @Composable () -> Unit,
    primaryAction: @Composable () -> Unit,
) {
    Column(
        verticalArrangement = Arrangement.spacedBy(24.dp),
        modifier = modifier
            .fillMaxSize()
            .padding(horizontal = 24.dp)
            .padding(bottom = 48.dp)
            .testTag(accessibilityIdentifier),
    ) {
        Box(
            modifier = Modifier.fillMaxWidth().padding(top = 16.dp),
            contentAlignment = Alignment.Center,
        ) {
            SheetDragHandle(opacity = 0.35f)
        }

        ConfirmationSheetHeader(title = title, onClose = onClose)

        Box(modifier = Modifier.padding(top = 8.dp)) {
            content()
        }

        primaryAction()
    }
}

// MARK: - Header

/**
 * Centered title + leading back button, sized for confirmation sheets. The
 * affordance dismisses the sheet (the param is still named `onClose`), but is
 * rendered as the app-wide back arrow so every sheet shares one navigation
 * affordance. Pass `onClose = null` to hide it entirely.
 */
@Composable
fun ConfirmationSheetHeader(
    title: String,
    onClose: (() -> Unit)? = {},
    modifier: Modifier = Modifier,
) {
    Box(modifier = modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
        BasicText(
            text = title,
            style = AppTypography.appTitleSmall.copy(
                letterSpacing = 0.3.sp,
                color = Color.White,
                textAlign = TextAlign.Center,
            ),
        )

        if (onClose != null) {
            Row(modifier = Modifier.fillMaxWidth()) {
                GlassCircleButton(onClick = onClose) {
                    xyz.obsidion.nativeui.shapes.IconShape(
                        path = xyz.obsidion.nativeui.shapes.IconShapes::backArrowShapePath,
                        tint = Color.White,
                        modifier = Modifier.size(width = 13.dp, height = 11.25.dp),
                    )
                }
                Spacer(modifier = Modifier.weight(1f))
            }
        }
    }
}

// MARK: - Section label

/** Small "From" / "To" caption used above party cards. */
@Composable
fun ConfirmationSheetSectionLabel(text: String, modifier: Modifier = Modifier) {
    BasicText(
        text = text,
        style = AppTypography.appCaptionMedium.copy(
            color = AppTheme.secondaryText,
            letterSpacing = (-0.132).sp,
        ),
        modifier = modifier,
    )
}

// MARK: - Party card

/**
 * Avatar + name + handle + trailing amount, in a 12dp-radius bordered card.
 * The avatar is a slot so callers pick the avatar treatment (white-ringed,
 * gradient-ringed, image, …).
 * Asset mapping: iOS imageset "usdc-logo" → R.drawable.usdc_logo.
 */
@Composable
fun ConfirmationSheetPartyCard(
    name: String,
    handle: String,
    trailingText: String,
    nameBadge: String? = null,
    trailingColor: Color = AppTheme.primaryText,
    trailingSubtitle: String? = null,
    showsTrailingTokenIcon: Boolean = false,
    modifier: Modifier = Modifier,
    avatar: @Composable () -> Unit,
) {
    val shape = RoundedCornerShape(12.dp)
    Row(
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
        modifier = modifier
            .fillMaxWidth()
            .clip(shape)
            .background(Color.White.copy(alpha = 0.05f))
            .border(1.dp, Color.White.copy(alpha = 0.1f), shape)
            .padding(12.dp),
    ) {
        avatar()

        Column(modifier = Modifier.weight(1f)) {
            Row(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                BasicText(
                    text = name,
                    style = AppTypography.appCardTitle.copy(
                        letterSpacing = 0.3.sp,
                        brush = AppTheme.titleTextGradient,
                    ),
                )

                if (nameBadge != null) {
                    BasicText(
                        text = nameBadge,
                        style = AppTypography.appCaptionMedium.copy(color = Color(0xFF72C3FF)),
                    )
                }
            }
            BasicText(
                text = handle,
                style = AppTypography.appCaptionMedium.copy(color = AppTheme.secondaryText),
            )
        }

        Column(horizontalAlignment = Alignment.End) {
            BasicText(
                text = trailingText,
                style = AppTypography.appSectionHeadMedium.copy(color = trailingColor),
            )

            if (trailingSubtitle != null) {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(2.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    BasicText(
                        text = trailingSubtitle,
                        style = AppTypography.appCaptionMedium.copy(color = AppTheme.secondaryText),
                    )

                    if (showsTrailingTokenIcon) {
                        Image(
                            painter = painterResource(R.drawable.usdc_logo),
                            contentDescription = null,
                            contentScale = ContentScale.Fit,
                            modifier = Modifier.size(9.6.dp).clip(CircleShape),
                        )
                    }
                }
            }
        }
    }
}

// MARK: - Detail row

/** 14sp `label : value` row used below the From/To block. */
@Composable
fun ConfirmationSheetDetailRow(
    label: String,
    value: String,
    modifier: Modifier = Modifier,
) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = modifier
            .fillMaxWidth()
            .padding(vertical = 4.dp),
    ) {
        BasicText(
            text = label,
            style = AppTypography.appBody.copy(color = AppTheme.secondaryText),
        )
        Spacer(modifier = Modifier.weight(1f))
        BasicText(
            text = value,
            style = AppTypography.appBodyMedium.copy(
                color = Color.White,
                textAlign = TextAlign.End,
            ),
        )
    }
}

// MARK: - Sheet surface (shared chrome for every sheet)

enum class SheetSurfaceCorners { All, Top }

/**
 * The single, homogeneous bottom-sheet surface used across the app: a slim
 * drag handle floating 8dp from the top, a `#212121` card with 24dp rounded
 * corners, and a soft drop shadow. The content supplies its own internal
 * padding; the top padding must be ≥ ~20dp so the title clears the floating
 * handle (24dp is the standard). The handle is an overlay, so it never pushes
 * the content down.
 *
 * [corners] chooses the clip: [SheetSurfaceCorners.All] for sheets that float
 * above the bottom with a margin; [SheetSurfaceCorners.Top] for sheets docked
 * flush to the bottom of the screen.
 */
@Composable
fun SheetSurface(
    corners: SheetSurfaceCorners = SheetSurfaceCorners.All,
    modifier: Modifier = Modifier,
    content: @Composable () -> Unit,
) {
    val shape = when (corners) {
        SheetSurfaceCorners.All -> RoundedCornerShape(24.dp)
        SheetSurfaceCorners.Top -> RoundedCornerShape(topStart = 24.dp, topEnd = 24.dp)
    }

    Box(
        modifier = modifier
            .fillMaxWidth()
            .shadow(
                8.dp,
                shape,
                ambientColor = Color.Black.copy(alpha = 0.25f),
                spotColor = Color.Black.copy(alpha = 0.25f),
            )
            .clip(shape)
            .background(AppTheme.sheetSurface),
    ) {
        content()

        Box(modifier = Modifier.align(Alignment.TopCenter).padding(top = 8.dp)) {
            SheetDragHandle()
        }
    }
}

// MARK: - Floating sheet (custom overlay)

/**
 * Presents [content] as a *floating* bottom card over a dimmed scrim, with
 * swipe-down-to-dismiss — the app's floating-sheet pattern (SwiftUI
 * `View.floatingSheet`). The card surface (`AppTheme.sheetSurface` + 24dp
 * corners + side/bottom margins) is drawn here, so [content] must NOT paint
 * its own full-bleed background and should hug its height.
 *
 * The host must be (effectively) full-screen — the scrim is drawn sized to
 * the host. Compose has no `Binding`, so dismissal is requested via
 * [onDismissRequest]; the host flips [isPresented].
 *
 * @param dismissible when `false` the scrim tap and drag are inert (e.g.
 *   while a step must not be torn off).
 */
@Composable
fun FloatingSheet(
    isPresented: Boolean,
    dismissible: Boolean = true,
    onDismissRequest: () -> Unit,
    modifier: Modifier = Modifier,
    content: @Composable () -> Unit,
) {
    var dragOffset by remember { mutableFloatStateOf(0f) }
    // Reset the swipe offset whenever the sheet (re)appears so a fresh
    // present always starts seated.
    androidx.compose.runtime.LaunchedEffect(isPresented) {
        if (isPresented) dragOffset = 0f
    }

    Box(modifier = modifier.fillMaxSize()) {
        AnimatedVisibility(
            visible = isPresented,
            enter = fadeIn(tween(250)),
            exit = fadeOut(tween(250)),
        ) {
            // Scrim dims a little less as the card is dragged down, for the
            // "pulling it off" feel.
            val scrimAlpha = 0.6f * (1f - minOf(dragOffset / 500f, 0.6f))
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .background(Color.Black.copy(alpha = scrimAlpha))
                    .clickable(
                        interactionSource = remember { MutableInteractionSource() },
                        indication = null,
                    ) { if (dismissible) onDismissRequest() },
            )
        }

        AnimatedVisibility(
            visible = isPresented,
            enter = slideInVertically(tween(250)) { it } + fadeIn(tween(250)),
            exit = slideOutVertically(tween(250)) { it } + fadeOut(tween(250)),
            modifier = Modifier.align(Alignment.BottomCenter),
        ) {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 12.dp)
                    .padding(bottom = 12.dp)
                    .graphicsLayer { translationY = dragOffset }
                    .clip(RoundedCornerShape(24.dp))
                    .background(AppTheme.sheetSurface)
                    .pointerInput(dismissible) {
                        var total = 0f
                        detectVerticalDragGestures(
                            onDragStart = { total = 0f },
                            onVerticalDrag = { _, dragAmount ->
                                if (!dismissible) return@detectVerticalDragGestures
                                total += dragAmount
                                dragOffset = maxOf(0f, total)
                            },
                            onDragEnd = {
                                if (!dismissible) return@detectVerticalDragGestures
                                if (dragOffset > 140.dp.toPx()) {
                                    onDismissRequest()
                                } else {
                                    dragOffset = 0f
                                }
                            },
                            onDragCancel = { dragOffset = 0f },
                        )
                    },
            ) {
                content()
            }
        }
    }
}

// MARK: - Scrollable sheet body (cap + scroll + drag-to-dismiss handoff)

/**
 * A scrollable body for a floating sheet. Drop it INSIDE a [SheetSurface].
 * It handles the three things a tall floating sheet needs:
 *
 *  * **Hug-up-to-cap** — sizes to its content up to a height cap
 *    (screen − [capBottomMargin]); beyond the cap it caps and scrolls.
 *  * **Scroll ↔ drag-to-dismiss handoff** — when the content is scrolled to
 *    the top, a further pull-down drives the sheet (via [onDragOffsetChange])
 *    and dismisses past a threshold; mid-content it scrolls normally.
 *  * **Scroll-triggered top fade** — a subtle darkened top strip that the
 *    content scrolls *under*; its opacity tracks the scroll offset, keeping
 *    an optional hovering [topAccessory] (e.g. a close button) legible.
 *    (iOS uses a real `.ultraThinMaterial` blur; approximated with a
 *    translucent gradient here.)
 *
 * The host owns the scrim, the slide-up, and the dismiss animation; this view
 * only reports a >= 0 sheet-drag offset and calls [onDismiss] past the
 * threshold.
 */
@Composable
fun ScrollableSheetBody(
    dragOffset: Float,
    onDragOffsetChange: (Float) -> Unit,
    isDismissing: Boolean = false,
    /** Top space reserved for the hovering accessory; content starts below it. */
    topInset: Dp = 64.dp,
    /** Subtracted from the screen height to get the cap. */
    capBottomMargin: Dp = 32.dp,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier,
    topAccessory: @Composable () -> Unit = {},
    content: @Composable () -> Unit,
) {
    val scrollState = rememberScrollState()
    val configuration = LocalConfiguration.current
    val cap = maxOf(200.dp, configuration.screenHeightDp.dp - capBottomMargin)

    Box(modifier = modifier.heightIn(max = cap)) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .verticalScroll(scrollState)
                .pointerInput(isDismissing) {
                    var anchor = 0f
                    var total = 0f
                    var dragging = false
                    detectVerticalDragGestures(
                        onDragStart = {
                            anchor = 0f
                            total = 0f
                            dragging = false
                        },
                        onVerticalDrag = { _, dragAmount ->
                            if (isDismissing) return@detectVerticalDragGestures
                            total += dragAmount
                            if (dragging) {
                                val off = total - anchor
                                if (off <= 0f) {
                                    onDragOffsetChange(0f)
                                    dragging = false // pushed back up → hand back to scroll
                                } else {
                                    onDragOffsetChange(off)
                                }
                            } else if (scrollState.value <= 0 && dragAmount > 0f) {
                                // At the top and pulling down → the sheet takes
                                // over. Anchor at the current translation so it
                                // starts from 0 (jump-free).
                                dragging = true
                                anchor = total
                                onDragOffsetChange(0f)
                            }
                        },
                        onDragEnd = {
                            if (dragging && dragOffset > 100.dp.toPx()) {
                                onDismiss()
                            } else {
                                onDragOffsetChange(0f)
                            }
                            dragging = false
                        },
                        onDragCancel = {
                            onDragOffsetChange(0f)
                            dragging = false
                        },
                    )
                }
                .padding(top = topInset),
        ) {
            content()
        }

        // Top fade strip + hovering accessory.
        // 0 at the top → invisible; ramps in over the first 16dp of scroll.
        val blurOpacity = (scrollState.value / with(androidx.compose.ui.platform.LocalDensity.current) { 16.dp.toPx() })
            .coerceIn(0f, 1f)
        Box(modifier = Modifier.align(Alignment.TopStart).fillMaxWidth()) {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(topInset)
                    .graphicsLayer { alpha = blurOpacity }
                    .background(
                        Brush.verticalGradient(
                            colorStops = arrayOf(
                                0f to AppTheme.sheetSurface,
                                0.6f to AppTheme.sheetSurface,
                                1f to Color.Transparent,
                            ),
                        ),
                    ),
            )
            topAccessory()
        }
    }
}
