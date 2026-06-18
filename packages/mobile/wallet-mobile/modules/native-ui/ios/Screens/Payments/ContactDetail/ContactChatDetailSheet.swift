import SwiftUI

/// Slim purpose-built detail sheet for a contact-chat bubble tap. The request /
/// transfer variants (outgoing request, received transfer, declined request)
/// share one unified layout (frames 7458-4898 / 7458-5954 / 7579-5675); the
/// legacy From/To party-card layout is kept for onchain deposit/withdrawal
/// transfers and the incoming-request Accept/Decline sheet.
struct ContactChatDetailSheet: View {
    enum Variant {
        case transfer(isSent: Bool)
        /// Frame 7458-5954 — a received P2P transfer (distinct from the legacy
        /// `.transfer` From/To layout, and from onchain deposits which keep it).
        case receivedTransfer
        case outgoingRequest
        case incomingRequest
        /// Frame 7579-5675 — a declined outgoing request (strikethrough amount,
        /// red "✕ Declined" status). Shares the request-detail layout.
        case declined
    }

    let variant: Variant
    let amount: String
    let contact: PaymentContact
    let date: String
    /// Pre-truncated tx identifier shown on the unified detail bodies. Empty
    /// hides the Transaction ID row.
    var transactionId: String = ""
    /// Count for the "See all N transactions" footer.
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
    /// "See all N transactions" footer tap (received / declined).
    var onSeeAll: () -> Void = {}

    var body: some View {
        switch variant {
        case .outgoingRequest, .receivedTransfer, .declined:
            // Frames 7458-4898 / 7458-5954 / 7579-5675 — one unified layout:
            // pill + amount + "Request from" gradient-border card + details
            // card (Date / Fees / Transaction ID / Status) + footer.
            unifiedDetailBody
        default:
            legacyBody
        }
    }

