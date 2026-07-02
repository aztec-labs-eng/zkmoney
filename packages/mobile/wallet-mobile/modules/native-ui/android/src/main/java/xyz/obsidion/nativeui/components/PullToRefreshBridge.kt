package xyz.obsidion.nativeui.components

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.composed
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

/**
 * Kotlin port of ios/Components/Shared/PullToRefreshBridge.swift.
 *
 * The iOS implementation is a GeometryReader/PreferenceKey anchor that
 * watches its own scroll offset — UIKit-specific plumbing. The Compose
 * equivalent is a [NestedScrollConnection]: attach `Modifier.pullToRefresh`
 * to the scrollable's parent; once the user drags past [threshold] while the
 * content is at rest, [onRefresh] fires exactly once (re-arming only after
 * the pull returns to rest), with a light haptic tap — matching the iOS
 * debounce semantics. The spinner is owned by the host view, gated on
 * whatever loading flag the refresh action drives, exactly like iOS.
 */
fun Modifier.pullToRefresh(
    threshold: Dp = 72.dp,
    isRefreshing: Boolean = false,
    onRefresh: (() -> Unit)?,
): Modifier = composed {
    val haptics = LocalHapticFeedback.current
    val thresholdPx = with(LocalDensity.current) { threshold.toPx() }

    var pulled by remember { mutableStateOf(0f) }
    var hasFired by remember { mutableStateOf(false) }

    val connection = remember(thresholdPx, isRefreshing, onRefresh) {
        object : NestedScrollConnection {
            override fun onPostScroll(
                consumed: Offset,
                available: Offset,
                source: NestedScrollSource,
            ): Offset {
                // Unconsumed downward drag at the top edge = overscroll pull.
                if (source == NestedScrollSource.UserInput && available.y > 0f) {
                    pulled += available.y
                    // Fire once per pull past the threshold, only if we
                    // aren't already mid-refresh (otherwise the user could
                    // trigger a second load before the first one resolves).
                    if (pulled > thresholdPx && !hasFired && !isRefreshing) {
                        hasFired = true
                        haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                        onRefresh?.invoke()
                    }
                }
                return Offset.Zero
            }

            override fun onPreScroll(available: Offset, source: NestedScrollSource): Offset {
                // Re-arm once the user scrolls back / releases the pull.
                // Without this the refresh would only ever fire once.
                if (available.y < 0f) {
                    pulled = 0f
                    hasFired = false
                }
                return Offset.Zero
            }

            override suspend fun onPreFling(available: androidx.compose.ui.unit.Velocity): androidx.compose.ui.unit.Velocity {
                pulled = 0f
                hasFired = false
                return androidx.compose.ui.unit.Velocity.Zero
            }
        }
    }

    nestedScroll(connection)
}
