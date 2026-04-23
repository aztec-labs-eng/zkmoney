import SwiftUI

struct HomeTopBar: View {
    let userName: String
    let userHandle: String
    var hasNotification: Bool = true
    var hasUnviewedStory: Bool = true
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
                        hasUnviewedStory: hasUnviewedStory,
                        showNotificationDot: hasNotification
                    )
                }
                .buttonStyle(.plain)
                .accessibilityLabel(hasUnviewedStory ? "\(userName), story available" : userName)
                .accessibilityHint(hasUnviewedStory ? "Double-tap to view" : "")
                .accessibilityIdentifier("home-avatar")

                VStack(alignment: .leading, spacing: 0) {
                    Text(userName)
                        .font(.system(size: 20, weight: .semibold))
                        .foregroundStyle(nameGradient)
                    Text(userHandle)
                        .font(.system(size: 14, weight: .medium))
                        .foregroundColor(Color(hex: "#BAB7C0"))
                }
            }

            Spacer()

            HStack(spacing: 8) {
                GlassCircleButton(action: onScanTap, accessibilityLabel: "Scan QR") {
                    Image(systemName: "qrcode.viewfinder")
                        .font(.system(size: 18, weight: .medium))
                        .foregroundColor(.white)
                }
                .accessibilityIdentifier("home-scan")
                GlassCircleButton(action: onNotificationTap, accessibilityLabel: "Notifications") {
                    Image(systemName: "bell.fill")
                        .font(.system(size: 16, weight: .medium))
                        .foregroundColor(.white)
                }
                .accessibilityIdentifier("home-notifications")
            }
        }
        .padding(.horizontal, 16)
        .padding(.top, 20)
        .padding(.bottom, 16)
    }
}
