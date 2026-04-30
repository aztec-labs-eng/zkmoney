import SwiftUI

/// Terminal-state pill rendered briefly on the send screen when a local-prove
/// cancel succeeds, then auto-dismissed by the surrounding overlay (U9). U12
/// will extend this component to cover the full activity-row terminal-state
/// set (mined-as-replacement, mined-as-original, both-failed, submit-error,
/// already-mined-skip).
///
/// For U9 the only rendered case is `.cancelledLocal` — green check with
/// "Cancelling… your inputs are kept".
public enum TxRaceTerminalKind: Equatable {
    case cancelledLocal
    // Activity-row terminal states added in U12:
    // case minedAsReplacement(kind: String)
    // case minedAsOriginal(kind: String)
    // case alreadyMinedSkip(kind: String)
    // case bothFailed
    // case submitError(reason: String)
    // case stillPending
}

public struct TxRaceTerminalPill: View {
    public let kind: TxRaceTerminalKind

    public init(kind: TxRaceTerminalKind) {
        self.kind = kind
    }

    public var body: some View {
        switch kind {
        case .cancelledLocal:
            HStack(spacing: 8) {
                Image(systemName: "checkmark.circle.fill")
                    .font(.system(size: 18, weight: .semibold))
                    .foregroundColor(AppTheme.accentGreen)
                Text("Cancelling… your inputs are kept")
                    .font(.appBody)
                    .foregroundColor(AppTheme.primaryText)
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 10)
            .background(
                RoundedRectangle(cornerRadius: 999)
                    .fill(AppTheme.accentGreen.opacity(0.15))
            )
        }
    }
}
