import SwiftUI

/// "✓✓" delivery indicator. Streamline Remix `micro/check` traced from Figma —
/// two overlapping cursive checkmarks in the Figma green `#56E79D` by default.
/// Used as the confirmation marker on confirmed chat bubbles and similar
/// transaction statuses. The `size` parameter sets the frame side in points
/// (the Figma asset is 14×14).
struct DoubleCheckIcon: View {
    var color: Color = Color(hex: "#56E79D")
    var size: CGFloat = 14

    var body: some View {
        MicroDoubleCheckIconShape()
            .fill(color)
            .frame(width: size, height: size)
    }
}

/// Continuously-rotating spinner. Used for pending states in chat bubbles and
/// anywhere "in flight" needs to be telegraphed.
struct RotatingSpinnerIcon: View {
    var size: CGFloat = 10
    var color: Color = AppTheme.secondaryText
    var period: Double = 1.4

    @State private var rotate = false

    var body: some View {
        // Open-arc loading ring (Figma): a circle with ~20% trimmed away so the
        // gap reads as "spinning". Replaces the old SF-Symbol two-arrow glyph so
        // the cancel-window spinner matches the chat-pending spinner exactly.
        Circle()
            .trim(from: 0, to: 0.8)
            .stroke(color, style: StrokeStyle(lineWidth: max(1.5, size * 0.12), lineCap: .round))
            .frame(width: size, height: size)
            .rotationEffect(.degrees(rotate ? 360 : 0))
            .animation(.linear(duration: period).repeatForever(autoreverses: false), value: rotate)
            .onAppear { rotate = true }
    }
}

// MARK: - Preview

#Preview("Double Check") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        HStack(spacing: 24) {
            DoubleCheckIcon()
            DoubleCheckIcon(color: AppTheme.accentGold, size: 14)
            DoubleCheckIcon(color: .white, size: 18)
        }
    }
}

#Preview("Rotating Spinner") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        HStack(spacing: 24) {
            RotatingSpinnerIcon()
            RotatingSpinnerIcon(size: 18, color: .white)
            RotatingSpinnerIcon(size: 28, color: AppTheme.accentPink, period: 0.8)
        }
    }
}
