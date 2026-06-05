import SwiftUI

/// Mirror of `AuroraTopBarBackdrop` for the bottom action bar. Re-paints the
/// AuroraBackground wash at the same *absolute* Y the screen-wide aurora
/// occupies, so the bar reads as a continuation of the screen background, and
/// applies a linear mask that fades from clear at the top (so chat content
/// scrolls *into* the bar) to opaque at the bottom (where the action buttons
/// sit on solid surface).
///
/// Apply with:
/// ```
/// .background(alignment: .bottom) {
///     AuroraBottomBarBackdrop(maskFadeEnd: 0.3)
///         .ignoresSafeArea(edges: .bottom)
///         .allowsHitTesting(false)
/// }
/// ```
///
/// - parameter maskFadeEnd: location (0–1) where the top fade reaches full
///   opacity. `0.0` would be an instant cut at the top edge (no fade); `0.5`
///   would fade across the top half. Use `0.3` for a soft ~30% fade.
struct AuroraBottomBarBackdrop: View {
    var maskFadeEnd: Double = 0.3

    /// AuroraBackground was tuned against an iPhone-sized canvas (~874pt
    /// tall). Used to translate its unit-coordinate gradient centers into
    /// absolute Y, then back into unit coords for the backdrop's smaller
    /// frame.
    private let auroraReferenceHeight: CGFloat = 874

    var body: some View {
        GeometryReader { proxy in
            let scale = auroraReferenceHeight / max(proxy.size.height, 1)
            // For a bottom-anchored bar, the bar's BOTTOM aligns with aurora
            // unit y = 1. To place a radial whose original aurora center is at
            // unit y = a_y at the same absolute screen Y, use
            //     local_y = (a_y - 1) * scale + 1
            ZStack {
                AppTheme.surfaceDark

                // Violet wash — top of the aurora canvas; far above the bar
                // so its fringe barely reaches in.
                RadialGradient(
                    colors: [Color(hex: "#9907FF").opacity(0.5), Color.clear],
                    center: UnitPoint(x: 0.55, y: (0.05 - 1) * scale + 1),
                    startRadius: 0,
                    endRadius: 480
                )

                // Indigo wash — upper middle of the canvas.
                RadialGradient(
                    colors: [Color(hex: "#5349FF").opacity(0.4), Color.clear],
                    center: UnitPoint(x: 0.50, y: (0.30 - 1) * scale + 1),
                    startRadius: 0,
                    endRadius: 480
                )

                // Cyan wash — closest to the bar; contributes the most visible
                // tint at the top of the backdrop.
                RadialGradient(
                    colors: [Color(hex: "#0396FF").opacity(0.25), Color.clear],
                    center: UnitPoint(x: 0.45, y: (0.55 - 1) * scale + 1),
                    startRadius: 0,
                    endRadius: 480
                )
            }
        }
        .mask(
            LinearGradient(
                stops: [
                    .init(color: .clear, location: 0),
                    .init(color: .black, location: maskFadeEnd),
                    .init(color: .black, location: 1),
                ],
                startPoint: .top,
                endPoint: .bottom
            )
        )
    }
}

// MARK: - Preview

#Preview("Over aurora chat") {
    ZStack(alignment: .bottom) {
        AuroraBackground()
        VStack {
            ForEach(0..<10) { i in
                Text("Chat row \(i)")
                    .foregroundColor(.white)
                    .padding(8)
            }
            Spacer()
        }
        .padding(.horizontal, 24)
        AuroraBottomBarBackdrop(maskFadeEnd: 0.3)
            .frame(height: 120)
            .allowsHitTesting(false)
    }
}
