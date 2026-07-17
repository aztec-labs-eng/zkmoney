import SwiftUI

struct AuroraBackground: View {
    var body: some View {
        ZStack {
            AppTheme.surfaceDark.ignoresSafeArea()

            // Violet wash — brightest, top of the screen.
            RadialGradient(
                colors: [Color(hex: "#9907FF").opacity(0.5), Color.clear],
                center: UnitPoint(x: 0.55, y: 0.05),
                startRadius: 0,
                endRadius: 480
            )
            .ignoresSafeArea()

            // Indigo wash — upper middle.
            RadialGradient(
                colors: [Color(hex: "#5349FF").opacity(0.4), Color.clear],
                center: UnitPoint(x: 0.50, y: 0.30),
                startRadius: 0,
                endRadius: 480
            )
            .ignoresSafeArea()

            // Cyan wash — faint, fades the lower middle into the dark surface.
            RadialGradient(
                colors: [Color(hex: "#0396FF").opacity(0.25), Color.clear],
                center: UnitPoint(x: 0.45, y: 0.55),
                startRadius: 0,
                endRadius: 480
            )
            .ignoresSafeArea()
        }
    }
}

// MARK: - Preview

#Preview("Default") {
    AuroraBackground()
}