    private var isDeclined: Bool {
        if case .declined = variant { return true }
        return false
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

            bottomAction
                .padding(.bottom, 24)
        }
        .padding(.horizontal, 24)
        // Hug content so the floating card (see `floatingSheet`) sizes to it;
        // the card surface is drawn by the modifier, so no self-drawn bg here.
        .frame(maxWidth: .infinity)
        .colorScheme(.dark)
    }

    // MARK: - Unified request / transfer detail
    //
    // Frames 7458-4898 (outgoing request, Pending), 7458-5954 (received,
    // Completed) and 7579-5675 (declined). One layout; the pill, the amount's
    // strikethrough, the Status row, and the footer vary by variant.

    private var unifiedDetailBody: some View {
        VStack(spacing: 16) {
            SheetDragHandle(opacity: 0.35)
                .padding(.top, 16)

            // Close affordance, top-left (the pill carries the label).
            HStack {
                GlassCircleButton(action: onClose, accessibilityLabel: "Close") {
                    Image(systemName: "xmark")
                        .font(.system(size: 16, weight: .medium))
                        .foregroundColor(.white)
                }
                Spacer()
            }

            VStack(spacing: 12) {
                detailPill
                Text(amount)
                    .font(.scaledSen(50, weight: .semibold, relativeTo: .largeTitle))
                    .foregroundColor(.white)
                    .strikethrough(isDeclined, color: .white)
                    .lineLimit(1)
                    .minimumScaleFactor(0.5)
            }

            requestFromCard

            VStack(spacing: 20) {
                requestDetailRow("Date", date)
                requestDetailRow("Fees", "Free")
                if !transactionId.isEmpty {
                    transactionIdRow
                }
                Divider().background(Color.white.opacity(0.1))
                statusRow
            }
            .padding(24)
            .background(requestDetailCardBackground)

            if case .outgoingRequest = variant {
                cancelRequestButton
                    .padding(.bottom, 24)
            } else {
                seeAllButton
                    .padding(.bottom, 24)
            }
        }
        .padding(.horizontal, 24)
        // Hug content so the floating card (see `floatingSheet`) sizes to it.
        .frame(maxWidth: .infinity)
        .colorScheme(.dark)
    }

    /// Centered pill: "Requested" (outgoing/declined) or "Received". Declined
    /// tints the pill + arrow pink; received mirrors the arrow.
    @ViewBuilder
    private var detailPill: some View {
        switch variant {
        case .receivedTransfer:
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
        case .declined:
            LiquidGlassPill(
                label: "Requested",
                icon: "",
                customIcon: AnyView(
                    ShareForwardFillIconShape()
                        .fill(AppTheme.accentPink)
                        .frame(width: 12, height: 12)
                ),
                foreground: AppTheme.accentPink,
                fallbackFill: AppTheme.accentPink.opacity(0.03)
            )
        default:
            LiquidGlassPill(
                label: "Requested",
                icon: "",
                customIcon: AnyView(
                    ShareForwardFillIconShape()
                        .fill(Color.white)
                        .frame(width: 12, height: 12)
                )
            )
        }
    }

    /// "Request from | @cyphergirl.zk.money" with a purple→cyan gradient border.
    private var requestFromCard: some View {
        Button(action: onShowProfile) {
            HStack {
                Text("Request from")
                    .font(.scaledSen(14, weight: .bold, relativeTo: .body))
                    .foregroundColor(AppTheme.primaryText)
                Spacer()
                Text(contact.displayHandle)
                    .font(.scaledSen(14, weight: .semibold, relativeTo: .body))
                    .foregroundColor(AppTheme.primaryText)
                    .lineLimit(1)
                    .truncationMode(.middle)
            }
            .padding(.horizontal, 24)
            .padding(.vertical, 20)
            .background(
                RoundedRectangle(cornerRadius: 16)
                    .fill(Color.white.opacity(0.05))
                    .overlay(
                        RoundedRectangle(cornerRadius: 16)
                            .strokeBorder(AppTheme.purpleCyanGradient, lineWidth: 1)
                    )
            )
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Open \(contact.name)'s profile")
    }

    private var transactionIdRow: some View {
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

    @ViewBuilder
    private var statusRow: some View {
        HStack {
            Text("Status")
                .font(.scaledSen(14, weight: .regular, relativeTo: .body))
                .foregroundColor(AppTheme.secondaryText)
            Spacer()
            switch variant {
            case .declined:
                HStack(spacing: 6) {
                    Image(systemName: "xmark")
                        .font(.system(size: 10, weight: .bold))
                        .foregroundColor(AppTheme.accentPink)
                    Text("Declined")
                        .font(.scaledSen(14, weight: .semibold, relativeTo: .body))
                        .foregroundColor(AppTheme.accentPink)
                }
            case .receivedTransfer:
                HStack(spacing: 6) {
                    Circle().fill(AppTheme.accentGreen).frame(width: 8, height: 8)
                    Text("Completed")
                        .font(.scaledSen(14, weight: .semibold, relativeTo: .body))
                        .foregroundColor(AppTheme.accentGreen)
                }
            default:
                HStack(spacing: 6) {
                    Circle().fill(AppTheme.accentGold).frame(width: 8, height: 8)
                    Text("Pending")
                        .font(.scaledSen(14, weight: .semibold, relativeTo: .body))
                        .foregroundColor(AppTheme.accentGold)
                }
            }
        }
    }

    /// Centered destructive "Cancel request" button. Per frame 7458-4898's
    /// `button` instance (node 7458:5480): a fully-rounded capsule with an
    /// accent-pink 5% fill and a white 10% hairline border — no trailing trash
    /// icon, unlike the shared `DestructiveActionButton`.
    private var cancelRequestButton: some View {
        Button(action: onCancelRequest) {
            Text("Cancel request")
                .font(.scaledSen(18, weight: .semibold, relativeTo: .headline))
                .foregroundColor(AppTheme.accentPink)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 16)
                .background(
                    Capsule()
                        .fill(AppTheme.accentPink.opacity(0.05))
                        .overlay(
                            Capsule()
                                .strokeBorder(Color.white.opacity(0.1), lineWidth: 1)
                        )
                )
        }
        .buttonStyle(ScaleButtonStyle())
    }

    private var seeAllButton: some View {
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

    private var seeAllLabel: String {
        transactionCount > 0
            ? "See all \(transactionCount) transactions"
            : "See all transactions"
    }

    // MARK: - Resolved labels (legacy body)

    private var title: String {
        switch variant {
        case .transfer(let isSent): return isSent ? "Sent" : "Received"
        case .outgoingRequest: return "Your request"
        case .incomingRequest: return "Incoming request"
        case .receivedTransfer: return "Received"  // unused (own body)
        case .declined: return "Declined"          // unused (own body)
        }
    }

    private var heroCaption: String {
        switch variant {
        case .transfer(let isSent): return isSent ? "Sent to" : "Received from"
        case .outgoingRequest: return "You requested from"
        case .incomingRequest: return "Requested by"
        case .receivedTransfer: return "Received from"  // unused (own body)
        case .declined: return "You requested from"     // unused (own body)
        }
    }

    // MARK: - Hero (legacy body)
    //
    // Contact-centric hero: tappable avatar + name + handle, then the amount
    // below. Tap on the upper half fires `onShowProfile` so the parent
    // (`ContactDetailContentView`) can hand off to `ContactProfileSheet`.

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

    // MARK: - Parties (legacy body)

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
        case .declined: return contactParty          // unused (own body)
        }
    }

    private var toParty: Party {
        switch variant {
        case .transfer(let isSent): return isSent ? contactParty : currentUserParty
        case .outgoingRequest: return currentUserParty // requester receives
        case .incomingRequest: return contactParty     // contact receives
        case .receivedTransfer: return currentUserParty  // unused (own body)
        case .declined: return currentUserParty          // unused (own body)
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
        case .declined:
            sign = forCurrentUser ? "+" : "-"  // unused (own body)
        }
        return "\(sign)\(absAmount)"
    }

    // MARK: - Bottom (legacy body)

    @ViewBuilder
    private var bottomAction: some View {
        switch variant {
        case .transfer, .receivedTransfer, .declined:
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
    tag: "@cyphergirl.zk.money",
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
        variant: .receivedTransfer,
        amount: "$10",
        contact: previewChatDetailContact,
        date: "Today, 14:32",
        transactionId: "0x93c3...4623",
        transactionCount: 2,
        currentUserName: "Honk",
        currentUserHandle: "@honktheg00se",
        onClose: { print("close") },
        onSeeAll: { print("see_all") }
    )
}

#Preview("Outgoing request") {
    ContactChatDetailSheet(
        variant: .outgoingRequest,
        amount: "$10",
        contact: previewChatDetailContact,
        date: "Today, 14:32",
        transactionId: "0x93c3...4623",
        currentUserName: "Honk",
        currentUserHandle: "@honktheg00se",
        onClose: { print("close") },
        onCancelRequest: { print("cancel_request") }
    )
}

#Preview("Declined request") {
    ContactChatDetailSheet(
        variant: .declined,
        amount: "$10",
        contact: previewChatDetailContact,
        date: "Today, 14:32",
        transactionId: "0x93c3...4623",
        transactionCount: 2,
        currentUserName: "Honk",
        currentUserHandle: "@honktheg00se",
        onClose: { print("close") },
        onSeeAll: { print("see_all") }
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
