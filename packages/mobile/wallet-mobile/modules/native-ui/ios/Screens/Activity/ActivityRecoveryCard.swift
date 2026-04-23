import SwiftUI

struct ActivityRecoveryItem {
    var counterparty: String
    var timestamp: Date
    var amount: String
    var avatar: HomeTransactionAvatar = .brandGradientIcon(systemName: "arrow.up")
    var kind: HomeTransactionKind = .outgoingLink
    var message: String = "Something went wrong with this transaction. Recover funds"
    var ctaTitle: String = "Recover funds"
    var onRecover: () -> Void = {}
}

struct ActivityRecoveryCard: View {
    let counterparty: String
    let timestamp: Date
    let amount: String
    var avatar: HomeTransactionAvatar = .brandGradientIcon(systemName: "arrow.up")
    var kind: HomeTransactionKind = .outgoingLink
    var message: String = "Something went wrong with this transaction. Recover funds"
    var ctaTitle: String = "Recover funds"
    var onRecover: () -> Void = {}

    private static let brandGradient = LinearGradient(
        colors: [Color(hex: "#A000FF"), Color(hex: "#0099FF")],
        startPoint: .leading,
        endPoint: .trailing
    )

    private let errorPink = Color(hex: "#FE708B")

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            transactionRow
            messageRow
            recoverButton
        }
        .padding(10)
        .background(
            RoundedRectangle(cornerRadius: 8)
                .fill(errorPink.opacity(0.1))
                .overlay(
                    RoundedRectangle(cornerRadius: 8)
                        .strokeBorder(errorPink.opacity(0.1), lineWidth: 1)
                )
        )
    }

    private var transactionRow: some View {
        HStack(spacing: 8) {
            avatarView
                .frame(width: 44, height: 44)

            VStack(alignment: .leading, spacing: 4) {
                Text(counterparty)
                    .font(.system(size: 16, weight: .medium))
                    .foregroundColor(Color(hex: "#FDFDFD"))
                Text(TimestampDisplay.rowLabel(for: timestamp))
                    .font(.system(size: 12))
                    .foregroundColor(Color(hex: "#BFC2D7"))
            }

            Spacer(minLength: 12)

            VStack(alignment: .trailing, spacing: 4) {
                Text(amount)
                    .font(.system(size: 16, weight: .medium))
                    .foregroundColor(Color(hex: "#FDFDFD"))

                TransactionKindChip(kind: kind)
            }
        }
    }

    private var messageRow: some View {
        HStack(alignment: .top, spacing: 8) {
            Image(systemName: "exclamationmark.triangle.fill")
                .font(.system(size: 14, weight: .semibold))
                .foregroundColor(errorPink)
                .frame(width: 16, height: 16)
                .padding(.top, 1)

            Text(message)
                .font(.system(size: 14, weight: .medium))
                .foregroundColor(errorPink)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private var recoverButton: some View {
        Button(action: onRecover) {
            Text(ctaTitle)
                .font(.system(size: 14, weight: .semibold))
                .foregroundColor(.white)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 8)
                .background(
                    Capsule().fill(Self.brandGradient)
                )
        }
        .buttonStyle(ScaleButtonStyle())
        .accessibilityLabel(ctaTitle)
        .accessibilityIdentifier("activity-recovery-cta")
    }

    @ViewBuilder
    private var avatarView: some View {
        switch avatar {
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
}
