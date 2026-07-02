package xyz.obsidion.nativeui.components

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.boundsInParent
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import org.json.JSONArray
import xyz.obsidion.nativeui.shapes.IconShape
import xyz.obsidion.nativeui.shapes.IconShapes
import xyz.obsidion.nativeui.theme.AppFonts
import xyz.obsidion.nativeui.theme.AppTheme
import kotlin.math.abs

/**
 * Kotlin port of ios/Components/NavBars/TabBar/TabBarContentView.swift.
 *
 * Bottom tab bar with a single glass "slider" that animates between tab
 * positions. Tap a tab to switch (snappy spring), or drag the slider
 * horizontally to scrub between tabs (snaps to the nearest on release).
 */
data class TabConfig(
    val name: String,
    val label: String,
    /** icon key: "house.fill", "paperplane.fill", "clock.fill", … */
    val icon: String,
) {
    companion object {
        fun listFromJson(array: JSONArray): List<TabConfig> =
            (0 until array.length()).map { i ->
                val obj = array.getJSONObject(i)
                TabConfig(
                    name = obj.getString("name"),
                    label = obj.getString("label"),
                    icon = obj.getString("icon"),
                )
            }
    }
}

/**
 * Compose state-holder mirroring the iOS `TabBarViewModel: ObservableObject`.
 * Driven from React via the bridge props.
 */
class TabBarViewModel {
    var activeTab by mutableStateOf("index")
    val tabs = mutableStateListOf<TabConfig>()

    /**
     * When true, the shell slides the tab bar off-screen and fades it out.
     * Driven from React via the `isHidden` prop (e.g. while a sheet is open).
     */
    var isHidden by mutableStateOf(false)
}

private const val INTER_TAB_SPACING = 16
private const val INNER_PADDING = 4
private const val TAB_HEIGHT = 55
private const val BAR_HEIGHT = 63

