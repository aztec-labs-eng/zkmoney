import SwiftUI

/// Confirmation surface shown after the user taps "Create link". Presented
/// as a real system `.sheet()` from `SendFundsLinkContentView`, layering on
/// top of the amount-entry view rather than replacing it — matches the
/// presentation pattern used by `ContactConfirmationSheet` and friends.
struct PaymentLinkConfirmSheet: View {
    let draft: PaymentLinkDraft

    var onClose: () -> Void = {}
    var onCreateAndCopy: () -> Void = {}

    var body: some View {
        VStack(spacing: 24) {
            SheetDragHandle(opacity: 0.35)
                .padding(.top, 16)

            ConfirmationSheetHeader(title: "Confirm & create link", onClose: onClose)

            VStack(alignment: .leading, spacing: 24) {
                fromBlock
                Divider().background(AppTheme.divider)
                detailsBlock
            }
            .padding(.top, 8)

            PrimaryGradientButton(title: "Create & copy link", action: onCreateAndCopy)
                .accessibilityIdentifier("paylink-confirm-create-cta")
        }
        .padding(.horizontal, 24)
        .padding(.bottom, 48)
        // Anchor content to the top of the sheet so the drag handle's
        // y-position stays fixed and the layout doesn't shift if the
        // detent has spare room (same pattern as `ContactConfirmationSheet`).
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .colorScheme(.dark)
        .accessibilityIdentifier("paylink-confirm-sheet")
    }

    // MARK: - From card

    private var fromBlock: some View {
        VStack(alignment: .leading, spacing: 8) {
            ConfirmationSheetSectionLabel("From")
            ConfirmationSheetPartyCard(
                name: draft.senderName,
                handle: draft.senderHandle,
                trailingText: formattedAmount
            ) {
                ConfirmAvatar(name: draft.senderName)
            }
        }
    }

    // MARK: - Details

    private var detailsBlock: some View {
        VStack(spacing: 8) {
            if draft.isProtected {
                ConfirmationSheetDetailRow(label: "Claim method", value: draft.bindingType.label)
                ConfirmationSheetDetailRow(label: "Claimable by", value: draft.bindingValue)
            } else {
                ConfirmationSheetDetailRow(label: "Claim method", value: "Open link")
            }
            ConfirmationSheetDetailRow(label: "Expires", value: draft.expiration.shortLabel)
            ConfirmationSheetDetailRow(label: "Fees", value: "Free")
        }
        .frame(maxWidth: .infinity)
    }

    // MARK: - Helpers

    private var formattedAmount: String {
        let formatter = NumberFormatter()
        formatter.numberStyle = .currency
        formatter.currencySymbol = "$"
        formatter.maximumFractionDigits = 2
        formatter.minimumFractionDigits = 2
        let value = formatter.string(from: NSNumber(value: draft.amount)) ?? "$0.00"
        return "-" + value
    }
}

// MARK: - Confirm-sheet avatar (gradient ring around the inner circle)

private struct ConfirmAvatar: View {
    let name: String

    private var initial: String {
        String(name.first.map(String.init) ?? "?").uppercased()
    }

    var body: some View {
        ZStack {
            Circle()
                .strokeBorder(
                    LinearGradient(
                        colors: [AppTheme.purpleAccent, AppTheme.cyanAccent],
                        startPoint: .topLeading,
                        endPoint: .bottomTrailing
                    ),
                    lineWidth: 1.7
                )
                .frame(width: 44, height: 44)

            ZStack {
                Circle().fill(
                    LinearGradient(
                        colors: [AppTheme.purpleAccent, AppTheme.cyanAccent],
                        startPoint: .topLeading,
                        endPoint: .bottomTrailing
                    )
                )
                Text(initial)
                    .font(.appCardTitle)
                    .foregroundColor(.white)
            }
            .frame(width: 38, height: 38)
        }
        .frame(width: 44, height: 44)
    }
}

// MARK: - Preview

#Preview("Unprotected") {
    ZStack {
        AppTheme.background.ignoresSafeArea()
        PaymentLinkConfirmSheet(
            draft: PaymentLinkDraft(
                amount: 25,
                senderName: "Honk",
                senderHandle: "@honktheg00se",
                isProtected: false,
                bindingType: .email,
                bindingValue: "",
                expiration: .sevenDays
            ),
            onClose: { print("close") },
            onCreateAndCopy: { print("create_and_copy") }
        )
    }
}

#Preview("Protected (email)") {
    ZStack {
        AppTheme.background.ignoresSafeArea()
        PaymentLinkConfirmSheet(
            draft: PaymentLinkDraft(
                amount: 100,
                senderName: "Honk",
                senderHandle: "@honktheg00se",
                isProtected: true,
                bindingType: .email,
                bindingValue: "alice@example.com",
                expiration: .thirtyDays
            ),
            onClose: { print("close") },
            onCreateAndCopy: { print("create_and_copy") }
        )
    }
}
