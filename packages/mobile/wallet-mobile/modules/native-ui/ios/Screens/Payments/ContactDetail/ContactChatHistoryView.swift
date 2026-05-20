import SwiftUI

/// Chat-style transaction history shown inside `ContactDetailContentView` when
/// the user has any P2P traffic with the contact. Bottom-anchored: uses
/// `defaultScrollAnchor(.bottom)` on iOS 17+ and falls back to a manual
/// ScrollViewReader scroll-to-bottom on iOS 15/16.
struct ContactChatHistoryView: View {
    let messages: [ContactChatMessage]
    let contact: PaymentContact
    var currentUserName: String = "You"
    var currentUserAvatarColors: [Color] = [AppTheme.purpleAccent, AppTheme.cyanAccent]
    /// Top padding applied to the scrolled content so messages start below
    /// an overlaying top bar at rest, while still letting the ScrollView's
    /// own frame extend up under that bar so older messages can scroll
    /// gradually under the bar's fading backdrop.
    var topInset: CGFloat = 24
    /// Same idea as `topInset`, but for the bottom — pushes the latest
    /// message above an overlaying bottom action bar, while the ScrollView's
    /// frame itself extends down behind the bar so newer/older content can
    /// scroll under the bar's fading backdrop.
    var bottomInset: CGFloat = 24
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
                    .padding(.top, topInset)
                    .padding(.bottom, bottomInset)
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
                        .padding(.top, topInset)
                        .padding(.bottom, 24)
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
                        .font(.appCaptionMedium)
                        .foregroundColor(AppTheme.secondaryText)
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

    /// Pending P2P receives aren't tappable — there's no useful detail to show
    /// before the L2 tx lands. Pending L1 deposits *are* tappable so the user
    /// can watch the bridge timeline; both pending and confirmed L1 withdrawals
    /// are already tappable through the default branch.
    private func shouldAllowTap(_ message: ContactChatMessage) -> Bool {
        guard onMessageTap != nil else { return false }
        switch message.role {
        case .incomingReceive(.pending): return contact.isL1Address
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

// MARK: - Preview

private let previewChatHistoryContact = PaymentContact(
    id: "alice",
    name: "Alice Anderson",
    tag: "@alice",
    address: nil,
    addressKind: "aztec-l2",
    provenance: nil,
    avatarColors: [AppTheme.purpleAccent, AppTheme.cyanAccent]
)

#Preview("With messages") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        ContactChatHistoryView(
            messages: [
                ContactChatMessage(
                    id: "1",
                    dateLabel: "02 February",
                    timeLabel: "09:30",
                    amount: "+$15.00",
                    role: .incomingReceive(status: .confirmed)
                ),
                ContactChatMessage(
                    id: "2",
                    dateLabel: "03 February",
                    timeLabel: "11:15",
                    amount: "-$25.00",
                    role: .outgoingSend(status: .confirmed)
                ),
                ContactChatMessage(
                    id: "3",
                    dateLabel: "03 February",
                    timeLabel: "11:20",
                    amount: "$50.00",
                    role: .outgoingRequest
                ),
                ContactChatMessage(
                    id: "4",
                    dateLabel: "03 February",
                    timeLabel: "11:25",
                    amount: "$30.00",
                    role: .incomingRequest
                ),
            ],
            contact: previewChatHistoryContact,
            currentUserName: "Honk",
            onMessageTap: { msg in print("tap \(msg.id)") }
        )
    }
}

#Preview("Empty") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        ContactChatHistoryView(
            messages: [],
            contact: previewChatHistoryContact
        )
    }
}
