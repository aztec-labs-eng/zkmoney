import SwiftUI

struct ActivityTxProgressRing: View {
    let progress: Double
    let icon: String

    @State private var rotate = false

    var body: some View {
        ZStack {
            Circle()
                .strokeBorder(AppTheme.divider, lineWidth: 3)

            Circle()
                .trim(from: 0, to: max(0.05, CGFloat(progress.clamped(to: 0...1))))
                .stroke(
                    LinearGradient(
                        colors: [AppTheme.purpleAccent, AppTheme.cyanAccent],
                        startPoint: .top,
                        endPoint: .bottomTrailing
                    ),
                    style: StrokeStyle(lineWidth: 3, lineCap: .round)
                )
                .rotationEffect(.degrees(rotate ? 360 : 0))
                .animation(.linear(duration: 2.4).repeatForever(autoreverses: false), value: rotate)

            Circle()
                .fill(Color.white.opacity(0.03))
                .padding(8)

            Image(systemName: icon)
                .font(.appDisplay)
                .foregroundColor(.white)
        }
        .onAppear { rotate = true }
    }
}

struct ActivityTxLoadingBar: View {
    let progress: Double
    let timeRemaining: String

    var body: some View {
        VStack(spacing: 12) {
            Text(timeRemaining)
                .font(.appCardTitleMedium)
                .foregroundColor(AppTheme.primaryText)
            bar
        }
    }

    private var bar: some View {
        ZStack(alignment: .leading) {
            Capsule().fill(Color.white.opacity(0.1))
                .frame(width: 220, height: 6)
            Capsule()
                .fill(LinearGradient(
                    colors: [AppTheme.purpleAccent, AppTheme.cyanAccent],
                    startPoint: .leading,
                    endPoint: .trailing
                ))
                .frame(width: max(12, 220 * CGFloat(progress.clamped(to: 0...1))), height: 4)
                .padding(.horizontal, 1)
        }
    }
}

// MARK: - U10 status pills (Cancelled / Replaced)
//
// Mirrors the existing `StatusPill` look used for Successful / Awaiting claim:
// a small `[icon] [label]` pill with a translucent fill. The CANCELLED pill
// uses the destructive accent (muted gray-red) to read as "no-op outcome";
// REPLACED uses the success-green accent because a successor tx mined the
// same effect.

struct ActivityCancelledStatusPill: View {
    var body: some View {
        StatusPill(
            label: "Cancelled",
            icon: "xmark.octagon.fill",
            labelColor: AppTheme.accentPink,
            iconColor: AppTheme.accentPink
        )
    }
}

struct ActivityReplacedStatusPill: View {
    var body: some View {
        StatusPill(
            label: "Replaced",
            icon: "arrow.triangle.2.circlepath",
            labelColor: AppTheme.accentGreen,
            iconColor: AppTheme.accentGreen
        )
    }
}
