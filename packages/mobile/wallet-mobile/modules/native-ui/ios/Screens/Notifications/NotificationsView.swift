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
    var onClearAll: () -> Void = {}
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
                                .font(.system(size: 12, weight: .medium))
                                .foregroundColor(Color(hex: "#BFC2D7"))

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
                    .font(.system(size: 24, weight: .semibold))
                    .foregroundColor(.white)

                if unreadCount > 0 {
                    Text("\(unreadCount)")
                        .font(.system(size: 12, weight: .medium))
                        .foregroundColor(.white)
                        .frame(minWidth: 20, minHeight: 20)
                        .padding(.horizontal, 4)
                        .background(
                            Capsule().fill(
                                LinearGradient(
                                    colors: [Color(hex: "#A000FF"), Color(hex: "#0099FF")],
                                    startPoint: .leading,
                                    endPoint: .trailing
                                )
                            )
                        )
                }
            }

            Spacer()

            Button(action: onClearAll) {
                Text("Clear All")
                    .font(.system(size: 14, weight: .medium))
                    .foregroundColor(.white)
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("notifications-clear-all")
        }
    }

    private var topBar: some View {
        TopNavBar(
            title: "Notifications",
            leading: {
                TopNavIconButton(systemName: "arrow.left", accessibilityLabel: "Back", action: onBack)
            },
            trailing: {
                TopNavIconButton(systemName: "slider.horizontal.3", accessibilityLabel: "Settings", action: onSettings)
            }
        )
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
                            .fill(Color(hex: "#FE708B"))
                            .frame(width: 8, height: 8)
                            .offset(x: 1, y: -1)
                    }
                }

            VStack(alignment: .leading, spacing: 4) {
                Text(notification.title)
                    .font(.system(size: 16, weight: .medium))
                    .foregroundColor(Color(hex: "#FDFDFD"))
                Text(notification.description)
                    .font(.system(size: 12))
                    .foregroundColor(Color(hex: "#BFC2D7"))
            }

            Spacer(minLength: 12)

            Text(TimestampDisplay.relativeShort(notification.timestamp))
                .font(.system(size: 12, weight: .medium))
                .foregroundColor(Color(hex: "#FDFDFD"))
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
                .font(.system(size: 16, weight: .medium))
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
                            Color(hex: "#A000FF").opacity(0.25),
                            Color(hex: "#0099FF").opacity(0.25)
                        ],
                        startPoint: .leading,
                        endPoint: .trailing
                    )
                )
                .overlay(
                    RoundedRectangle(cornerRadius: 12)
                        .strokeBorder(Color(hex: "#A000FF"), lineWidth: 1)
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
