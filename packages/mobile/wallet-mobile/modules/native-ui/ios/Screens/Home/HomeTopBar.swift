import SwiftUI

struct HomeTopBar: View {
    let userName: String
    let userHandle: String
    var hasUnviewedStory: Bool = true
    var hasUnreadNotifications: Bool = false
    /// Tag registration progress: "none" | "pending" | "escalated" | "failed".
    /// Anything but "none" renders a status capsule under the tag.
    var registrationState: String = "none"
    var onAvatarTap: () -> Void = {}
    var onNotificationTap: () -> Void
    /// History / clock icon → Activity (frame 1 top bar). Defaults to a no-op so
    /// existing previews that don't wire it still compile.
    var onHistoryTap: () -> Void = {}
    var onRegistrationBadgeTap: () -> Void = {}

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

    private var registrationBadgeLabel: String? {
        switch registrationState {
        case "pending": return "Registering…"
        case "escalated": return "Still registering — tap for info"
        case "failed": return "Tag unavailable — tap to fix"
        default: return nil
        }
    }

    private var registrationBadgeColor: Color {
        switch registrationState {
        case "failed": return AppTheme.accentPink
        case "escalated": return Color.orange
        default: return AppTheme.secondaryText
        }
    }

    var body: some View {
        HStack {
            HStack(spacing: 8) {
                Button(action: onAvatarTap) {
                    // Plain gradient avatar (frame 1). The Story ring was dropped
                    // — the avatar now opens Profile, not the story.
                    GradientInitialAvatar(
                        name: userName,
                        colors: [AppTheme.purpleAccent, AppTheme.cyanAccent],
                        size: 40
                    )
                }
                .buttonStyle(.plain)
                .accessibilityLabel("\(userName), profile")
                .accessibilityHint("Double-tap to open your profile")
                .accessibilityIdentifier("home-avatar")

                VStack(alignment: .leading, spacing: 0) {
                    Text(tagName)
                        .font(.appTitleSmall)
                        .foregroundStyle(nameGradient)
                    Text(tagSuffix)
                        .font(.scaledSen(14, weight: .medium, relativeTo: .body))
                        .foregroundColor(AppTheme.secondaryText)
                    if let badgeLabel = registrationBadgeLabel {
                        Button(action: onRegistrationBadgeTap) {
                            Text(badgeLabel)
                                .font(.scaledInter(11, weight: .semibold, relativeTo: .caption2))
                                .foregroundColor(registrationBadgeColor)
                                .padding(.horizontal, 8)
                                .padding(.vertical, 3)
                                .background(registrationBadgeColor.opacity(0.15))
                                .clipShape(Capsule())
                        }
                        .buttonStyle(.plain)
                        .padding(.top, 3)
                        .accessibilityLabel("Tag registration status: \(badgeLabel)")
                        .accessibilityIdentifier("home-registration-badge")
                    }
                }
            }

            Spacer()

            HStack(spacing: 12) {
                GlassCircleButton(action: onHistoryTap, accessibilityLabel: "Activity") {
                    HistoryClockIconShape()
                        .fill(Color.white, style: FillStyle(eoFill: true))
                        .frame(width: 24, height: 24)
                }
                .accessibilityIdentifier("home-history")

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

#Preview("Unread indicators") {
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

#Preview("Registration pending") {
    ZStack(alignment: .top) {
        AuroraBackground()
        HomeTopBar(
            userName: "honktheg00se",
            userHandle: "@honktheg00se.zk.money",
            registrationState: "pending",
            onNotificationTap: {}
        )
    }
    .colorScheme(.dark)
}

#Preview("Registration escalated") {
    ZStack(alignment: .top) {
        AuroraBackground()
        HomeTopBar(
            userName: "honktheg00se",
            userHandle: "@honktheg00se.zk.money",
            registrationState: "escalated",
            onNotificationTap: {}
        )
    }
    .colorScheme(.dark)
}

#Preview("Registration failed") {
    ZStack(alignment: .top) {
        AuroraBackground()
        HomeTopBar(
            userName: "honktheg00se",
            userHandle: "@honktheg00se.zk.money",
            registrationState: "failed",
            onNotificationTap: {}
        )
    }
    .colorScheme(.dark)
}
