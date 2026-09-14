import SwiftUI

struct ActivityListRow: View {
    let transaction: HomeTransaction

    private static let brandGradient = AppTheme.purpleCyanGradient

    var body: some View {
        VStack(spacing: 12) {
            topRow
            if !transaction.actions.isEmpty {
                actionRow
            }
        }
        .padding(12)
        .background(
            RoundedRectangle(cornerRadius: 12)
                .fill(Color.white.opacity(0.05))
                .overlay(
                    RoundedRectangle(cornerRadius: 12)
                        .strokeBorder(Color.white.opacity(0.1), lineWidth: 1)
                )
        )
    }

    private var topRow: some View {
        HStack(spacing: 8) {
            avatarView
                .frame(width: 44, height: 44)

            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 8) {
                    Text(transaction.counterparty)
                        .font(.appCardTitleMedium)
                        .foregroundColor(AppTheme.primaryText)

                    if let badge = transaction.counterpartyBadge {
                        Text(badge)
                            .font(.appCaptionMedium)
                            .foregroundColor(AppTheme.accentGold)
                    }
                }
                secondaryLine
            }

            Spacer(minLength: 12)

            VStack(alignment: .trailing, spacing: 4) {
                Text(transaction.amount)
                    .font(.appCardTitleMedium)
                    .foregroundColor(amountColor)

                if let badge = statusBadge {
                    StatusBadgeView(label: badge.label, style: badge.style)
                }
            }
        }
    }

    // The row's secondary line is always the timestamp now. Transaction
    // status (pending / failed / cancelled / a money request's owe state) is
    // surfaced as a coloured badge under the amount on the trailing side —
    // see `statusBadge` / `StatusBadgeView`.
    private var secondaryLine: some View {
        Text(TimestampDisplay.rowLabel(for: transaction.timestamp))
            .font(.appCaption)
            .foregroundColor(AppTheme.secondaryText)
    }

    /// Trailing status badge derived from the row's pending flag, terminal
    /// phase label, and kind. Settled successful rows return `nil` (no badge,
    /// matching the Figma). Money-request rows ("Owes you" / "You owe")
    /// render in gold; generic in-flight rows render "Pending" in orange;
    /// terminal non-success states render in their status colour. Sent-paylink
    /// rows carry the claim lifecycle ("Unclaimed" / "Claimed" /
    /// "Refunded" / "Expired") in `phaseLabel`.
    private var statusBadge: (label: String, style: StatusBadgeStyle)? {
        if let label = transaction.phaseLabel {
            switch label {
            case "Failed": return ("Failed", .failed)
            case "Cancelled": return ("Cancelled", .cancelled)
            case "Owes you", "You owe": return (label, .request)
            case "Pending": return ("Pending", .pending)
            case "Unclaimed": return ("Unclaimed", .awaitingClaim)
            case "Paid": return ("Paid", .paid)
            case "Claimed", "Complete": return nil  // settled success — no badge
            case "Refunded": return ("Refunded", .cancelled)
            case "Expired": return ("Expired", .failed)
            default: break  // bridge phase sublines fall through to "Pending"
            }
        }
        if transaction.kind == .incomingRequest { return ("You owe", .request) }
        if transaction.pending { return ("Pending", .pending) }
        return nil
    }

    @ViewBuilder
    private var avatarView: some View {
        switch transaction.avatar {
        case .brandGradient:
            Circle().fill(Self.brandGradient)

        case .brandGradientIcon(let systemName):
            ZStack {
                Circle().fill(Self.brandGradient)
                Image(systemName: systemName)
                    .font(.appSectionHead)
                    .foregroundColor(.white)
            }

        case .image(let assetName):
            Image(assetName, bundle: NativeUIBundle.bundle)
                .resizable()
                .aspectRatio(contentMode: .fill)
                .clipShape(Circle())

        case .contact(let name, let colors):
            // Match the avatar used in the tx-details + contact-profile
            // heroes so a row and its sheet share one visual identity.
            // Row outer frame is 44pt — pass that through so the initial
            // and ring math (in GradientInitialAvatar) scale correctly.
            GradientInitialAvatar(name: name, colors: colors, size: 44)

        case .linkGlyph:
            ZStack {
                Circle().fill(Self.brandGradient)
                ChainLinkIconShape()
                    .fill(Color.white)
                    .frame(width: 20, height: 20)
            }

        case .walletGlyph:
            ZStack {
                Circle().fill(Self.brandGradient)
                Image("icon-wallet-line", bundle: NativeUIBundle.bundle)
                    .renderingMode(.template)
                    .resizable()
                    .scaledToFit()
                    .frame(width: 20, height: 20)
                    .foregroundColor(.white)
            }
        }
    }

    // Sign-driven: incoming (+) is green, outgoing (−) is white. The signed
    // string is built React-side, so keying off the prefix keeps the colour
    // correct for every kind (incl. money requests) without a per-kind map.
    private var amountColor: Color {
        transaction.amount.hasPrefix("+") ? AppTheme.accentGreen : AppTheme.primaryText
    }

    private var actionRow: some View {
        HStack(spacing: 12) {
            ForEach(Array(transaction.actions.enumerated()), id: \.offset) { _, action in
                actionButton(action)
            }
        }
    }

    private func actionButton(_ action: TransactionRowAction) -> some View {
        Button(action: action.onTap) {
            HStack(spacing: 8) {
                if action.icon == "share" {
                    ShareActionIconShape()
                        .fill(Color.white)
                        .frame(width: 16, height: 16)
                }
                Text(action.title)
                    .font(.appBodySemibold)
                    .foregroundColor(.white)
            }
            .frame(maxWidth: .infinity)
            .frame(height: 38)
            .background(actionBackground(action.style))
        }
        .buttonStyle(ScaleButtonStyle())
    }

    @ViewBuilder
    private func actionBackground(_ style: TransactionRowAction.Style) -> some View {
        switch style {
        case .neutral:
            Capsule()
                .fill(Color.white.opacity(0.1))
                .overlay(Capsule().strokeBorder(Color.white.opacity(0.1), lineWidth: 1))
        case .gradient:
            Capsule().fill(Self.brandGradient)
        }
    }
}

