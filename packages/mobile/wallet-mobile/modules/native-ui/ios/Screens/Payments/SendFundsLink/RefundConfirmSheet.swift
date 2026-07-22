import SwiftUI

/// Confirmation surface shown before a from-history paylink refund proves.
/// Rendered inline by `SendFundsLinkContentView`'s `refund-confirm` step as a
/// floating bottom card over a 75% dim — the same chrome as
/// `PaylinkAnimationSheet`, so the refund flow reads like the create flow.
/// (Not a system `.sheet()`: presenting one in the same transaction the
/// overlay becomes visible is unreliable and left the screen stuck.)
struct RefundConfirmSheet: View {
    /// Pre-formatted amount string from the tapped row (e.g. "-$25.00").
    let amount: String

    var onClose: () -> Void = {}
    var onConfirm: () -> Void = {}

    var body: some View {
        ZStack(alignment: .bottom) {
            Color(hex: "#030303")
                .opacity(0.75)
                .ignoresSafeArea()
                .onTapGesture { onClose() }

            VStack(spacing: 24) {
                ConfirmationSheetHeader(title: "Confirm refund", onClose: onClose)

                VStack(alignment: .leading, spacing: 24) {
                    amountBlock
                    Divider().background(AppTheme.divider)
                    detailsBlock
                }

                PrimaryGradientButton(title: "Reclaim funds", action: onConfirm)
                    .accessibilityIdentifier("refund-confirm-reclaim-cta")
            }
            .padding(24)
            .frame(maxWidth: .infinity)
            .overlay(alignment: .top) {
                SheetDragHandle(opacity: 0.3)
                    .padding(.top, 8)
            }
            .background(
                RoundedRectangle(cornerRadius: 24, style: .continuous)
                    .fill(AppTheme.sheetSurface)
            )
            .padding(.horizontal, 24)
            .padding(.bottom, 24)
            .colorScheme(.dark)
            .transition(.move(edge: .bottom))
            .accessibilityIdentifier("refund-confirm-sheet")
        }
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

#Preview("Default") {
    ZStack {
        AppTheme.background.ignoresSafeArea()
        RefundConfirmSheet(
            amount: "-$25.00",
            onClose: { print("close") },
            onConfirm: { print("reclaim") }
        )
    }
}
