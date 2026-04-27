import SwiftUI

/// "✓✓" delivery indicator. Two overlapping green checkmarks — the
/// confirmation marker on confirmed chat bubbles and similar transaction
/// statuses.
struct DoubleCheckIcon: View {
    var color: Color = Color(hex: "#56E79D")
    var size: CGFloat = 9

    var body: some View {
        ZStack {
            Image(systemName: "checkmark")
                .font(.system(size: size, weight: .bold))
                .foregroundColor(color)
                .offset(x: -size / 3)
            Image(systemName: "checkmark")
                .font(.system(size: size, weight: .bold))
                .foregroundColor(color)
                .offset(x: size / 3)
        }
    }
}

/// Continuously-rotating spinner. Used for pending states in chat bubbles and
/// anywhere "in flight" needs to be telegraphed.
struct RotatingSpinnerIcon: View {
    var size: CGFloat = 10
    var color: Color = Color(hex: "#BFC2D7")
    var systemName: String = "arrow.trianglehead.2.clockwise.rotate.90"
    var period: Double = 1.4

    @State private var rotate = false

    var body: some View {
        Image(systemName: systemName)
            .font(.system(size: size, weight: .medium))
            .foregroundColor(color)
            .rotationEffect(.degrees(rotate ? 360 : 0))
            .animation(.linear(duration: period).repeatForever(autoreverses: false), value: rotate)
            .onAppear { rotate = true }
    }
}
