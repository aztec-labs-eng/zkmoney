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
                        hasUnviewedStory: false,
                        showNotificationDot: hasUnviewedStory,
                        notificationDotColor: AppTheme.accentPink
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
                        .foregroundColor(AppTheme.secondaryText)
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
            userName: "Honk",
            userHandle: "@honktheg00se",
            hasUnviewedStory: true,
            hasUnreadNotifications: true,
            onAvatarTap: { print("avatar_tap") },
            onScanTap: { print("scan_tap") },
            onNotificationTap: { print("notification_tap") }
        )
    }
    .colorScheme(.dark)
}
