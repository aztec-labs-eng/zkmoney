import SwiftUI

/// Bottom sheet shown after the user taps `Send funds` / `Request funds`.
/// Recaps the From / To parties, the signed amount, estimated time, and fees,
/// then exposes the final `Confirm` action. Used inside the contact amount
/// flow's confirm step.
struct ContactConfirmationSheet: View {
    enum Mode: String {
        case send
        case request

        var title: String {
            switch self {
            case .send: return "Send funds"
            case .request: return "Request funds"
            }
        }
    }

    let mode: Mode
    let contact: PaymentContact
    let amount: Double

    var currentUserName: String = "You"
    var currentUserHandle: String = ""
    var currentUserAvatarColors: [Color] = [Color(hex: "#A000FF"), Color(hex: "#0099FF")]

    var onClose: () -> Void = {}
    var onConfirm: () -> Void = {}

    var body: some View {
        VStack(spacing: 32) {
            ConfirmationSheetHeader(title: "Transaction confirmation", onClose: onClose)

            VStack(alignment: .leading, spacing: 24) {
                fromToBlock
                Divider().background(Color.white.opacity(0.1))
                detailsBlock
            }

            PrimaryGradientButton(title: "Confirm", action: onConfirm)
        }
        .padding(.horizontal, 24)
        .padding(.vertical, 48)
        .colorScheme(.dark)
    }

    private var fromToBlock: some View {
        VStack(alignment: .leading, spacing: 8) {
            ConfirmationSheetSectionLabel("From")
            partyCard(party: fromParty, amountText: "-\(formattedAmount)")

            ConfirmationSheetSectionLabel("To")
            partyCard(party: toParty, amountText: "+\(formattedAmount)")
        }
    }

    private func partyCard(party: Party, amountText: String) -> some View {
        ConfirmationSheetPartyCard(
            name: party.name,
            handle: party.handle,
            trailingText: amountText
        ) {
            GradientInitialAvatar(
                name: party.name,
                colors: party.colors,
                size: 44,
                ringed: party.ringed
            )
        }
    }

    private var detailsBlock: some View {
        VStack(spacing: 8) {
            ConfirmationSheetDetailRow(label: "Estimated time", value: "Instant")
            ConfirmationSheetDetailRow(label: "Fees", value: "Free")
        }
        .frame(maxWidth: .infinity)
    }

    private struct Party {
        let name: String
        let handle: String
        let colors: [Color]
        let ringed: Bool
    }

    private var currentUserParty: Party {
        Party(
            name: currentUserName,
            handle: currentUserHandle,
            colors: currentUserAvatarColors,
            ringed: true
        )
    }

    private var contactParty: Party {
        Party(
            name: contact.name,
            handle: contact.tag,
            colors: contact.avatarColors,
            ringed: false
        )
    }

    private var fromParty: Party {
        switch mode {
        case .send: return currentUserParty
        case .request: return contactParty
        }
    }

    private var toParty: Party {
        switch mode {
        case .send: return contactParty
        case .request: return currentUserParty
        }
    }

    private var formattedAmount: String {
        let formatter = NumberFormatter()
        formatter.numberStyle = .currency
        formatter.currencySymbol = "$"
        formatter.minimumFractionDigits = 2
        formatter.maximumFractionDigits = 2
        return formatter.string(from: NSNumber(value: amount)) ?? "$0.00"
    }
}
