import SwiftUI

/// Shared full-screen background: dark `#070707` base with a purple→cyan
/// radial glow centered above the top edge, fading back to the base color.
/// Used by V2 onboarding screens and the shared error state.
struct RadialPurpleBackground: View {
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
                center: UnitPoint(x: 0.5, y: -0.2),
                startRadius: 0,
                endRadius: UIScreen.main.bounds.height * 0.8
            )
            .ignoresSafeArea()
        }
    }
}

// MARK: - Preview

#Preview {
    RadialPurpleBackground()
}
