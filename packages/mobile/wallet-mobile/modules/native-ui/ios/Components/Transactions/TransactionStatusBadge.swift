import SwiftUI

/// Status indicator for a transaction (pending spinner / confirmed checkmark / failed xmark).
/// Used by `TransactionBubble` and other transaction-related views.
///
/// `bridgePhase`, when non-empty, takes precedence over `status` and renders
/// the L1→L2 stealth bridge phases (detecting / sweeping / claiming / done /
/// failed). This is opt-in so existing call sites that pass only `status`
/// keep their current behavior.
struct TransactionStatusBadge: View {
    /// One of "awaiting_signature" | "pending" | "confirmed" | "failed" | "idle"
    let status: String
    /// Error message to show alongside the failed icon
    let errorMessage: String?
    /// Stealth bridge phase ("" | "detecting" | "sweeping" | "claiming" | "done" | "failed")
    var bridgePhase: String = ""

    var body: some View {
        HStack(spacing: 6) {
            if !bridgePhase.isEmpty {
                bridgeContent
            } else {
                switch status {
                case "awaiting_signature", "pending":
                    ProgressView()
                        .tint(AppTheme.secondaryText)
                        .scaleEffect(0.7)
                    Text(status == "awaiting_signature" ? "Awaiting signature..." : "Pending...")
                        .font(.system(size: 12, weight: .medium))
                        .foregroundColor(AppTheme.secondaryText)

                case "confirmed":
                    Image(systemName: "checkmark.circle.fill")
                        .font(.system(size: 14))
                        .foregroundColor(Color(hex: "#22C55E"))
                    Text("Confirmed")
                        .font(.system(size: 12, weight: .medium))
                        .foregroundColor(Color(hex: "#22C55E"))

                case "failed":
                    Image(systemName: "xmark.circle.fill")
                        .font(.system(size: 14))
                        .foregroundColor(Color(hex: "#EF4444"))
                    Text(errorMessage ?? "Failed")
                        .font(.system(size: 12, weight: .medium))
                        .foregroundColor(Color(hex: "#EF4444"))
                        .lineLimit(2)

                default:
                    EmptyView()
                }
            }

            Spacer()
        }
        .padding(.horizontal, 6)
    }

    @ViewBuilder
    private var bridgeContent: some View {
        switch bridgePhase {
        case "detecting":
            ProgressView()
                .tint(AppTheme.secondaryText)
                .scaleEffect(0.7)
            Text("Waiting for relayer...")
                .font(.system(size: 12, weight: .medium))
                .foregroundColor(AppTheme.secondaryText)

        case "sweeping":
            ProgressView()
                .tint(AppTheme.secondaryText)
                .scaleEffect(0.7)
            Text("Sweeping into Aztec...")
                .font(.system(size: 12, weight: .medium))
                .foregroundColor(AppTheme.secondaryText)

        case "claiming":
            ProgressView()
                .tint(AppTheme.secondaryText)
                .scaleEffect(0.7)
            Text("Claiming on Aztec...")
                .font(.system(size: 12, weight: .medium))
                .foregroundColor(AppTheme.secondaryText)

        case "stalled":
            // Bridge is temporarily unreachable. The reconcile loop on the
            // gateway will recover within a couple of minutes — show a
            // warning rather than an error so the user knows it's not lost.
            Image(systemName: "exclamationmark.triangle.fill")
                .font(.system(size: 14))
                .foregroundColor(Color(hex: "#F59E0B"))
            Text(errorMessage ?? "Bridge stalled, retrying...")
                .font(.system(size: 12, weight: .medium))
                .foregroundColor(Color(hex: "#F59E0B"))
                .lineLimit(2)

        case "done":
            Image(systemName: "checkmark.circle.fill")
                .font(.system(size: 14))
                .foregroundColor(Color(hex: "#22C55E"))
            Text("Deposit complete")
                .font(.system(size: 12, weight: .medium))
                .foregroundColor(Color(hex: "#22C55E"))

        case "failed":
            Image(systemName: "xmark.circle.fill")
                .font(.system(size: 14))
                .foregroundColor(Color(hex: "#EF4444"))
            Text(errorMessage ?? "Bridge failed")
                .font(.system(size: 12, weight: .medium))
                .foregroundColor(Color(hex: "#EF4444"))
                .lineLimit(2)

        default:
            EmptyView()
        }
    }
}
