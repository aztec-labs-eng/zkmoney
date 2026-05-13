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
            HomeTopBarBackdrop()
                .ignoresSafeArea(edges: .top)
                .allowsHitTesting(false)
        }
    }
}

/// Re-paints the AuroraBackground colours behind the top bar so the violet wash
/// stays visible above the scroll content, then fades to clear at the bottom so
/// scrolling content dissolves into the bar instead of showing through it.
private struct HomeTopBarBackdrop: View {
    var body: some View {
        ZStack {
            AppTheme.surfaceDark

            RadialGradient(
                colors: [Color(hex: "#9907FF").opacity(0.5), Color.clear],
                center: UnitPoint(x: 0.55, y: 0.05),
                startRadius: 0,
                endRadius: 480
            )

            RadialGradient(
                colors: [Color(hex: "#5349FF").opacity(0.4), Color.clear],
                center: UnitPoint(x: 0.50, y: 0.30),
                startRadius: 0,
                endRadius: 480
            )
        }
        .mask(
            LinearGradient(
                stops: [
                    .init(color: .black, location: 0),
                    .init(color: .black, location: 0.7),
                    .init(color: .clear, location: 1.0),
                ],
                startPoint: .top,
                endPoint: .bottom
            )
        )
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
