import SwiftUI

/// Speed Up multiplier picker + disclosure (U12 / R22). Three radio-style
/// options (1.5× / 2× / 3×) with per-option fiat fee. Confirming fires
/// `onConfirm(multiplier)` which the host hook translates into
/// `wallet.proveSpeedUp(originalTxHash, multiplier)` →
/// `txLifecycleService.startRace(_, 'speedup', _, multiplier)`.
///
/// Plan reference: `docs/plans/2026-04-29-004-feat-cancel-transaction-plan.md`
/// line 1387.
struct SpeedUpConfirmSheet: View {
    /// Multiplier → estimated fiat fee string (e.g. "$0.06"). Computed
    /// React-side, passed via JSON-encoded prop and decoded at the bridge.
    let feeEstimates: [Double: String]
    let onConfirm: (Double) -> Void
    let onClose: () -> Void

    @State private var selectedMultiplier: Double = 2.0

    private let multipliers: [Double] = [1.5, 2.0, 3.0]

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            SheetDragHandle()

            Text("Speed up payment?")
                .font(.appSectionHead)
                .foregroundColor(AppTheme.primaryText)

            VStack(spacing: 8) {
                ForEach(multipliers, id: \.self) { multiplier in
                    multiplierRow(multiplier: multiplier)
                }
            }

            Text("May still take longer or fail.")
                .font(.appBodySmall)
                .foregroundColor(AppTheme.secondaryText)

            Spacer(minLength: 8)

            VStack(spacing: 12) {
                PrimaryGradientButton(
                    title: "Speed up",
                    action: { onConfirm(selectedMultiplier) }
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

    private func multiplierRow(multiplier: Double) -> some View {
        let isSelected = abs(selectedMultiplier - multiplier) < 0.001
        let label = formatMultiplier(multiplier)
        let fee = feeEstimates[multiplier] ?? ""

        return Button(action: { selectedMultiplier = multiplier }) {
            HStack(spacing: 12) {
                Image(systemName: isSelected ? "largecircle.fill.circle" : "circle")
                    .font(.system(size: 22))
                    .foregroundColor(isSelected ? AppTheme.purpleAccent : AppTheme.secondaryText)
                Text("\(label) faster")
                    .font(.appBodyMedium)
                    .foregroundColor(AppTheme.primaryText)
                Spacer()
                // cancel-ui round-1 SHOULD-FIX 4: constrain the fee string
                // so a long React-side payload (e.g. "Free (sponsored, fall-
                // back)") can't push the radio circle off the row or wrap
                // onto a second line. Single-line + middle truncation.
                Text(fee)
                    .font(.appBody)
                    .foregroundColor(AppTheme.secondaryText)
                    .lineLimit(1)
                    .truncationMode(.middle)
                    .layoutPriority(0)
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 14)
            .background(
                RoundedRectangle(cornerRadius: 12)
                    .fill(isSelected ? AppTheme.purpleAccent.opacity(0.15) : Color.white.opacity(0.05))
            )
            .overlay(
                RoundedRectangle(cornerRadius: 12)
                    .stroke(
                        isSelected ? AppTheme.purpleAccent : AppTheme.divider,
                        lineWidth: 1
                    )
            )
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("speedup-option-\(label)")
    }

    private func formatMultiplier(_ value: Double) -> String {
        if value == floor(value) {
            return "\(Int(value))×"
        }
        let rounded = (value * 10).rounded() / 10
        return String(format: "%.1f×", rounded)
    }
}
