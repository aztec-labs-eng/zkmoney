package xyz.obsidion.nativeui.theme

import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color

/**
 * Design tokens mirroring ios/Theme/AppTheme.swift (matching constants/theme.ts + Figma).
 * Keep the two files in lockstep — same names, same values.
 */
object AppTheme {
    // MARK: Colors

    val background = Color(0xFF181818)

    /** The single, homogeneous bottom-sheet surface color. */
    val sheetSurface = Color(0xFF212121)

    val cardGradientStart = Color(0xFFA000FF)
    val cardGradientEnd = Color(0xFF0099FF)
    const val cardGradientOpacity = 0.1f
    val secondaryText = Color(0xFFBFC2D7)
    val tabBarActiveBackground = Color.White.copy(alpha = 0.2f)
    val inactiveTabText = Color(0xFFC7CDEA)
    val progressTrackBackground = Color(0xFF0F100F)
    val cardImagePlaceholder = Color(0xFF0F100F)

    val searchBarBackground = Color.White.copy(alpha = 0.03f)

    val addFundsButtonBackground = Color.White.copy(alpha = 0.2f)
    val sendFundsButtonBackground = Color.White.copy(alpha = 0.03f)

    // MARK: Semantic colors

    /** Off-white used for primary text on dark surfaces. */
    val primaryText = Color(0xFFFDFDFD)

    /** Warning / "awaiting" accent (e.g. awaiting-claim pill, you-owe pill). */
    val accentGold = Color(0xFFEED04E)

    /** Success accent (e.g. successful-tx pill). */
    val accentGreen = Color(0xFF56E79D)

    /** Destructive accent (e.g. delete / cancel buttons, error text). */
    val accentPink = Color(0xFFFE708B)

    /** Translucent pink fill used as a destructive-button or error-banner background. */
    val pinkSurface = Color(0xFFE6657E).copy(alpha = 0.1f)

    /** Amber accent — TxRaceTerminalPill mined-as-original / already-mined-skip (cancel). */
    val accentAmber = Color(0xFFF5A524)

    /** Cool blue/grey accent — TxRaceTerminalPill informational terminal states. */
    val accentBlueGrey = Color(0xFF7AA8C7)

    /** Deep near-black used as a card / modal base. */
    val surfaceDark = Color(0xFF070707)

    /** Hairline divider (1dp) on dark surfaces. */
    val divider = Color.White.copy(alpha = 0.08f)

    /** Translucent resting surface for cards / row groups (12dp corner radius). */
    val cardSurface = Color.White.copy(alpha = 0.05f)

    // MARK: Gradients
    // SwiftUI start/endPoint semantics are reproduced with explicit Offsets where
    // it matters; for the common cases Brush.linearGradient defaults suffice.

    /** White-to-gray gradient for icons (bottom → top). */
    val iconGradient = Brush.linearGradient(
        colorStops = arrayOf(
            0f to Color.White,
            0.712f to Color(0xFFCACACA),
        ),
        start = Offset(0f, Float.POSITIVE_INFINITY),
        end = Offset(0f, 0f),
    )

    /** Brand gradient, leading → trailing. */
    val purpleCyanGradient = Brush.horizontalGradient(
        colors = listOf(cardGradientStart, cardGradientEnd),
    )

    /** White-to-gray title gradient (bottomLeading → topTrailing). */
    val titleTextGradient = Brush.linearGradient(
        colorStops = arrayOf(
            0.305f to Color.White,
            0.695f to Color(0xFFCACACA),
        ),
        start = Offset(0f, Float.POSITIVE_INFINITY),
        end = Offset(Float.POSITIVE_INFINITY, 0f),
    )

    /** Card title gradient (same stops, Figma angle ~35deg). */
    val cardTitleGradient = titleTextGradient

    // Accent aliases used by AccountCreation and other screens
    val purpleAccent = cardGradientStart
    val cyanAccent = cardGradientEnd

    /** Radial-approximation stops shared by the background gradients. */
    val backgroundGradientStops = arrayOf(
        0f to surfaceDark,
        0.35f to surfaceDark,
        0.55f to Color(0xFF0D0B17),
        0.75f to Color(0xFF1A1046),
        0.9f to Color(0xFF2E1865),
        1f to Color(0xFF3B1D84),
    )

    /** Full-screen background gradient (bottom → top: glow at the bottom). */
    val backgroundGradient = Brush.linearGradient(
        colorStops = backgroundGradientStops,
        start = Offset(0f, Float.POSITIVE_INFINITY),
        end = Offset(0f, 0f),
    )

    /** Same stops anchored at the bottom — launch / onboarding screens. */
    val launchBackgroundGradient = Brush.linearGradient(
        colorStops = backgroundGradientStops,
        start = Offset(0f, 0f),
        end = Offset(0f, Float.POSITIVE_INFINITY),
    )
}
