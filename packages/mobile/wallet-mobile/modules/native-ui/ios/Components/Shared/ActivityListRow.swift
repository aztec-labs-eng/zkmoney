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

                TransactionKindChip(kind: transaction.kind)
            }
        }
    }

    @ViewBuilder
    private var secondaryLine: some View {
        if let phaseLabel = transaction.phaseLabel {
            HStack(spacing: 4) {
                phaseIndicator(for: phaseLabel)
                Text(phaseLabel)
            }
            .font(.appCaption)
            .foregroundColor(phaseColor(for: phaseLabel))
        } else {
            Text(TimestampDisplay.rowLabel(for: transaction.timestamp))
                .font(.appCaption)
                .foregroundColor(AppTheme.secondaryText)
        }
    }

    @ViewBuilder
    private func phaseIndicator(for label: String) -> some View {
        switch label {
        case "Complete":
            Image(systemName: "checkmark.circle.fill")
        case "Failed":
            Image(systemName: "xmark.circle.fill")
        case "Cancelled":
            Image(systemName: "xmark.circle.fill")
        case "Replaced":
            Image(systemName: "arrow.triangle.2.circlepath.circle.fill")
        case "Claimed":
            Image(systemName: "checkmark.circle.fill")
        case "Refunded":
            Image(systemName: "arrow.uturn.backward.circle.fill")
        case "Expired":
            Image(systemName: "exclamationmark.circle.fill")
        case "Awaiting claim":
            Image(systemName: "clock.fill")
        default:
            ProgressView()
                .scaleEffect(0.7)
                .tint(AppTheme.secondaryText)
                .frame(width: 12, height: 12)
        }
    }

    private func phaseColor(for label: String) -> Color {
        switch label {
        case "Complete", "Claimed": return AppTheme.accentGreen
        case "Failed", "Expired": return AppTheme.accentPink
        case "Awaiting claim": return AppTheme.accentGold
        case "Cancelled", "Replaced", "Refunded": return AppTheme.secondaryText
        default: return AppTheme.secondaryText
        }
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
        }
    }

    private var amountColor: Color {
        switch transaction.kind {
        case .received, .deposit: return AppTheme.accentGreen
        case .sent, .withdraw, .incomingRequest, .outgoingLink:
            return AppTheme.primaryText
        }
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
            Text(action.title)
                .font(.appBodySemibold)
                .foregroundColor(.white)
                .frame(maxWidth: .infinity)
                .frame(height: 36)
                .background(actionBackground(action.style))
        }
        .buttonStyle(ScaleButtonStyle())
    }

    @ViewBuilder
    private func actionBackground(_ style: TransactionRowAction.Style) -> some View {
        switch style {
        case .neutral:
            Capsule().fill(Color.white.opacity(0.05))
        case .gradient:
            Capsule().fill(Self.brandGradient)
        }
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
