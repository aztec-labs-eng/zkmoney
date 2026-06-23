import SwiftUI

/// Confirmation surface shown before a from-history paylink refund proves.
/// Presented as a real system `.sheet()` from `SendFundsLinkContentView`'s
/// `refund-confirm` step, layering on the refund proving backdrop. Mirrors
/// `PaymentLinkConfirmSheet` but with refund copy: the user is reclaiming the
/// escrowed funds back to their own wallet.
struct RefundConfirmSheet: View {
    /// Pre-formatted amount string from the tapped row (e.g. "-$25.00").
    let amount: String

    var onClose: () -> Void = {}
    var onConfirm: () -> Void = {}

    var body: some View {
        VStack(spacing: 24) {
            SheetDragHandle(opacity: 0.35)
                .padding(.top, 16)

            ConfirmationSheetHeader(title: "Confirm refund", onClose: onClose)

            VStack(alignment: .leading, spacing: 24) {
                amountBlock
                Divider().background(AppTheme.divider)
                detailsBlock
            }
            .padding(.top, 8)

            PrimaryGradientButton(title: "Reclaim funds", action: onConfirm)
                .accessibilityIdentifier("refund-confirm-reclaim-cta")
        }
        .padding(.horizontal, 24)
        .padding(.bottom, 48)
        // Anchor to the top so the drag handle stays put if the detent has
        // spare room (same pattern as `PaymentLinkConfirmSheet`).
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .colorScheme(.dark)
        .accessibilityIdentifier("refund-confirm-sheet")
    }

    // MARK: - Amount card

    private var amountBlock: some View {
        VStack(alignment: .leading, spacing: 8) {
            ConfirmationSheetSectionLabel("Reclaiming")
            ConfirmationSheetPartyCard(
                name: "Your wallet",
                handle: "Funds returned to you",
                trailingText: displayAmount
            ) {
                GradientInitialAvatar(
                    name: "Y",
                    colors: [AppTheme.purpleAccent, AppTheme.cyanAccent],
                    size: 44,
                    ringed: true
                )
            }
        }
    }

    // MARK: - Details

    private var detailsBlock: some View {
        VStack(spacing: 8) {
            ConfirmationSheetDetailRow(label: "To", value: "Your wallet")
            ConfirmationSheetDetailRow(label: "Fees", value: "Free")
        }
        .frame(maxWidth: .infinity)
    }

    // MARK: - Helpers

    /// Strip a leading "-" from the row's formatted amount: the refund is a
    /// credit back to the user, so it reads as a positive reclaim.
    private var displayAmount: String {
        amount.hasPrefix("-") ? String(amount.dropFirst()) : amount
    }
}

// MARK: - Preview

#Preview {
    ZStack {
        AppTheme.background.ignoresSafeArea()
        RefundConfirmSheet(
            amount: "-$25.00",
            onClose: { print("close") },
            onConfirm: { print("reclaim") }
        )
    }
}
