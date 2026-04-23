import SwiftUI

struct ActivityTxProgressRing: View {
    let progress: Double
    let icon: String

    @State private var rotate = false

    var body: some View {
        ZStack {
            Circle()
                .strokeBorder(Color.white.opacity(0.08), lineWidth: 3)

            Circle()
                .trim(from: 0, to: max(0.05, CGFloat(progress.clamped(to: 0...1))))
                .stroke(
                    LinearGradient(
                        colors: [Color(hex: "#A000FF"), Color(hex: "#0099FF")],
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
                .font(.system(size: 32, weight: .semibold))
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
                .font(.system(size: 16, weight: .medium))
                .foregroundColor(Color(hex: "#FDFDFD"))
            bar
        }
    }

    private var bar: some View {
        ZStack(alignment: .leading) {
            Capsule().fill(Color.white.opacity(0.1))
                .frame(width: 220, height: 6)
            Capsule()
                .fill(LinearGradient(
                    colors: [Color(hex: "#A000FF"), Color(hex: "#0099FF")],
                    startPoint: .leading,
                    endPoint: .trailing
                ))
                .frame(width: max(12, 220 * CGFloat(progress.clamped(to: 0...1))), height: 4)
                .padding(.horizontal, 1)
        }
    }
}
