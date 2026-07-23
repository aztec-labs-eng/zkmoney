import SwiftUI

struct StoryRingAvatar: View {
    let name: String
    var size: CGFloat = 48
    var ringWidth: CGFloat = 2
    var ringGap: CGFloat = 2
    var hasUnviewedStory: Bool = true
    var showNotificationDot: Bool = false
    var notificationDotColor: Color = Color(hex: "#F1F332")
    /// Ring color shown while `hasUnviewedStory` is true. Defaults to the
    /// gold "story" accent; the Home top bar overrides it with the brand
    /// purple (`#A000FF`) to match the design.
    var unviewedRingColor: Color = AppTheme.accentGold

    private var outerSize: CGFloat { size + (ringWidth + ringGap) * 2 }
    private var ringColor: Color {
        hasUnviewedStory ? unviewedRingColor : .white
    }

    var body: some View {
        ZStack(alignment: .topTrailing) {
            Circle()
                .strokeBorder(ringColor, lineWidth: ringWidth)
                .frame(width: outerSize, height: outerSize)
                .animation(.easeInOut(duration: 0.25), value: hasUnviewedStory)
                .overlay(
                    Circle()
                        .fill(
                            LinearGradient(
                                colors: [Color(hex: "#9907FF"), Color(hex: "#2E6DFE")],
                                startPoint: .topLeading,
                                endPoint: .bottomTrailing
                            )
                        )
                        .frame(width: size, height: size)
                        .overlay(
                            Text(String(name.prefix(1)).uppercased())
                                .font(.system(size: size * 0.42, weight: .semibold))
                                .foregroundColor(.white)
                        )
                )

            if showNotificationDot {
                Circle()
                    .fill(notificationDotColor)
                    .frame(width: max(6, size * 0.18), height: max(6, size * 0.18))
                    .overlay(Circle().stroke(AppTheme.surfaceDark, lineWidth: 1.5))
                    .offset(x: 2, y: -2)
            }
        }
        .frame(width: outerSize, height: outerSize)
    }
}

// MARK: - Preview

#Preview("Variants") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        HStack(spacing: 20) {
            StoryRingAvatar(name: "Honk")
            StoryRingAvatar(name: "Alice", hasUnviewedStory: false)
            StoryRingAvatar(name: "Bob", showNotificationDot: true)
            StoryRingAvatar(name: "Carol", size: 64)
        }
        .padding(24)
    }
}
