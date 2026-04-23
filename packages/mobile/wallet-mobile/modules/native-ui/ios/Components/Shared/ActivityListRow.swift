import SwiftUI

struct ActivityListRow: View {
    let transaction: HomeTransaction

    private static let brandGradient = LinearGradient(
        colors: [Color(hex: "#A000FF"), Color(hex: "#0099FF")],
        startPoint: .leading,
        endPoint: .trailing
    )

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
                        .font(.system(size: 16, weight: .medium))
                        .foregroundColor(Color(hex: "#FDFDFD"))

                    if let badge = transaction.counterpartyBadge {
                        Text(badge)
                            .font(.system(size: 12, weight: .medium))
                            .foregroundColor(Color(hex: "#72C3FF"))
                    }
                }
                Text(TimestampDisplay.rowLabel(for: transaction.timestamp))
                    .font(.system(size: 12))
                    .foregroundColor(Color(hex: "#BFC2D7"))
            }

            Spacer(minLength: 12)

            VStack(alignment: .trailing, spacing: 4) {
                Text(transaction.amount)
                    .font(.system(size: 16, weight: .medium))
                    .foregroundColor(amountColor)

                TransactionKindChip(kind: transaction.kind)
            }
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
                    .font(.system(size: 18, weight: .semibold))
                    .foregroundColor(.white)
            }

        case .image(let assetName):
            Image(assetName, bundle: NativeUIBundle.bundle)
                .resizable()
                .aspectRatio(contentMode: .fill)
                .clipShape(Circle())
        }
    }

    private var amountColor: Color {
        switch transaction.kind {
        case .received, .deposit: return Color(hex: "#56E79D")
        case .sent, .withdraw, .incomingRequest, .outgoingLink:
            return Color(hex: "#FDFDFD")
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
                .font(.system(size: 14, weight: .semibold))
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
