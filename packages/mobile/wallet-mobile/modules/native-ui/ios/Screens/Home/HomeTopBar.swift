import SwiftUI

struct HomeTopBar: View {
    let userName: String
    let userHandle: String
    var hasUnviewedStory: Bool = true
    var hasUnreadNotifications: Bool = false
    var onAvatarTap: () -> Void = {}
    var onNotificationTap: () -> Void

    private let nameGradient = LinearGradient(
        colors: [.white, Color(hex: "#DEDEDE")],
        startPoint: .leading,
        endPoint: .trailing
    )

    /// `userHandle` is the full tag, e.g. `@honktheg00se.zk.money`. The top bar
    /// shows the raw tag (`@honktheg00se`) on the first line and the domain
    /// suffix (`.zk.money`) underneath. Split at the first dot so the suffix
    /// isn't hardcoded — it stays correct if the network domain ever differs.
    private var tagName: String {
        guard let dotIndex = userHandle.firstIndex(of: ".") else { return userHandle }
        return String(userHandle[..<dotIndex])
    }

    private var tagSuffix: String {
        guard let dotIndex = userHandle.firstIndex(of: ".") else { return "" }
        return String(userHandle[dotIndex...])
    }

    var body: some View {
        HStack {
            HStack(spacing: 8) {
                Button(action: onAvatarTap) {
                    StoryRingAvatar(
                        name: userName,
                        size: 48,
                        hasUnviewedStory: hasUnviewedStory,
                        showNotificationDot: hasUnviewedStory,
                        notificationDotColor: AppTheme.accentPink,
                        unviewedRingColor: AppTheme.cardGradientStart
                    )
                }
                .buttonStyle(.plain)
                .accessibilityLabel(hasUnviewedStory ? "\(userName), story available" : userName)
                .accessibilityHint(hasUnviewedStory ? "Double-tap to view" : "")
                .accessibilityIdentifier("home-avatar")

                VStack(alignment: .leading, spacing: 0) {
                    Text(tagName)
                        .font(.appTitleSmall)
                        .foregroundStyle(nameGradient)
                    Text(tagSuffix)
                        .font(.scaledSen(14, weight: .medium, relativeTo: .body))
                        .foregroundColor(AppTheme.secondaryText)
                }
            }

            Spacer()

            HStack(spacing: 8) {
                GlassCircleButton(action: onNotificationTap, accessibilityLabel: "Notifications") {
                    BellIconShape()
                        .fill(Color.white)
                        .frame(width: 24, height: 24)
                }
                .overlay(alignment: .topTrailing) {
                    if hasUnreadNotifications {
                        Circle()
                            .fill(AppTheme.accentPink)
                            .frame(width: 8, height: 8)
                            .overlay(Circle().stroke(AppTheme.surfaceDark, lineWidth: 1.5))
                            .offset(x: -2, y: 2)
                    }
                }
                .accessibilityIdentifier("home-notifications")
            }
        }
        .padding(.horizontal, 16)
        .padding(.top, 20)
        .padding(.bottom, 16)
        .background(alignment: .top) {
            AuroraTopBarBackdrop(maskFadeStart: 0.7)
                .ignoresSafeArea(edges: .top)
                .allowsHitTesting(false)
        }
    }
}

// MARK: - Preview

#Preview {
    ZStack(alignment: .top) {
        AuroraBackground()

        ScrollView(.vertical, showsIndicators: false) {
            VStack(spacing: 12) {
                ForEach(0..<30, id: \.self) { index in
                    Text("Scroll content row \(index)")
                        .font(.appTitleSmall)
                        .foregroundStyle(Color.white)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, 24)
                }
            }
            .padding(.top, 8)
        }

        HomeTopBar(
            userName: "honktheg00se",
            userHandle: "@honktheg00se.zk.money",
            hasUnviewedStory: true,
            hasUnreadNotifications: true,
            onAvatarTap: { print("avatar_tap") },
            onNotificationTap: { print("notification_tap") }
        )
    }
    .colorScheme(.dark)
}