@Composable
fun TabBarContentView(
    viewModel: TabBarViewModel,
    onTabPress: ((String) -> Unit)? = null,
    modifier: Modifier = Modifier,
) {
    val haptics = LocalHapticFeedback.current
    val density = LocalDensity.current

    var dragOffset by remember { mutableStateOf(0f) }
    var isDragging by remember { mutableStateOf(false) }
    var selectedIndex by remember { mutableIntStateOf(0) }
    val tabFrames = remember { mutableStateMapOf<Int, Rect>() }
    var barWidthPx by remember { mutableStateOf(0f) }

    // Keep the local selection in sync with the React-driven active tab.
    LaunchedEffect(viewModel.activeTab, viewModel.tabs.map { it.name }) {
        val activeIndex = viewModel.tabs.indexOfFirst { it.name == viewModel.activeTab }
            .let { if (it >= 0) it else 0 }
        if (selectedIndex != activeIndex) selectedIndex = activeIndex
    }

    val innerPaddingPx = with(density) { INNER_PADDING.dp.toPx() }
    val interTabSpacingPx = with(density) { INTER_TAB_SPACING.dp.toPx() }
    val tabHeightPx = with(density) { TAB_HEIGHT.dp.toPx() }

    val metrics = remember(viewModel.tabs.size, barWidthPx, tabFrames.toMap()) {
        TabLayoutMetrics(
            count = viewModel.tabs.size,
            barWidth = barWidthPx,
            innerPadding = innerPaddingPx,
            interTabSpacing = interTabSpacingPx,
            tabFrames = tabFrames.toMap(),
        )
    }

    val dragScale = if (isDragging) 1.3f else 1f
    val rawCenter = metrics.clampedCenter(metrics.center(selectedIndex) + dragOffset)
    val visualActiveIndex = metrics.nearestIndex(rawCenter)
    val indicatorIndex = if (isDragging) selectedIndex else visualActiveIndex
    val indicatorWidth = metrics.indicatorWidth(indicatorIndex)
    // Keep the *scaled* indicator inside the bar's inner bounds.
    val scaledHalf = indicatorWidth * dragScale / 2f
    val lowerCenter = innerPaddingPx + scaledHalf
    val upperCenter = maxOf(lowerCenter, barWidthPx - innerPaddingPx - scaledHalf)
    val indicatorCenter = rawCenter.coerceIn(lowerCenter, upperCenter)

    val animatedCenter by animateFloatAsState(
        targetValue = indicatorCenter,
        animationSpec = spring(dampingRatio = 0.85f, stiffness = 380f),
        label = "tabIndicatorCenter",
    )
    val animatedScale by animateFloatAsState(
        targetValue = dragScale,
        animationSpec = spring(dampingRatio = 0.78f, stiffness = 700f),
        label = "tabIndicatorScale",
    )

    fun snapToNearestTab() {
        val landedIdx = metrics.nearestIndex(metrics.clampedCenter(metrics.center(selectedIndex) + dragOffset))
        val landedTab = viewModel.tabs.getOrNull(landedIdx)?.name ?: return
        selectedIndex = landedIdx
        if (landedTab != viewModel.activeTab) {
            onTabPress?.invoke(landedTab)
        }
    }

    Box(
        modifier = modifier
            .fillMaxWidth()
            .height(BAR_HEIGHT.dp)
            .liquidGlassCapsule(
                fallbackColor = Color.White.copy(alpha = 0.1f),
                shadowColor = Color.Black.copy(alpha = 0.1f),
                shadowRadius = 8.dp,
            )
            .onGloballyPositioned { barWidthPx = it.size.width.toFloat() },
    ) {
        // Layer 0: sliding glass indicator.
        Box(
            modifier = Modifier
                .graphicsLayer {
                    translationX = animatedCenter - indicatorWidth / 2f
                    translationY = innerPaddingPx
                    scaleX = animatedScale
                    scaleY = animatedScale
                }
                .width(with(density) { indicatorWidth.toDp() })
                .height(TAB_HEIGHT.dp)
                .clip(CircleShape)
                // Pre-glass fallback: white tint + hairline rim (blur N/A).
                .background(Color.White.copy(alpha = 0.12f))
                .border(1.dp, Color.White.copy(alpha = 0.2f), CircleShape),
        )

        // Layer 1: tab buttons stay above the glass indicator.
        Row(
            horizontalArrangement = Arrangement.spacedBy(INTER_TAB_SPACING.dp),
            modifier = Modifier
                .fillMaxWidth()
                .padding(INNER_PADDING.dp),
        ) {
            viewModel.tabs.forEachIndexed { idx, tab ->
                TabButton(
                    tab = tab,
                    isFocused = idx == visualActiveIndex,
                    modifier = Modifier
                        .weight(1f)
                        .onGloballyPositioned { coords ->
                            // Frames relative to the bar (offset by the row's inner padding).
                            val b = coords.boundsInParent()
                            tabFrames[idx] = Rect(
                                b.left + innerPaddingPx,
                                b.top + innerPaddingPx,
                                b.right + innerPaddingPx,
                                b.bottom + innerPaddingPx,
                            )
                        },
                    onTap = {
                        if (idx != selectedIndex) {
                            selectedIndex = idx
                            haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                            onTabPress?.invoke(tab.name)
                        }
                    },
                )
            }
        }

        // Layer 2: dedicated drag target for the indicator, separate from taps.
        Box(
            modifier = Modifier
                .graphicsLayer {
                    translationX = animatedCenter - indicatorWidth / 2f
                    translationY = innerPaddingPx
                }
                .width(with(density) { indicatorWidth.toDp() })
                .height(with(density) { tabHeightPx.toDp() })
                .pointerInput(metrics) {
                    detectHorizontalDragGestures(
                        onDragStart = {
                            isDragging = true
                            dragOffset = 0f
                        },
                        onHorizontalDrag = { _, dragAmount ->
                            dragOffset += dragAmount
                        },
                        onDragEnd = {
                            snapToNearestTab()
                            isDragging = false
                            dragOffset = 0f
                            haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                        },
                        onDragCancel = {
                            isDragging = false
                            dragOffset = 0f
                        },
                    )
                },
        )
    }
}

