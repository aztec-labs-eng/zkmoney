import SwiftUI

/// Per-contact P2P history screen. Renders the contact's chat-style history,
/// the Request/Send CTAs, and a tap-detail sheet for individual messages.
/// Owns its own sheet-presentation state so the React side only sees high-level
/// events (back, send, request, cancel-request, incoming-request-tap).
struct ContactDetailContentView: View {
    @ObservedObject var viewModel: ContactDetailViewModel

    var onBack: () -> Void = {}
    var onSend: () -> Void = {}
    var onRequest: () -> Void = {}
    var onDeposit: () -> Void = {}
    var onWithdraw: () -> Void = {}
    var onCancelRequest: (String) -> Void = { _ in }
    /// "Cancel payment" on a pending sent-transfer detail (frame 7458-6276).
    var onCancelPayment: (String) -> Void = { _ in }
    /// Tap on an incoming-request bubble. React opens the RequestPay review
    /// sheet (the unified accept surface) instead of a local detail sheet.
    var onIncomingRequestTap: (String) -> Void = { _ in }
    var onBridgeTxTap: (String) -> Void = { _ in }
    var onDeleteContact: () -> Void = {}
    /// "See all N transactions" tap on the received-transfer detail (frame 14).
    var onSeeAllTransactions: () -> Void = {}
    /// Transaction ID row tap on a bubble detail sheet. Carries the message's
    /// `explorerUrl`; React opens it via `Linking`.
    var onOpenExplorer: (String) -> Void = { _ in }

    @State private var selectedMessage: ContactChatMessage? = nil
    @State private var profileSheetVisible: Bool = false
    /// Latched when the user taps the contact-identity hero inside the
    /// bubble detail sheet. SwiftUI doesn't chain sheets reliably, so we
    /// dismiss the detail sheet (clear `selectedMessage`) and re-open the
    /// profile sheet from the `.sheet(onDismiss:)` callback.
    @State private var pendingShowProfile: Bool = false
    /// The message the detail overlay renders. Held separately from
    /// `selectedMessage` so the card keeps its content through the slide-down
    /// dismiss transition after `selectedMessage` clears to nil.
    @State private var lastDetailMessage: ContactChatMessage? = nil

