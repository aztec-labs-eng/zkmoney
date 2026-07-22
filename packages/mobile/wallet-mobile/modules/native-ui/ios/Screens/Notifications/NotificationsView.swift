import SwiftUI

struct AppNotification: Identifiable {
    let id: String
    let title: String
    let description: String
    let timestamp: Date
    let systemIcon: String
    var isUnread: Bool = false
}

struct NotificationsView: View {
    let notifications: [AppNotification]
    var onBack: () -> Void = {}
    var onSettings: () -> Void = {}
    var onMarkAsRead: () -> Void = {}
    var onNotificationTap: (String) -> Void = { _ in }

    private var unreadCount: Int {
        notifications.filter(\.isUnread).count
    }

    private var sections: [DateGroupedSection<AppNotification>] {
        DateGrouping.group(notifications.sorted { $0.timestamp > $1.timestamp }, by: \.timestamp)
    }

    var body: some View {
        ZStack(alignment: .top) {
            AuroraBackground()

            ScrollView(.vertical, showsIndicators: false) {
                VStack(spacing: 24) {
                    unreadHeader

                    ForEach(sections) { section in
                        VStack(alignment: .leading, spacing: 8) {
                            Text(section.dateLabel)
                                .font(.appCaptionMedium)
                                .foregroundColor(AppTheme.secondaryText)

                            ForEach(section.items) { notification in
                                Button {
                                    onNotificationTap(notification.id)
                                } label: {
                                    NotificationRow(notification: notification)
                                }
                                .buttonStyle(.plain)
                                .accessibilityIdentifier("notification-\(notification.id)")
                            }
                        }
                    }

                    Color.clear.frame(height: 140)
                }
                .padding(.horizontal, 24)
                .padding(.top, 80)
            }

            topBar
        }
        .colorScheme(.dark)
        .disableScrollViewTouchDelay()
    }

    private var unreadHeader: some View {
        HStack {
            HStack(spacing: 8) {
                Text("Unread")
                    .font(.appTitleMedium)
                    .foregroundColor(.white)

                if unreadCount > 0 {
                    Text("\(unreadCount)")
                        .font(.appCaptionMedium)
                        .foregroundColor(.white)
                        .frame(minWidth: 20, minHeight: 20)
                        .padding(.horizontal, 4)
                        .background(Capsule().fill(AppTheme.purpleCyanGradient))
                }
            }

            Spacer()

            Button(action: onMarkAsRead) {
                Text("Mark as read")
                    .font(.appBodyMedium)
                    .foregroundColor(.white)
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("notifications-mark-as-read")
        }
    }

    private var topBar: some View {
        TopNavBar(
            title: "Notifications",
            leading: {
                TopNavIconButton(systemName: "arrow.left", accessibilityLabel: "Back", action: onBack)
            },
            trailing: {
                // Settings button intentionally hidden — no notifications settings screen is wired up yet.
                // TopNavIconButton(systemName: "slider.horizontal.3", accessibilityLabel: "Settings", action: onSettings)
                EmptyView()
            }
        )
        .background(alignment: .top) {
            AuroraTopBarBackdrop(maskFadeStart: 0.7)
                .ignoresSafeArea(edges: .top)
                .allowsHitTesting(false)
        }
    }
}

private struct NotificationRow: View {
    let notification: AppNotification

    var body: some View {
        HStack(spacing: 8) {
            iconBubble
                .overlay(alignment: .topTrailing) {
                    if notification.isUnread {
                        Circle()
                            .fill(AppTheme.accentPink)
                            .frame(width: 8, height: 8)
                            .offset(x: 1, y: -1)
                    }
                }

            VStack(alignment: .leading, spacing: 4) {
                Text(notification.title)
                    .font(.appCardTitleMedium)
                    .foregroundColor(AppTheme.primaryText)
                Text(notification.description)
                    .font(.appCaption)
                    .foregroundColor(AppTheme.secondaryText)
            }

            Spacer(minLength: 12)

            Text(TimestampDisplay.relativeShort(notification.timestamp))
                .font(.appCaptionMedium)
                .foregroundColor(AppTheme.primaryText)
        }
        .padding(12)
        .background(rowBackground)
    }

    private var iconBubble: some View {
        ZStack {
            Circle()
                .fill(Color.white.opacity(0.03))
                .shadow(color: .black.opacity(0.1), radius: 4, x: 0, y: 0)

            Image(systemName: notification.systemIcon)
                .font(.appCardTitleMedium)
                .foregroundColor(.white)
        }
        .frame(width: 40, height: 40)
    }

    @ViewBuilder
    private var rowBackground: some View {
        if notification.isUnread {
            RoundedRectangle(cornerRadius: 12)
                .fill(
                    LinearGradient(
                        colors: [
                            AppTheme.purpleAccent.opacity(0.25),
                            AppTheme.cyanAccent.opacity(0.25)
                        ],
                        startPoint: .leading,
                        endPoint: .trailing
                    )
                )
                .overlay(
                    RoundedRectangle(cornerRadius: 12)
                        .strokeBorder(AppTheme.purpleAccent, lineWidth: 1)
                )
        } else {
            RoundedRectangle(cornerRadius: 12)
                .fill(Color.white.opacity(0.05))
                .overlay(
                    RoundedRectangle(cornerRadius: 12)
                        .strokeBorder(Color.white.opacity(0.1), lineWidth: 1)
                )
        }
    }
}

// MARK: - Preview

#Preview("With notifications") {
    NotificationsView(
        notifications: [
            AppNotification(
                id: "1",
                title: "Payment received",
                description: "You received 25.00 BOLD from honktheg00se",
                timestamp: Date().addingTimeInterval(-60 * 5),
                systemIcon: "arrow.down.left",
                isUnread: true
            ),
            AppNotification(
                id: "2",
                title: "Withdrawal complete",
                description: "Your withdrawal of 100.00 BOLD has been processed",
                timestamp: Date().addingTimeInterval(-60 * 60 * 3),
                systemIcon: "checkmark.circle",
                isUnread: true
            ),
            AppNotification(
                id: "3",
                title: "Deposit confirmed",
                description: "Your deposit of 50.00 BOLD was confirmed on-chain",
                timestamp: Date().addingTimeInterval(-60 * 60 * 24 * 2),
                systemIcon: "arrow.up.right",
                isUnread: false
            )
        ],
        onBack: { print("back") },
        onSettings: { print("settings") },
        onMarkAsRead: { print("mark_as_read") },
        onNotificationTap: { id in print("tap_\(id)") }
    )
}
