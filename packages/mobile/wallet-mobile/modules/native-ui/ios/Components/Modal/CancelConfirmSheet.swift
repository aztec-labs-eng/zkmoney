import SwiftUI

/// Activity-row Cancel disclosure sheet (U12 / R21). Presented when the user
/// taps Cancel on a stuck pending tx in the activity detail view. Confirming
/// fires the `onConfirm` callback, which the host hook (`useActivityRowRemediation`)
/// translates into `wallet.proveCancel(originalTxHash)` → `txLifecycleService.startRace(_, 'cancel', _, 2.5)`.
///
/// Plan reference: `docs/plans/2026-04-29-004-feat-cancel-transaction-plan.md`
/// line 1386.
struct CancelConfirmSheet: View {
    let estimatedFee: String  // e.g. "$0.04" — computed React-side, passed in.
    let onConfirm: () -> Void
    let onClose: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            SheetDragHandle()

            Text("Cancel payment?")
                .font(.appSectionHead)
                .foregroundColor(AppTheme.primaryText)

            Text("Cancelling costs ~\(estimatedFee) in fees.")
                .font(.appBody)
                .foregroundColor(AppTheme.secondaryText)

            Text("Your payment may still go through. Cancellation needs a few seconds to prove first.")
                .font(.appBody)
                .foregroundColor(AppTheme.secondaryText)

            Spacer(minLength: 8)

            VStack(spacing: 12) {
                DestructiveActionButton(
                    title: "Cancel payment",
                    identifier: "cancel-confirm-primary",
                    action: onConfirm
                )
                PrimaryGradientButton(
                    title: "Keep waiting",
                    style: .dark,
                    action: onClose
                )
            }
        }
        .padding(.horizontal, 24)
        .padding(.top, 8)
        .padding(.bottom, 24)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}
