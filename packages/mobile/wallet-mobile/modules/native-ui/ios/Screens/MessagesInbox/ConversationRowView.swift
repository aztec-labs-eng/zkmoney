import SwiftUI

enum ConversationBucket {
    case accepted
    case request
}

struct ConversationRowView: View {
    let item: InboxConversationItem
    let bucket: ConversationBucket
    let onTap: () -> Void
    let onAccept: () -> Void
    let onBlock: () -> Void

    private let accentGradient = LinearGradient(
        colors: [Color(hex: "#A000FF"), Color(hex: "#0099FF")],
        startPoint: .bottomLeading,
        endPoint: .topTrailing
    )

    var body: some View {
        Button(action: onTap) {
            HStack(spacing: 12) {
                avatar
                VStack(alignment: .leading, spacing: 4) {
                    HStack(alignment: .firstTextBaseline) {
                        Text(item.display)
                            .font(.system(size: 15, weight: .semibold))
                            .foregroundStyle(.white)
                            .lineLimit(1)
                        Spacer()
                        if let ts = item.lastMessageTimestamp {
                            Text(formatTimestamp(ts))
                                .font(.system(size: 11, weight: .medium))
                                .foregroundStyle(Color(hex: "#8A8A8A"))
                        }
                    }
                    HStack(spacing: 6) {
                        Text(item.lastMessagePreview ?? previewFallback)
                            .font(.system(size: 13, weight: .regular))
                            .foregroundStyle(Color(hex: "#C5C5C5"))
                            .lineLimit(1)
                        if item.isActive == false {
                            Text("Read-only")
                                .font(.system(size: 10, weight: .semibold))
                                .foregroundStyle(Color(hex: "#8A8A8A"))
                                .padding(.horizontal, 6)
                                .padding(.vertical, 2)
                                .background(Color(hex: "#1F1F1F"))
                                .clipShape(Capsule())
                        }
                        Spacer()
                        if item.unread {
                            Circle()
                                .fill(Color(hex: "#FF3B30"))
                                .frame(width: 8, height: 8)
                        }
                    }
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
            .background(Color(hex: "#111111"))
            .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
        }
        .buttonStyle(.plain)
        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
            if bucket == .request {
                Button(role: .destructive, action: onBlock) {
                    Label("Block", systemImage: "hand.raised.slash")
                }
                Button(action: onAccept) {
                    Label("Accept", systemImage: "checkmark.circle")
                }
                .tint(.green)
            }
        }
        .contextMenu {
            if bucket == .request {
                Button(action: onAccept) { Label("Accept", systemImage: "checkmark.circle") }
                Button(role: .destructive, action: onBlock) {
                    Label("Block", systemImage: "hand.raised.slash")
                }
            }
        }
    }

    private var avatar: some View {
        ZStack {
            Circle()
                .fill(item.labelKind == "tag" ? AnyShapeStyle(accentGradient) : AnyShapeStyle(Color(hex: "#1F1F1F")))
                .frame(width: 40, height: 40)
            Text(avatarInitial)
                .font(.system(size: 15, weight: .semibold))
                .foregroundStyle(.white)
        }
    }

    private var avatarInitial: String {
        let display = item.display
        if display.hasPrefix("@"), display.count > 1 {
            return String(display[display.index(after: display.startIndex)]).uppercased()
        }
        if display.hasPrefix("0x"), display.count > 3 {
            let idx = display.index(display.startIndex, offsetBy: 2)
            return String(display[idx]).uppercased()
        }
        return display.first.map { String($0).uppercased() } ?? "?"
    }

    private var previewFallback: String {
        bucket == .request ? "New message request" : "No messages yet"
    }

    private func formatTimestamp(_ timestampMs: Double) -> String {
        let date = Date(timeIntervalSince1970: timestampMs / 1000)
        let calendar = Calendar.current
        let formatter = DateFormatter()
        if calendar.isDateInToday(date) {
            formatter.dateFormat = "HH:mm"
        } else if calendar.isDateInYesterday(date) {
            return "Yesterday"
        } else {
            formatter.dateFormat = "dd MMM"
        }
        return formatter.string(from: date)
    }
}
