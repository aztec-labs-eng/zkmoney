import SwiftUI

/// Slim purpose-built detail sheet for a contact-chat bubble tap. Handles only
/// the three chat variants (transfer, outgoing request, incoming request).
/// Intentionally avoids the broader Activity-tab `ActivityTransactionDetailSheet`
/// to keep this rework scoped to the contact-detail surface.
struct ContactChatDetailSheet: View {
    enum Variant {
        case transfer(isSent: Bool)
        /// Frame 14 — a received P2P transfer (distinct from the legacy
        /// `.transfer` From/To layout, and from onchain deposits which keep it).
        case receivedTransfer
        case outgoingRequest
        case incomingRequest
    }

    let variant: Variant
    let amount: String
    let contact: PaymentContact
    let date: String
    /// Pre-truncated tx identifier shown on `.receivedTransfer` (frame 14).
    /// Empty hides the Transaction ID row.
    var transactionId: String = ""
    /// Count for the `.receivedTransfer` "See all N transactions" footer.
    var transactionCount: Int = 0
    var currentUserName: String = "You"
    var currentUserHandle: String = ""
    var currentUserAvatarColors: [Color] = [AppTheme.purpleAccent, AppTheme.cyanAccent]

    var onClose: () -> Void = {}
    var onCancelRequest: () -> Void = {}
    var onAccept: () -> Void = {}
    var onDecline: () -> Void = {}
    /// Tap on the hero (avatar + name + handle). Parent dismisses this
    /// sheet and presents `ContactProfileSheet`.
    var onShowProfile: () -> Void = {}
    /// `.receivedTransfer` "See all N transactions" footer tap.
    var onSeeAll: () -> Void = {}

    var body: some View {
        switch variant {
        case .outgoingRequest:
            // Frame 12 — distinct layout (pill + avatar + @tag + amount +
            // details card + "Cancel request"), not the From/To party-card view.
            requestDetailBody
        case .receivedTransfer:
            // Frame 14 — received P2P transfer (pill + amount + details card with
            // Completed status + "See all N transactions").
            receivedTransferBody
        default:
            legacyBody
        }
    }

    private var legacyBody: some View {
        VStack(spacing: 24) {
            // Custom drag handle (system one is hidden via the parent's
            // `appSheetPresentation()`). Matches the pattern used by
            // every other sheet in the app, including the 16pt top padding
            // that gives the handle breathing room from the sheet's edge.
            SheetDragHandle(opacity: 0.35)
                .padding(.top, 16)

            ConfirmationSheetHeader(title: title, onClose: onClose)

            hero
                .padding(.top, 8)

            VStack(alignment: .leading, spacing: 8) {
                ConfirmationSheetSectionLabel("From")
                partyCard(party: fromParty)

                ConfirmationSheetSectionLabel("To")
                partyCard(party: toParty)
            }

            VStack(spacing: 8) {
                ConfirmationSheetDetailRow(label: "Date", value: date)
            }

            Spacer(minLength: 0)

            bottomAction
                .padding(.bottom, 24)
        }
        .padding(.horizontal, 24)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .background(AppTheme.sheetSurface.ignoresSafeArea())
        .colorScheme(.dark)
    }

    // MARK: - Request detail (frame 12)

