import SwiftUI

/// Chat-style transaction history shown inside `ContactDetailContentView` when
/// the user has any P2P traffic with the contact. Bottom-anchored: uses
/// `defaultScrollAnchor(.bottom)` on iOS 17+ and falls back to a manual
/// ScrollViewReader scroll-to-bottom on iOS 15/16.
struct ContactChatHistoryView: View {
    let messages: [ContactChatMessage]
    let contact: PaymentContact
    var currentUserName: String = "You"
    var currentUserAvatarColors: [Color] = [Color(hex: "#A000FF"), Color(hex: "#0099FF")]
    var onMessageTap: ((ContactChatMessage) -> Void)? = nil

    var body: some View {
        if #available(iOS 17.0, *) {
            modernScroll
        } else {
            legacyScroll
        }
    }

    @available(iOS 17.0, *)
    private var modernScroll: some View {
        GeometryReader { geo in
            ScrollView(.vertical, showsIndicators: false) {
                listContent
                    .padding(.vertical, 24)
                    .frame(maxWidth: .infinity, minHeight: geo.size.height, alignment: .bottom)
            }
            .defaultScrollAnchor(.bottom)
        }
    }

    private var legacyScroll: some View {
        GeometryReader { geo in
            ScrollViewReader { proxy in
                ScrollView(.vertical, showsIndicators: false) {
                    listContent
                        .padding(.vertical, 24)
                        .frame(maxWidth: .infinity, minHeight: geo.size.height, alignment: .bottom)
                }
                .onAppear { scrollToBottom(proxy) }
                .onChange(of: messages.count) { _ in scrollToBottom(proxy) }
            }
        }
    }

    private func scrollToBottom(_ proxy: ScrollViewProxy) {
        guard let lastID = items.last?.id else { return }
        DispatchQueue.main.async {
            withAnimation(.easeOut(duration: 0.2)) {
                proxy.scrollTo(lastID, anchor: .bottom)
            }
        }
    }

    private var listContent: some View {
        VStack(spacing: 24) {
            ForEach(items) { item in
                switch item.kind {
                case .dateSeparator(let label):
                    Text(label)
                        .font(.system(size: 12, weight: .medium))
                        .foregroundColor(Color(hex: "#BFC2D7"))
                        .frame(maxWidth: .infinity, alignment: .center)
                        .id(item.id)
                case .message(let message):
                    ContactChatBubble(
                        message: message,
                        contact: contact,
                        currentUserName: currentUserName,
                        currentUserAvatarColors: currentUserAvatarColors,
                        onTap: shouldAllowTap(message)
                            ? { onMessageTap?(message) }
                            : nil
                    )
                    .id(item.id)
                }
            }
        }
    }

    /// Pending receives aren't tappable — only confirmed sends/receives and
    /// requests open the detail sheet.
    private func shouldAllowTap(_ message: ContactChatMessage) -> Bool {
        guard onMessageTap != nil else { return false }
        switch message.role {
        case .incomingReceive(.pending): return false
        default: return true
        }
    }

    // MARK: - Date-grouped layout

    private var items: [Item] {
        var output: [Item] = []
        var lastDate: String? = nil
        for message in messages {
            if message.dateLabel != lastDate {
                output.append(Item(kind: .dateSeparator(message.dateLabel)))
                lastDate = message.dateLabel
            }
            output.append(Item(kind: .message(message)))
        }
        return output
    }

    private struct Item: Identifiable {
        let id = UUID()
        let kind: Kind

        enum Kind {
            case dateSeparator(String)
            case message(ContactChatMessage)
        }
    }
}