    var body: some View {
        ZStack(alignment: .top) {
            AuroraBackground()

            // Chat fills the entire ZStack so the scroll view extends *behind*
            // the bottom action bar. `bottomInset` reserves visual space so
            // the latest bubble sits above the bar at rest, while older
            // content scrolls under the bar through its fading backdrop.
            Group {
                if viewModel.messages.isEmpty {
                    VStack(spacing: 0) {
                        Spacer(minLength: 0)
                        ContactDetailEmptyState()
                        Spacer(minLength: 0)
                    }
                    // Center the illustration in the visible region between the
                    // top bar and the bottom action bar — mirror the chat's own
                    // top/bottom insets (124 / 120) so it doesn't sit low.
                    .padding(.top, 124)
                    .padding(.bottom, 120)
                } else {
                    ContactChatHistoryView(
                        messages: viewModel.messages,
                        contact: viewModel.contact,
                        currentUserName: viewModel.currentUserName,
                        currentUserAvatarColors: viewModel.currentUserAvatarColors,
                        topInset: 124,
                        bottomInset: 120,
                        onMessageTap: { message in
                            if viewModel.contact.isL1Address {
                                onBridgeTxTap(message.id)
                            } else if case .incomingRequest = message.role {
                                onIncomingRequestTap(message.id)
                            } else {
                                // Declined requests are now tappable too (frame
                                // 7579-5613 → declined detail sheet 7579-5675).
                                lastDetailMessage = message
                                selectedMessage = message
                            }
                        }
                    )
                    .padding(.horizontal, 24)
                }
            }

            // Action bar overlay anchored to the bottom. The empty Spacer is
            // layout-only (non-hit-testable) so taps on the chat above pass
            // through; only the actionButtons themselves capture touches.
            VStack(spacing: 0) {
                Spacer(minLength: 0)
                actionButtons
                    .padding(.horizontal, 24)
                    .padding(.top, 24)
                    .padding(.bottom, 40)
                    .background(alignment: .bottom) {
                        AuroraBottomBarBackdrop(maskFadeEnd: 0.3)
                            .ignoresSafeArea(edges: .bottom)
                            .allowsHitTesting(false)
                    }
            }

            topBar
        }
        .colorScheme(.dark)
        // The chat ScrollView extends behind the action bar (so content can
        // fade under it). UIScrollView's default `delaysContentTouches=true`
        // delays Button touches ~150ms to detect scrolls, which makes the
        // Request/Send buttons feel sluggish and unreliable — especially the
        // lower half that sits within the ScrollView's bounds. Disabling the
        // delay on every UIScrollView in the hierarchy makes button taps
        // register immediately.
        .disableScrollViewTouchDelay()
        // Floating overlays, not system `.sheet`s (see `floatingSheet`). The
        // detail sheet is item-driven via `selectedMessage`; `lastDetailMessage`
        // keeps the card painted through the slide-out after it clears. Applied
        // *before* `.opacity` so the scrim + card fade with the screen if it
        // hides while a sheet is open (an overlay isn't window-level like a
        // system `.sheet`).
        .floatingSheet(
            isPresented: Binding(
                get: { selectedMessage != nil },
                set: { if !$0 { selectedMessage = nil } }
            )
        ) {
            if let message = lastDetailMessage {
                detailSheet(for: message)
            }
        }
        .floatingSheet(isPresented: $profileSheetVisible) {
            ContactProfileSheet(
                contact: viewModel.contact,
                onClose: { profileSheetVisible = false },
                onDelete: {
                    profileSheetVisible = false
                    onDeleteContact()
                }
            )
        }
        .opacity(viewModel.visible ? 1 : 0)
        // Chain detail → profile: tapping the in-sheet identity hero clears
        // `selectedMessage` (dismissing the detail overlay) with
        // `pendingShowProfile` latched; once it lands on nil, open the profile
        // overlay after the slide-out so the two don't visually overlap.
        .onChange(of: selectedMessage?.id) { id in
            if id == nil && pendingShowProfile {
                pendingShowProfile = false
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) {
                    profileSheetVisible = true
                }
            }
        }
    }

    // MARK: - Top bar

    private var topBar: some View {
        TopNavBar(
            title: { TopNavBarStackedTitle(name: viewModel.contact.handleName, handle: viewModel.contact.handleSuffix) },
            leading: {
                TopNavIconButton(systemName: "arrow.left", accessibilityLabel: "Back", action: onBack)
            },
            trailing: {
                Button(action: { profileSheetVisible = true }) {
                    GradientInitialAvatar(
                        name: viewModel.contact.name,
                        colors: viewModel.contact.avatarColors,
                        size: 40
                    )
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Contact profile")
            }
        )
        .background(alignment: .top) {
            AuroraTopBarBackdrop(maskFadeStart: 0.5)
                .ignoresSafeArea(edges: .top)
                .allowsHitTesting(false)
        }
    }

    // MARK: - Actions

    private var actionButtons: some View {
        HStack(spacing: 12) {
            if viewModel.contact.isL1Address {
                PrimaryGradientButton(title: "Deposit", style: .dark, action: onDeposit)
                PrimaryGradientButton(title: "Withdraw", action: onWithdraw)
            } else {
                PrimaryGradientButton(title: "Request", style: .dark, action: onRequest)
                PrimaryGradientButton(title: "Send", action: onSend)
            }
        }
    }

    // MARK: - Detail sheet

    @ViewBuilder
    private func detailSheet(for message: ContactChatMessage) -> some View {
        let dateString = "\(message.dateLabel), \(message.timeLabel)"
        // Tap on the in-sheet contact-identity hero: latch the intent,
        // dismiss the detail sheet, then `.sheet(onDismiss:)` opens the
        // profile sheet. Inlined here so each variant's closure captures
        // the same behavior without re-defining it.
        let showProfile: () -> Void = {
            pendingShowProfile = true
            selectedMessage = nil
        }
        switch message.role {
        case .incomingReceive:
            ContactChatDetailSheet(
                variant: .receivedTransfer,
                amount: message.amount.replacingOccurrences(of: "-", with: "+"),
                contact: viewModel.contact,
                date: dateString,
                transactionId: message.id.count > 12
                    ? "\(message.id.prefix(6))...\(message.id.suffix(4))"
                    : message.id,
                explorerUrl: message.explorerUrl,
                transactionCount: viewModel.messages.count,
                currentUserName: viewModel.currentUserName,
                currentUserHandle: viewModel.currentUserHandle,
                currentUserAvatarColors: viewModel.currentUserAvatarColors,
                onClose: { selectedMessage = nil },
                onShowProfile: showProfile,
                onSeeAll: {
                    selectedMessage = nil
                    onSeeAllTransactions()
                },
                onOpenExplorer: onOpenExplorer
            )
        case .outgoingSend(let status):
            // Frames 7458-6276 (pending) / 7458-6488 (completed) / 7585-7142
            // (canceled) — the status-driven sent-transfer detail.
            ContactChatDetailSheet(
                variant: .sentTransfer(status: sentDetailStatus(status)),
                amount: message.amount.replacingOccurrences(of: "-", with: ""),
                contact: viewModel.contact,
                date: dateString,
                transactionId: message.id.count > 12
                    ? "\(message.id.prefix(6))...\(message.id.suffix(4))"
                    : message.id,
                explorerUrl: message.explorerUrl,
                transactionCount: viewModel.messages.count,
                currentUserName: viewModel.currentUserName,
                currentUserHandle: viewModel.currentUserHandle,
                currentUserAvatarColors: viewModel.currentUserAvatarColors,
                onClose: { selectedMessage = nil },
                onCancelPayment: {
                    onCancelPayment(message.id)
                    selectedMessage = nil
                },
                onShowProfile: showProfile,
                onSeeAll: {
                    selectedMessage = nil
                    onSeeAllTransactions()
                },
                onOpenExplorer: onOpenExplorer
            )
        case .outgoingRequest:
            ContactChatDetailSheet(
                variant: .outgoingRequest,
                amount: message.amount,
                contact: viewModel.contact,
                date: dateString,
                transactionId: message.id.count > 12
                    ? "\(message.id.prefix(6))...\(message.id.suffix(4))"
                    : message.id,
                explorerUrl: message.explorerUrl,
                currentUserName: viewModel.currentUserName,
                currentUserHandle: viewModel.currentUserHandle,
                currentUserAvatarColors: viewModel.currentUserAvatarColors,
                onClose: { selectedMessage = nil },
                onCancelRequest: {
                    onCancelRequest(message.id)
                    selectedMessage = nil
                },
                onShowProfile: showProfile,
                onOpenExplorer: onOpenExplorer
            )
        case .incomingRequest:
            // Unreachable: incoming-request taps fire `onIncomingRequestTap`
            // and never set `selectedMessage`.
            EmptyView()
        case .declinedRequest:
            // Frame 7579-5675: declined request detail — strikethrough amount,
            // red "✕ Declined" status. Reuses the request-detail layout.
            ContactChatDetailSheet(
                variant: .declined,
                amount: message.amount,
                contact: viewModel.contact,
                date: dateString,
                transactionId: message.id.count > 12
                    ? "\(message.id.prefix(6))...\(message.id.suffix(4))"
                    : message.id,
                explorerUrl: message.explorerUrl,
                transactionCount: viewModel.messages.count,
                currentUserName: viewModel.currentUserName,
                currentUserHandle: viewModel.currentUserHandle,
                currentUserAvatarColors: viewModel.currentUserAvatarColors,
                onClose: { selectedMessage = nil },
                onShowProfile: showProfile,
                onSeeAll: {
                    selectedMessage = nil
                    onSeeAllTransactions()
                },
                onOpenExplorer: onOpenExplorer
            )
        case .withdrawal:
            // Onchain withdrawal — reuse the outgoing transfer detail sheet.
            ContactChatDetailSheet(
                variant: .transfer(isSent: true),
                amount: message.amount,
                contact: viewModel.contact,
                date: dateString,
                currentUserName: viewModel.currentUserName,
                currentUserHandle: viewModel.currentUserHandle,
                currentUserAvatarColors: viewModel.currentUserAvatarColors,
                onClose: { selectedMessage = nil },
                onShowProfile: showProfile
            )
        case .deposit:
            // Onchain deposit — reuse the incoming transfer detail sheet.
            ContactChatDetailSheet(
                variant: .transfer(isSent: false),
                amount: message.amount.replacingOccurrences(of: "-", with: "+"),
                contact: viewModel.contact,
                date: dateString,
                currentUserName: viewModel.currentUserName,
                currentUserHandle: viewModel.currentUserHandle,
                currentUserAvatarColors: viewModel.currentUserAvatarColors,
                onClose: { selectedMessage = nil },
                onShowProfile: showProfile
            )
        }
    }

    /// Map a chat message's transfer status to the sent-detail sheet status.
    private func sentDetailStatus(
        _ status: ContactChatMessage.Status
    ) -> ContactChatDetailSheet.SentStatus {
        switch status {
        case .pending: return .pending
        case .confirmed: return .completed
        case .cancelled: return .canceled
        case .failed: return .failed
        }
    }
}

