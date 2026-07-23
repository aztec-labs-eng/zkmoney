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

    private static let brandGradient = AppTheme.purpleCyanGradient

    private let errorPink = AppTheme.accentPink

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
                    .font(.appCardTitleMedium)
                    .foregroundColor(AppTheme.primaryText)
                Text(TimestampDisplay.rowLabel(for: timestamp))
                    .font(.appCaption)
                    .foregroundColor(AppTheme.secondaryText)
            }

            Spacer(minLength: 12)

            VStack(alignment: .trailing, spacing: 4) {
                Text(amount)
                    .font(.appCardTitleMedium)
                    .foregroundColor(AppTheme.primaryText)

                TransactionKindChip(kind: kind)
            }
        }
    }

    private var messageRow: some View {
        HStack(alignment: .top, spacing: 8) {
            Image(systemName: "exclamationmark.triangle.fill")
                .font(.appBodySemibold)
                .foregroundColor(errorPink)
                .frame(width: 16, height: 16)
                .padding(.top, 1)

            Text(message)
                .font(.appBodyMedium)
                .foregroundColor(errorPink)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private var recoverButton: some View {
        Button(action: onRecover) {
            Text(ctaTitle)
                .font(.appBodySemibold)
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
                    .font(.appSectionHead)
                    .foregroundColor(.white)
            }

        case .image(let assetName):
            Image(assetName, bundle: NativeUIBundle.bundle)
                .resizable()
                .aspectRatio(contentMode: .fill)
                .clipShape(Circle())

        case .contact(let name, let colors):
            // Match the row-list treatment in `ActivityListRow.avatarView`
            // and the tx-details / contact-profile heroes — one
            // gradient-initial avatar shared across every surface that
            // renders a counterparty.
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
}

// MARK: - Preview

#Preview("Outgoing link") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        ActivityRecoveryCard(
            counterparty: "Alice",
            timestamp: Date().addingTimeInterval(-3600),
            amount: "$120.00",
            avatar: .brandGradientIcon(systemName: "arrow.up"),
            kind: .outgoingLink,
            message: "Something went wrong with this transaction. Recover funds",
            ctaTitle: "Recover funds",
            onRecover: { print("recover") }
        )
        .padding(24)
    }
}
