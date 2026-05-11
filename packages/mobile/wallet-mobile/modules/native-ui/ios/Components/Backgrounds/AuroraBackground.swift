import SwiftUI

struct AuroraBackground: View {
    var body: some View {
        ZStack {
            AppTheme.surfaceDark.ignoresSafeArea()

            RadialGradient(
                gradient: Gradient(stops: [
                    .init(color: Color(hex: "#9907FF"), location: 0.00),
                    .init(color: Color(hex: "#8718FF"), location: 0.10),
                    .init(color: Color(hex: "#7529FF").opacity(0.95), location: 0.22),
                    .init(color: Color(hex: "#5A2DFF").opacity(0.9), location: 0.34),
                    .init(color: Color(hex: "#3B1D84").opacity(0.85), location: 0.48),
                    .init(color: Color(hex: "#2E1865").opacity(0.8), location: 0.60),
                    .init(color: Color(hex: "#1A1046").opacity(0.7), location: 0.72),
                    .init(color: Color(hex: "#0D0B17").opacity(0.85), location: 0.86),
                    .init(color: AppTheme.surfaceDark, location: 1.00),
                ]),
                center: UnitPoint(x: 0.25, y: 0.0),
                startRadius: 0,
                endRadius: 700
            )
            .ignoresSafeArea()
        }
    }
}

// MARK: - Preview

#Preview {
    AuroraBackground()
}
