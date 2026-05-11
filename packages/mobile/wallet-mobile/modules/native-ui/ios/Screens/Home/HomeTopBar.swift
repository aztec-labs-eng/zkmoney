import SwiftUI

struct HomeTopBar: View {
    let userName: String
    let userHandle: String
    var hasUnviewedStory: Bool = true
    var hasUnreadNotifications: Bool = false
    var onAvatarTap: () -> Void = {}
    var onScanTap: () -> Void
    var onNotificationTap: () -> Void

    private let nameGradient = LinearGradient(
        colors: [.white, Color(hex: "#DEDEDE")],
        startPoint: .leading,
        endPoint: .trailing
    )

    var body: some View {
        HStack {
            HStack(spacing: 8) {
                Button(action: onAvatarTap) {
                    StoryRingAvatar(
                        name: userName,
                        size: 48,
                        hasUnviewedStory: hasUnviewedStory
                    )
                }
                .buttonStyle(.plain)
                .accessibilityLabel(hasUnviewedStory ? "\(userName), story available" : userName)
                .accessibilityHint(hasUnviewedStory ? "Double-tap to view" : "")
                .accessibilityIdentifier("home-avatar")

                VStack(alignment: .leading, spacing: 0) {
                    Text(userName)
                        .font(.appTitleSmall)
                        .foregroundStyle(nameGradient)
                    Text(userHandle)
                        .font(.appBodyMedium)
                        .foregroundColor(Color(hex: "#BAB7C0"))
                }
            }

            Spacer()

            HStack(spacing: 8) {
                GlassCircleButton(action: onScanTap, accessibilityLabel: "Scan QR") {
                    ScanIconShape()
                        .fill(Color.white)
                        .frame(width: 24, height: 24)
                }
                .accessibilityIdentifier("home-scan")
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
    }
}

// MARK: - Preview

#Preview {
    ZStack(alignment: .top) {
        AppTheme.backgroundGradient.ignoresSafeArea()
        HomeTopBar(
            userName: "Honk",
            userHandle: "@honktheg00se",
            hasUnviewedStory: true,
            hasUnreadNotifications: true,
            onAvatarTap: { print("avatar_tap") },
            onScanTap: { print("scan_tap") },
            onNotificationTap: { print("notification_tap") }
        )
    }
}