class ContactDetailViewModel: ObservableObject {
    @Published var visible: Bool = false
    @Published var contact: PaymentContact = PaymentContact(
        id: "",
        name: "",
        tag: "",
        address: nil,
        addressKind: "aztec-l2",
        provenance: nil,
        avatarColors: [AppTheme.purpleAccent, AppTheme.cyanAccent]
    )
    @Published var messages: [ContactChatMessage] = []
    @Published var currentUserName: String = "You"
    @Published var currentUserHandle: String = ""
    @Published var currentUserAvatarColors: [Color] = [AppTheme.purpleAccent, AppTheme.cyanAccent]
}

// MARK: - Preview

private func makePreviewContactDetailVM(empty: Bool = false, l1: Bool = false) -> ContactDetailViewModel {
    let vm = ContactDetailViewModel()
    vm.visible = true
    vm.contact = PaymentContact(
        id: l1 ? "l1:rainbow:0x1234abcd5678ef90abcdef0123456789abcdef01" : "cyphergirl",
        // L1 wallets show the user's saved label as the title (address moves to
        // the profile sheet); L2 contacts show their @handle.
        name: l1 ? "My cold wallet" : "cyphergirl",
        tag: l1 ? "0x1234...ef01" : "@cyphergirl.zk.money",
        address: l1 ? "0x1234abcd5678ef90abcdef0123456789abcdef01" : nil,
        addressKind: l1 ? "ethereum-l1" : "aztec-l2",
        provenance: l1 ? "saved-recipient" : nil,
        avatarColors: [AppTheme.purpleAccent, AppTheme.cyanAccent]
    )
    vm.currentUserName = "Honk"
    vm.currentUserHandle = "@honktheg00se.zk.money"
    if !empty {
        vm.messages = [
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
                dateLabel: "04 February",
                timeLabel: "15:15",
                amount: "-$15.00",
                role: .incomingReceive(status: .pending)
            ),
        ]
    }
    return vm
}

#Preview("With messages") {
    ContactDetailContentView(
        viewModel: makePreviewContactDetailVM(),
        onBack: { print("back") },
        onSend: { print("send") },
        onRequest: { print("request") }
    )
}

#Preview("Empty") {
    ContactDetailContentView(
        viewModel: makePreviewContactDetailVM(empty: true),
        onBack: { print("back") },
        onSend: { print("send") },
        onRequest: { print("request") }
    )
}

#Preview("L1 address") {
    ContactDetailContentView(
        viewModel: makePreviewContactDetailVM(l1: true),
        onBack: { print("back") },
        onDeposit: { print("deposit") },
        onWithdraw: { print("withdraw") }
    )
}