@Composable
private fun TabButton(
    tab: TabConfig,
    isFocused: Boolean,
    modifier: Modifier = Modifier,
    onTap: () -> Unit,
) {
    val interactionSource = remember { MutableInteractionSource() }
    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(2.dp, Alignment.CenterVertically),
        modifier = modifier
            .height(TAB_HEIGHT.dp)
            .clickable(
                interactionSource = interactionSource,
                indication = null,
                onClick = onTap,
            ),
    ) {
        Box(modifier = Modifier.size(24.dp), contentAlignment = Alignment.Center) {
            TabIcon(key = tab.icon, focused = isFocused)
        }

        BasicText(
            text = tab.label,
            style = TextStyle(
                fontFamily = AppFonts.sen,
                fontSize = 12.sp,
                fontWeight = FontWeight.Medium,
                color = if (isFocused) Color.White else AppTheme.inactiveTabText,
            ),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

@Composable
private fun TabIcon(key: String, focused: Boolean) {
    val color = if (focused) Color.White else AppTheme.inactiveTabText
    when (key) {
        "house.fill" -> IconShape(
            path = IconShapes::homeIconShapePath,
            tint = color,
            modifier = Modifier.size(width = 22.dp, height = 19.6.dp),
        )
        "paperplane.fill" -> IconShape(
            path = IconShapes::sendIconShapePath,
            tint = color,
            modifier = Modifier.size(width = 19.dp, height = 17.dp),
        )
        "clock.fill" -> IconShape(
            path = IconShapes::historyClockIconShapePath,
            tint = color,
            evenOdd = true,
            modifier = Modifier.size(20.dp),
        )
        "arrow.up.arrow.down" -> IconShape(
            path = IconShapes::paymentsArrowsIconShapePath,
            tint = color,
            modifier = Modifier.size(width = 20.dp, height = 18.dp),
        )
        "person.crop.circle.fill", "person.fill" -> IconShape(
            path = IconShapes::profileSilhouetteIconShapePath,
            tint = color,
            evenOdd = true,
            modifier = Modifier.size(width = 16.dp, height = 21.dp),
        )
        "arrow.down" ->
            // Native glyph bbox is 15.556×16; frame at that aspect (not square)
            // so the arrow keeps its Figma proportions, like the sibling icons.
            IconShape(
                path = IconShapes::receiveIconShapePath,
                tint = color,
                modifier = Modifier.size(width = 15.55638.dp, height = 16.dp),
            )
        else -> SFSymbol(name = key, tint = color, fontSize = 18.sp)
    }
}

/** Mirror of the iOS `LayoutMetrics` helper (all values in px). */
private class TabLayoutMetrics(
    val count: Int,
    barWidth: Float,
    val innerPadding: Float,
    interTabSpacing: Float,
    val tabFrames: Map<Int, Rect>,
) {
    private val availableWidth = maxOf(0f, barWidth - innerPadding * 2)
    private val totalSpacing = interTabSpacing * maxOf(0, count - 1)
    val fallbackTabWidth =
        if (count > 0) maxOf(0f, (availableWidth - totalSpacing) / count) else 0f
    private val unitWidth = fallbackTabWidth + interTabSpacing

    /**
     * Figma fills the entire tab cell for the active state, so the glass
     * pill spans the full tab width rather than hugging the content.
     */
    fun indicatorWidth(index: Int): Float = tabFrames[index]?.width ?: fallbackTabWidth

    fun center(index: Int): Float {
        tabFrames[index]?.let { return it.center.x }
        return innerPadding + unitWidth * index + fallbackTabWidth / 2f
    }

    fun nearestIndex(center: Float): Int {
        if (count <= 0) return 0
        return (0 until count).minByOrNull { abs(center - center(it)) } ?: 0
    }

    fun clampedCenter(center: Float): Float {
        if (count <= 0) return center
        val minCenter = center(0)
        val maxCenter = center(count - 1)
        return center.coerceIn(minOf(minCenter, maxCenter), maxOf(minCenter, maxCenter))
    }
}
