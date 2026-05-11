import SwiftUI

struct SecurityMeterView: View {
    let level: SecurityLevelValue
    var onTap: (() -> Void)?

    var body: some View {
        Button(action: { onTap?() }) {
            HStack(alignment: .center, spacing: 24) {
                VStack(alignment: .leading, spacing: 10) {
                    HStack(spacing: 4) {
                        Text("Security level:")
                            .font(.sen(20, weight: .medium))
                            .foregroundColor(.white)
                        Text(level.displayLabel)
                            .font(.sen(20, weight: .medium))
                            .foregroundColor(level.displayColor)
                    }
                    Text("Backup your account")
                        .font(.sen(15, weight: .regular))
                        .foregroundColor(.white)
                }
                Spacer()
                meterBars
            }
            .padding(.horizontal, 18)
            .padding(.vertical, 26)
            .background(meterBackground)
            .clipShape(RoundedRectangle(cornerRadius: 12))
        }
        .buttonStyle(ScaleButtonStyle())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Security level")
        .accessibilityValue(level.displayLabel)
        .accessibilityHint("Double tap to set up account backup")
    }

    /// 3 capsule bars at ascending heights (12 / 20 / 28). Filled bars are in
    /// the level's accent color; unfilled bars are a dim variant of the same
    /// color so the meter still reads as "Low/Med/High" rather than gray.
    private var meterBars: some View {
        HStack(alignment: .bottom, spacing: 4) {
            bar(height: 12, filled: level.filledBars >= 1)
            bar(height: 20, filled: level.filledBars >= 2)
            bar(height: 28, filled: level.filledBars >= 3)
        }
        .frame(height: 28)
    }

    private func bar(height: CGFloat, filled: Bool) -> some View {
        Capsule()
            .fill(filled ? level.displayColor : Color.white.opacity(0.30))
            .frame(width: 5, height: height)
    }

    /// Three-layer background mirroring the Figma meter card. The Figma's
    /// accent is a soft glow concentrated in the TOP-RIGHT corner — not a
    /// sweeping diagonal band. We use a radial gradient anchored at the
    /// top-right unit point for the highlight, over a diagonal dark fade
    /// that deepens toward the bottom-left.
    ///
    ///   1. Solid deep indigo base.
    ///   2. Diagonal dark fade — deepens the lower-left.
    ///   3. Radial accent at the top-right corner — soft, contained.
    private var meterBackground: some View {
        ZStack {
            Color(hex: "#180074")
            AngledLinearGradient(
                angleDegrees: 225, // flow toward bottom-left → dark corner there
                stops: [
                    .init(color: Color.black.opacity(0), location: 0.30),
                    .init(color: Color.black.opacity(0.55), location: 1.0),
                ]
            )
            RadialGradient(
                gradient: Gradient(stops: [
                    .init(color: Color.white.opacity(0.35), location: 0),
                    .init(color: Color.white.opacity(0.10), location: 0.30),
                    .init(color: Color.clear, location: 0.75),
                ]),
                center: UnitPoint(x: 0.95, y: 0.0),
                startRadius: 0,
                endRadius: 180
            )
        }
    }
}

/// LinearGradient whose direction is specified by a CSS-style angle in degrees
/// (0° = top, 90° = right, 180° = bottom). SwiftUI's LinearGradient uses
/// UnitPoints which can't express arbitrary angles, so we compute the
/// start/end UnitPoints from the angle.
private struct AngledLinearGradient: View {
    let angleDegrees: Double
    let stops: [Gradient.Stop]

    var body: some View {
        let radians = (angleDegrees - 90) * .pi / 180 // CSS 0°=top → our x-axis rotation
        let dx = cos(radians) / 2
        let dy = sin(radians) / 2
        let start = UnitPoint(x: 0.5 - dx, y: 0.5 - dy)
        let end = UnitPoint(x: 0.5 + dx, y: 0.5 + dy)
        return LinearGradient(stops: stops, startPoint: start, endPoint: end)
    }
}

// MARK: - Previews (Session 1 design/QA parity for the 3 meter states)

#Preview("Low") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        SecurityMeterView(level: .low).padding(20)
    }
}

#Preview("Medium") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        SecurityMeterView(level: .medium).padding(20)
    }
}

#Preview("High") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        SecurityMeterView(level: .high).padding(20)
    }
}
