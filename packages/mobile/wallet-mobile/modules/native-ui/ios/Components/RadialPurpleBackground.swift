import SwiftUI

/// Shared full-screen background: dark `#070707` base with a purple→cyan
/// radial glow centered just past one edge, fading back to the base color.
/// Default `anchor: .top` matches the V2 onboarding / error-state framing;
/// `anchor: .bottom` flips the glow under the foot of the canvas for the
/// boot loading screen.
struct RadialPurpleBackground: View {
    enum Anchor {
        case top
        case bottom
    }

    var anchor: Anchor = .top

    var body: some View {
        ZStack {
            AppTheme.surfaceDark
                .ignoresSafeArea()

            RadialGradient(
                gradient: Gradient(stops: [
                    .init(color: AppTheme.cardGradientStart, location: 0.0),
                    .init(color: AppTheme.cardGradientStart, location: 0.4),
                    .init(color: AppTheme.cardGradientEnd, location: 0.65),
                    .init(color: AppTheme.surfaceDark.opacity(0.5), location: 0.85),
                    .init(color: AppTheme.surfaceDark, location: 1.0),
                ]),
                center: UnitPoint(x: 0.5, y: anchor == .top ? -0.2 : 1.2),
                startRadius: 0,
                endRadius: UIScreen.main.bounds.height * 0.8
            )
            .ignoresSafeArea()
        }
    }
}

// MARK: - Preview

#Preview("Top anchor") {
    RadialPurpleBackground()
}

#Preview("Bottom anchor") {
    RadialPurpleBackground(anchor: .bottom)
}
