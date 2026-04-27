import SwiftUI

/// Slim purpose-built detail sheet for a contact-chat bubble tap. Handles only
/// the three chat variants (transfer, outgoing request, incoming request).
/// Intentionally avoids the broader Activity-tab `ActivityTransactionDetailSheet`
/// to keep this rework scoped to the contact-detail surface.
struct ContactChatDetailSheet: View {
    enum Variant {
        case transfer(isSent: Bool)
        case outgoingRequest
        case incomingRequest
    }

    let variant: Variant
    let amount: String
    let contact: PaymentContact
    let date: String
    var currentUserName: String = "You"
    var currentUserHandle: String = ""
    var currentUserAvatarColors: [Color] = [Color(hex: "#A000FF"), Color(hex: "#0099FF")]

    var onClose: () -> Void = {}
    var onCancelRequest: () -> Void = {}
    var onAccept: () -> Void = {}
    var onDecline: () -> Void = {}

    var body: some View {
        VStack(spacing: 24) {
            ConfirmationSheetHeader(title: title, onClose: onClose)
                .padding(.top, 24)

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
        .background(Color(hex: "#181818").ignoresSafeArea())
        .colorScheme(.dark)
    }

    // MARK: - Resolved labels

    private var title: String {
        switch variant {
        case .transfer(let isSent): return isSent ? "Sent" : "Received"
        case .outgoingRequest: return "Your request"
        case .incomingRequest: return "Incoming request"
        }
    }

    private var heroIcon: String {
        switch variant {
        case .transfer(let isSent): return isSent ? "arrowshape.turn.up.right.fill" : "arrowshape.turn.up.left.fill"
        case .outgoingRequest, .incomingRequest: return "clock.fill"
        }
    }

    private var heroTint: Color {
        switch variant {
        case .transfer: return .white
        case .outgoingRequest, .incomingRequest: return Color(hex: "#EED04E")
        }
    }

    // MARK: - Hero

    private var hero: some View {
        VStack(spacing: 12) {
            ZStack {
                Circle()
                    .fill(Color.white.opacity(0.04))
                    .frame(width: 80, height: 80)
                Image(systemName: heroIcon)
                    .font(.system(size: 32, weight: .semibold))
                    .foregroundColor(heroTint)
            }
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
        }
    }

    private var toParty: Party {
        switch variant {
        case .transfer(let isSent): return isSent ? contactParty : currentUserParty
        case .outgoingRequest: return currentUserParty // requester receives
        case .incomingRequest: return contactParty     // contact receives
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
        }
        return "\(sign)\(absAmount)"
    }

    // MARK: - Bottom

    @ViewBuilder
    private var bottomAction: some View {
        switch variant {
        case .transfer:
            EmptyView()
        case .outgoingRequest:
            destructiveButton(title: "Cancel request", action: onCancelRequest)
        case .incomingRequest:
            HStack(spacing: 12) {
                PrimaryGradientButton(title: "Decline", style: .dark, action: onDecline)
                PrimaryGradientButton(title: "Accept", action: onAccept)
            }
        }
    }

    private func destructiveButton(title: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack {
                Text(title)
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundColor(Color(hex: "#FE708B"))
                Spacer()
                Image(systemName: "trash.fill")
                    .font(.system(size: 14, weight: .medium))
                    .foregroundColor(Color(hex: "#FE708B"))
            }
            .padding(16)
            .background(
                RoundedRectangle(cornerRadius: 12)
                    .fill(Color(hex: "#E6657E").opacity(0.1))
            )
        }
        .buttonStyle(ScaleButtonStyle())
    }
}
