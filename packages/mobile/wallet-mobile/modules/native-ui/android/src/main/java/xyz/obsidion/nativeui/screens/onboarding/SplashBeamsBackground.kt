package xyz.obsidion.nativeui.screens.onboarding

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.scale
import xyz.obsidion.nativeui.theme.AppTheme

/**
 * Kotlin port of ios/Screens/Onboarding/Onboarding/SplashBeamsBackground.swift
 * (Figma "Enter App / Sign In", node 488:7417).
 *
 * Each beam is a vertical light shaft anchored to the bottom of the screen,
 * brightest at its bottom-center and tapering up + outward. SwiftUI models
 * this with `EllipticalGradient` inscribed in a tall narrow rect; Compose has
 * only circular radial gradients, so each beam draws a bottom-centered radial
 * gradient of radius = beam height inside a horizontally-scaled transform,
 * recovering the same elliptical isolines. A continuous purple base gradient
 * (screen blend) spans the canvas bottom, filling the dark gaps between the
 * shaft rects — mirroring the Figma render's continuous bright bottom row.
 */
@Composable
fun SplashBeamsBackground(modifier: Modifier = Modifier) {
    Canvas(modifier = modifier.fillMaxSize()) {
        drawRect(AppTheme.background)

        // Beam X offsets are expressed in the Figma frame's 402-wide design
        // space; rescale at render time. The outer two pairs sit beyond the
        // visible canvas — kept for fidelity with the source design.
        val designScale = size.width / 402f
        val beamWidth = 100.5f * designScale
        val beamHeight = 565.312f * designScale

        val beams = listOf(
            -351.75f to profileA,
            -251.25f to profileB,
            -150.75f to profileC,
            -50.25f to profileD,
            50.25f to profileD,
            150.75f to profileC,
            251.25f to profileB,
            351.75f to profileA,
        )

        for ((offsetX, profile) in beams) {
            val cx = size.width / 2f + offsetX * designScale
            val bottom = size.height

            // Elliptical gradient: a circle of radius beamHeight squeezed in X
            // so its horizontal semi-axis equals beamWidth / 2.
            val squeeze = (beamWidth / 2f) / beamHeight
            scale(scaleX = squeeze, scaleY = 1f, pivot = Offset(cx, bottom)) {
                drawRect(
                    brush = Brush.radialGradient(
                        colorStops = stops(profile),
                        center = Offset(cx, bottom),
                        radius = beamHeight,
                    ),
                    topLeft = Offset(cx - (beamWidth / 2f) / squeeze, bottom - beamHeight),
                    size = Size(beamWidth / squeeze, beamHeight),
                )
            }
        }

        // Continuous purple base spanning the full canvas width, fading up to
        // transparent (screen blend over the shafts).
        val washHeight = beamHeight * 0.55f
        drawRect(
            brush = Brush.verticalGradient(
                colorStops = arrayOf(
                    0f to Color.Transparent,
                    0.5f to Color(0xFF2E6DFE).copy(alpha = 0.30f),
                    0.75f to Color(0xFF524BFF).copy(alpha = 0.55f),
                    1f to Color(0xFF9907FF).copy(alpha = 0.85f),
                ),
                startY = size.height - washHeight,
                endY = size.height,
            ),
            topLeft = Offset(0f, size.height - washHeight),
            size = Size(size.width, washHeight),
            blendMode = BlendMode.Screen,
        )
    }
}

private val stopColors = listOf(
    Color(0xFF9907FF),
    Color(0xFF8718FF),
    Color(0xFF7529FF),
    Color(0xFF524BFF),
    Color(0xFF2E6DFE),
    Color(0xFF2958C5),
    Color(0xFF23438B),
    Color(0xFF20386E),
    Color(0xFF1E2D52),
    Color(0xFF1B2335),
    AppTheme.background,
)

// The four gradient profiles (A–D) differ only in stop locations, mirroring
// the Figma's per-beam intensity falloff.
private val profileA = listOf(0.26923f, 0.39904f, 0.52885f, 0.65385f, 0.77885f, 0.83413f, 0.88942f, 0.91707f, 0.94471f, 0.97236f, 1.0f)
private val profileB = listOf(0.1f, 0.25f, 0.4f, 0.475f, 0.55f, 0.6125f, 0.675f, 0.70625f, 0.7375f, 0.76875f, 0.8f)
private val profileC = listOf(0.1f, 0.25f, 0.4f, 0.45f, 0.5f, 0.55f, 0.6f, 0.625f, 0.65f, 0.675f, 0.7f)
private val profileD = listOf(0.05f, 0.15f, 0.3f, 0.35f, 0.4f, 0.45f, 0.5f, 0.525f, 0.55f, 0.575f, 0.6f)

private fun stops(offsets: List<Float>): Array<Pair<Float, Color>> =
    offsets.zip(stopColors) { location, color -> location to color }.toTypedArray()
