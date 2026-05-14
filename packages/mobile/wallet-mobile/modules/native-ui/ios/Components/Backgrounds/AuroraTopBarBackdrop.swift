import SwiftUI

/// Backdrop used behind sticky top bars (home, activity, notifications, …) so
/// that scroll content slides under the bar and gradually disappears instead
/// of showing through a transparent surface.
///
/// The backdrop re-paints the AuroraBackground wash at the same *absolute* Y
/// position the wash occupies on the full screen. Because the bar's own frame
/// is small (≈ 70–230pt) relative to the iPhone canvas (≈ 874pt), evaluating
/// the AuroraBackground unit-point coords directly against the bar frame
/// compresses the gradients and makes the wash read much brighter than the
/// screen below it. Scaling each unit Y by `auroraReferenceHeight /
/// backdropHeight` places the radial centers at the same on-screen Y as the
/// full-size aurora, so the backdrop and the screen blend seamlessly.
///
/// Apply with:
/// ```
/// .background(alignment: .top) {
///     AuroraTopBarBackdrop(maskFadeStart: 0.7)
///         .ignoresSafeArea(edges: .top)
///         .allowsHitTesting(false)
/// }
/// ```
///
/// - parameter maskFadeStart: location (0–1) where the bottom fade begins.
///   Use `0.7` for short bars (≈ home / notifications top bar), `0.85` for
///   the taller pinned header on Activity. The mask is opaque from 0 to
///   `maskFadeStart`, then linearly fades to clear at 1.
struct AuroraTopBarBackdrop: View {
    var maskFadeStart: Double = 0.7

    /// AuroraBackground was tuned against an iPhone-sized canvas (~874pt
    /// tall). Used to translate its unit-coordinate gradient centers into
    /// absolute Y, then back into unit coords for the backdrop's smaller
    /// frame.
    private let auroraReferenceHeight: CGFloat = 874

    var body: some View {
        GeometryReader { proxy in
            let scale = auroraReferenceHeight / max(proxy.size.height, 1)
            ZStack {
                AppTheme.surfaceDark

                // Violet wash — brightest, top of the screen.
                RadialGradient(
                    colors: [Color(hex: "#9907FF").opacity(0.5), Color.clear],
                    center: UnitPoint(x: 0.55, y: 0.05 * scale),
                    startRadius: 0,
                    endRadius: 480
                )

                // Indigo wash — upper middle.
                RadialGradient(
                    colors: [Color(hex: "#5349FF").opacity(0.4), Color.clear],
                    center: UnitPoint(x: 0.50, y: 0.30 * scale),
                    startRadius: 0,
                    endRadius: 480
                )

                // Cyan wash — faint, fades the lower middle into the dark surface.
                RadialGradient(
                    colors: [Color(hex: "#0396FF").opacity(0.25), Color.clear],
                    center: UnitPoint(x: 0.45, y: 0.55 * scale),
                    startRadius: 0,
                    endRadius: 480
                )
            }
        }
        .mask(
            LinearGradient(
                stops: [
                    .init(color: .black, location: 0),
                    .init(color: .black, location: maskFadeStart),
                    .init(color: .clear, location: 1.0),
                ],
                startPoint: .top,
                endPoint: .bottom
            )
        )
    }
}