    private var requestDetailBody: some View {
        VStack(spacing: 16) {
            SheetDragHandle(opacity: 0.35)
                .padding(.top, 16)

            // Close affordance, top-left (the "Requested" pill carries the label).
            HStack {
                GlassCircleButton(action: onClose, accessibilityLabel: "Close") {
                    Image(systemName: "xmark")
                        .font(.system(size: 16, weight: .medium))
                        .foregroundColor(.white)
                }
                Spacer()
            }

            VStack(spacing: 12) {
                LiquidGlassPill(
                    label: "Requested",
                    icon: "",
                    customIcon: AnyView(
                        ShareForwardFillIconShape()
                            .fill(Color.white)
                            .frame(width: 12, height: 12)
                    )
                )
                Button(action: onShowProfile) {
                    VStack(spacing: 12) {
                        GradientInitialAvatar(
                            name: contact.name,
                            colors: contact.avatarColors,
                            size: 80
                        )
                        Text(contact.displayHandle)
                            .font(.scaledSen(14, weight: .semibold, relativeTo: .body))
                            .foregroundColor(AppTheme.primaryText)
                            .lineLimit(1)
                            .truncationMode(.middle)
                    }
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Open \(contact.name)'s profile")

                Text(amount)
                    .font(.scaledSen(50, weight: .semibold, relativeTo: .largeTitle))
                    .foregroundColor(.white)
                    .lineLimit(1)
                    .minimumScaleFactor(0.5)
            }

            VStack(spacing: 20) {
                requestDetailRow("Date", date)
                requestDetailRow("Fees", "Free")
                // Transaction ID is intentionally omitted while Pending: a
                // request that hasn't been paid has no on-chain artifact yet.
                // It surfaces (linking to the explorer) only once fulfilled.
                Divider().background(Color.white.opacity(0.1))
                HStack {
                    Text("Status")
                        .font(.scaledSen(14, weight: .regular, relativeTo: .body))
                        .foregroundColor(AppTheme.secondaryText)
                    Spacer()
                    HStack(spacing: 6) {
                        Circle()
                            .fill(AppTheme.accentGold)
                            .frame(width: 8, height: 8)
                        Text("Pending")
                            .font(.scaledSen(14, weight: .semibold, relativeTo: .body))
                            .foregroundColor(AppTheme.accentGold)
                    }
                }
            }
            .padding(24)
            .background(requestDetailCardBackground)

            Spacer(minLength: 0)

            DestructiveActionButton(title: "Cancel request", action: onCancelRequest)
                .padding(.bottom, 24)
        }
        .padding(.horizontal, 24)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .background(AppTheme.sheetSurface.ignoresSafeArea())
        .colorScheme(.dark)
    }

    private var requestDetailCardBackground: some View {
        RoundedRectangle(cornerRadius: 16)
            .fill(Color.white.opacity(0.05))
            .overlay(
                RoundedRectangle(cornerRadius: 16)
                    .stroke(Color.white.opacity(0.1), lineWidth: 1)
            )
    }

    private func requestDetailRow(_ label: String, _ value: String) -> some View {
        HStack {
            Text(label)
                .font(.scaledSen(14, weight: .regular, relativeTo: .body))
                .foregroundColor(AppTheme.secondaryText)
            Spacer()
            Text(value)
                .font(.scaledSen(14, weight: .semibold, relativeTo: .body))
                .foregroundColor(AppTheme.primaryText)
        }
    }

    // MARK: - Received transfer detail (frame 14)

    private var receivedTransferBody: some View {
        VStack(spacing: 16) {
            SheetDragHandle(opacity: 0.35)
                .padding(.top, 16)

            HStack {
                GlassCircleButton(action: onClose, accessibilityLabel: "Close") {
                    Image(systemName: "xmark")
                        .font(.system(size: 16, weight: .medium))
                        .foregroundColor(.white)
                }
                Spacer()
            }

            VStack(spacing: 12) {
                LiquidGlassPill(
                    label: "Received",
                    icon: "",
                    customIcon: AnyView(
                        ShareForwardFillIconShape()
                            .fill(Color.white)
                            .frame(width: 12, height: 12)
                            .scaleEffect(x: -1, y: 1)
                    )
                )
                Button(action: onShowProfile) {
                    VStack(spacing: 12) {
                        GradientInitialAvatar(
                            name: contact.name,
                            colors: contact.avatarColors,
                            size: 80
                        )
                        Text(contact.displayHandle)
                            .font(.scaledSen(14, weight: .semibold, relativeTo: .body))
                            .foregroundColor(AppTheme.primaryText)
                            .lineLimit(1)
                            .truncationMode(.middle)
                    }
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Open \(contact.name)'s profile")

                Text(amount)
                    .font(.scaledSen(50, weight: .semibold, relativeTo: .largeTitle))
                    .foregroundColor(.white)
                    .lineLimit(1)
                    .minimumScaleFactor(0.5)
            }

            VStack(spacing: 20) {
                requestDetailRow("Date", date)
                requestDetailRow("Fees", "Free")
                if !transactionId.isEmpty {
                    HStack {
                        Text("Transaction ID")
                            .font(.scaledSen(14, weight: .regular, relativeTo: .body))
                            .foregroundColor(AppTheme.secondaryText)
                        Spacer()
                        HStack(spacing: 8) {
                            Text(transactionId)
                                .font(.scaledSen(14, weight: .semibold, relativeTo: .body))
                                .foregroundColor(AppTheme.primaryText)
                            ShareBoxLineIconShape()
                                .fill(AppTheme.secondaryText)
                                .frame(width: 16, height: 16)
                        }
                    }
                }
                Divider().background(Color.white.opacity(0.1))
                HStack {
                    Text("Status")
                        .font(.scaledSen(14, weight: .regular, relativeTo: .body))
                        .foregroundColor(AppTheme.secondaryText)
                    Spacer()
                    HStack(spacing: 6) {
                        Circle()
                            .fill(AppTheme.accentGreen)
                            .frame(width: 8, height: 8)
                        Text("Completed")
                            .font(.scaledSen(14, weight: .semibold, relativeTo: .body))
                            .foregroundColor(AppTheme.accentGreen)
                    }
                }
            }
            .padding(24)
            .background(requestDetailCardBackground)

            Button(action: onSeeAll) {
                HStack {
                    Text(seeAllLabel)
                        .font(.scaledSen(14, weight: .semibold, relativeTo: .body))
                        .foregroundColor(AppTheme.primaryText)
                    Spacer()
                    ArrowRightShape()
                        .fill(AppTheme.primaryText)
                        .frame(width: 20, height: 20)
                }
                .padding(.horizontal, 24)
                .padding(.vertical, 16)
                .background(requestDetailCardBackground)
            }
            .buttonStyle(.plain)

            Spacer(minLength: 0)
        }
        .padding(.horizontal, 24)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .background(AppTheme.sheetSurface.ignoresSafeArea())
        .colorScheme(.dark)
    }

    private var seeAllLabel: String {
        transactionCount > 0
            ? "See all \(transactionCount) transactions"
            : "See all transactions"
    }

    // MARK: - Resolved labels

    private var title: String {
        switch variant {
        case .transfer(let isSent): return isSent ? "Sent" : "Received"
        case .outgoingRequest: return "Your request"
        case .incomingRequest: return "Incoming request"
        case .receivedTransfer: return "Received"  // unused (own body)
        }
    }

    private var heroCaption: String {
        switch variant {
        case .transfer(let isSent): return isSent ? "Sent to" : "Received from"
        case .outgoingRequest: return "You requested from"
        case .incomingRequest: return "Requested by"
        case .receivedTransfer: return "Received from"  // unused (own body)
        }
    }

    // MARK: - Hero
    //
    // Contact-centric hero: tappable avatar + name + handle, then the amount
    // below. Replaces the prior up/down-arrow icon block. Tap on the upper
    // half fires `onShowProfile` so the parent (`ContactDetailContentView`)
    // can hand off to `ContactProfileSheet`.

    private var hero: some View {
        VStack(spacing: 12) {
            Button(action: onShowProfile) {
                VStack(spacing: 8) {
                    GradientInitialAvatar(
                        name: contact.name,
                        colors: contact.avatarColors,
                        size: 80
                    )
                    VStack(spacing: 2) {
                        Text(heroCaption)
                            .font(.appCaption)
                            .foregroundColor(AppTheme.secondaryText)
                        Text(contact.name)
                            .font(.appCardTitle)
                            .foregroundColor(.white)
                            .lineLimit(1)
                        Text(contact.displayHandle)
                            .font(.appCaption)
                            .foregroundColor(AppTheme.secondaryText)
                            .lineLimit(1)
                            .truncationMode(.middle)
                    }
                }
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Open \(contact.name)'s profile")

            Text(amount)
                .font(.system(size: 44, weight: .semibold))
                .foregroundColor(.white)
                .lineLimit(1)
                .minimumScaleFactor(0.6)
        }
    }

    // MARK: - Parties

    private struct Party {
        let name: String
        let handle: String
        let colors: [Color]
        let ringed: Bool
        let trailing: String
    }

    private var currentUserParty: Party {
        Party(
            name: currentUserName,
            handle: currentUserHandle,
            colors: currentUserAvatarColors,
            ringed: true,
            trailing: signedAmount(forCurrentUser: true)
        )
    }

    private var contactParty: Party {
        Party(
            name: contact.name,
            handle: contact.tag,
            colors: contact.avatarColors,
            ringed: false,
            trailing: signedAmount(forCurrentUser: false)
        )
    }

    private var fromParty: Party {
        switch variant {
        case .transfer(let isSent): return isSent ? currentUserParty : contactParty
        case .outgoingRequest: return contactParty   // contact would pay
        case .incomingRequest: return currentUserParty // current user would pay
        case .receivedTransfer: return contactParty  // unused (own body)
        }
    }

    private var toParty: Party {
        switch variant {
        case .transfer(let isSent): return isSent ? contactParty : currentUserParty
        case .outgoingRequest: return currentUserParty // requester receives
        case .incomingRequest: return contactParty     // contact receives
        case .receivedTransfer: return currentUserParty  // unused (own body)
        }
    }

    private func partyCard(party: Party) -> some View {
        ConfirmationSheetPartyCard(
            name: party.name,
            handle: party.handle,
            trailingText: party.trailing
        ) {
            GradientInitialAvatar(
                name: party.name,
                colors: party.colors,
                size: 44,
                ringed: party.ringed
            )
        }
    }

    private func signedAmount(forCurrentUser: Bool) -> String {
        let absAmount = amount.replacingOccurrences(of: "-", with: "").replacingOccurrences(of: "+", with: "")
        let sign: String
        switch variant {
        case .transfer(let isSent):
            sign = (isSent && forCurrentUser) || (!isSent && !forCurrentUser) ? "-" : "+"
        case .outgoingRequest:
            sign = forCurrentUser ? "+" : "-"
        case .incomingRequest:
            sign = forCurrentUser ? "-" : "+"
        case .receivedTransfer:
            sign = forCurrentUser ? "+" : "-"  // unused (own body)
        }
        return "\(sign)\(absAmount)"
    }

    // MARK: - Bottom

    @ViewBuilder
    private var bottomAction: some View {
        switch variant {
        case .transfer, .receivedTransfer:
            EmptyView()
        case .outgoingRequest:
            DestructiveActionButton(title: "Cancel request", action: onCancelRequest)
        case .incomingRequest:
            HStack(spacing: 12) {
                PrimaryGradientButton(title: "Decline", style: .dark, action: onDecline)
                PrimaryGradientButton(title: "Accept", action: onAccept)
            }
        }
    }
}

// MARK: - Preview

private let previewChatDetailContact = PaymentContact(
    id: "alice",
    name: "Alice Anderson",
    tag: "@alice",
    address: nil,
    addressKind: "aztec-l2",
    provenance: nil,
    avatarColors: [AppTheme.purpleAccent, AppTheme.cyanAccent]
)

#Preview("Sent transfer") {
    ContactChatDetailSheet(
        variant: .transfer(isSent: true),
        amount: "-$25.00",
        contact: previewChatDetailContact,
        date: "03 February, 11:15",
        currentUserName: "Honk",
        currentUserHandle: "@honktheg00se",
        onClose: { print("close") }
    )
}

#Preview("Received transfer") {
    ContactChatDetailSheet(
        variant: .transfer(isSent: false),
        amount: "+$42.00",
        contact: previewChatDetailContact,
        date: "03 February, 11:15",
        currentUserName: "Honk",
        currentUserHandle: "@honktheg00se",
        onClose: { print("close") }
    )
}

#Preview("Outgoing request") {
    ContactChatDetailSheet(
        variant: .outgoingRequest,
        amount: "$50.00",
        contact: previewChatDetailContact,
        date: "03 February, 11:15",
        currentUserName: "Honk",
        currentUserHandle: "@honktheg00se",
        onClose: { print("close") },
        onCancelRequest: { print("cancel_request") }
    )
}

#Preview("Incoming request") {
    ContactChatDetailSheet(
        variant: .incomingRequest,
        amount: "$75.00",
        contact: previewChatDetailContact,
        date: "03 February, 11:15",
        currentUserName: "Honk",
        currentUserHandle: "@honktheg00se",
        onClose: { print("close") },
        onAccept: { print("accept") },
        onDecline: { print("decline") }
    )
}