// MARK: - Status badge

extension ActivityListRow {
    /// Visual style for the trailing status badge. `pending` (generic
    /// in-flight, orange), `awaitingClaim` (a created paylink awaiting a
    /// recipient, gold), and `request` (a money request's owe state, gold)
    /// carry the Figma clock glyph; the terminal styles are text-only.
    enum StatusBadgeStyle {
        case pending
        case awaitingClaim
        case request
        case failed
        case cancelled
        case paid
    }
}

/// The small amber/status pill rendered under a row's amount. Subtle
/// `colour@3%` fill + coloured label, matching the Figma "verifier_wrapper".
struct StatusBadgeView: View {
    let label: String
    let style: ActivityListRow.StatusBadgeStyle

    var body: some View {
        HStack(spacing: 4) {
            Text(label)
                .font(.appMicro)
                .foregroundColor(color)
            if showsClock {
                ClockIconShape()
                    .fill(color, style: FillStyle(eoFill: true))
                    .frame(width: 12, height: 12)
            }
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 2)
        .background(Capsule().fill(color.opacity(0.03)))
        .shadow(color: .black.opacity(0.1), radius: 5)
    }

    private var showsClock: Bool {
        switch style {
        case .pending, .awaitingClaim, .request: return true
        case .failed, .cancelled, .paid: return false
        }
    }

    private var color: Color {
        switch style {
        case .pending: return Color(hex: "#EE9B4E")
        case .awaitingClaim, .request: return AppTheme.accentGold
        case .failed: return AppTheme.accentPink
        case .cancelled: return AppTheme.secondaryText
        case .paid: return AppTheme.accentGreen
        }
    }
}

/// Placeholder shaped like `ActivityListRow`, shown while rows are still loading.
struct ActivityListRowSkeleton: View {
    var body: some View {
        HStack(spacing: 16) {
            Circle()
                .fill(Color.white.opacity(0.1))
                .frame(width: 40, height: 40)
            VStack(alignment: .leading, spacing: 7) {
                Capsule().fill(Color.white.opacity(0.1)).frame(width: 101, height: 13)
                Capsule().fill(Color.white.opacity(0.1)).frame(width: 82, height: 13)
            }
            Spacer()
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: 12)
                .fill(Color.white.opacity(0.05))
                .overlay(
                    RoundedRectangle(cornerRadius: 12)
                        .strokeBorder(Color.white.opacity(0.1), lineWidth: 1)
                )
        )
    }
}

// MARK: - Preview

#Preview("Received, no actions") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        ActivityListRow(
            transaction: HomeTransaction(
                id: "1",
                counterparty: "Honk",
                timestamp: Date(),
                amount: "+$25.00",
                kind: .received
            )
        )
        .padding(20)
    }
}

#Preview("Incoming request with actions") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        ActivityListRow(
            transaction: HomeTransaction(
                id: "2",
                counterparty: "Alice",
                counterpartyBadge: "verified",
                timestamp: Date(),
                amount: "$12.50",
                kind: .incomingRequest,
                phaseLabel: "Pending",
                actions: [
                    TransactionRowAction(title: "Decline", style: .neutral, onTap: { print("decline") }),
                    TransactionRowAction(title: "Pay", style: .gradient, onTap: { print("pay") }),
                ]
            )
        )
        .padding(20)
    }
}

#Preview("Sent — complete") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        ActivityListRow(
            transaction: HomeTransaction(
                id: "3",
                counterparty: "Bob",
                timestamp: Date(),
                amount: "-$80.00",
                kind: .sent,
                phaseLabel: "Complete"
            )
        )
        .padding(20)
    }
}

#Preview("Requested via link — Share action") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        ActivityListRow(
            transaction: HomeTransaction(
                id: "4",
                counterparty: "Requested via link",
                timestamp: Date(),
                amount: "+$47.63",
                kind: .outgoingRequest,
                avatar: .linkGlyph,
                phaseLabel: "Pending",
                actions: [
                    TransactionRowAction(title: "Cancel", style: .neutral, onTap: { print("cancel") }),
                    TransactionRowAction(
                        title: "Share",
                        style: .gradient,
                        icon: "share",
                        onTap: { print("share") }
                    ),
                ]
            )
        )
        .padding(20)
    }
}

#Preview("Requested via link — Paid") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        ActivityListRow(
            transaction: HomeTransaction(
                id: "5",
                counterparty: "Requested via link",
                timestamp: Date(),
                amount: "+$25.00",
                kind: .outgoingRequest,
                avatar: .linkGlyph,
                phaseLabel: "Paid"
            )
        )
        .padding(20)
    }
}
