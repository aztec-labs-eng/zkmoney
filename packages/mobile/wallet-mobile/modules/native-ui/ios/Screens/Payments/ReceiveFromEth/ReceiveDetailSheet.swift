import SwiftUI

/// Received-transfer detail sheet for the Receive-from-an-Ethereum-address flow
/// (Figma nodes 7585-11350 in-progress / 7585-11455 completed). Shown after the
/// user confirms and the external wallet broadcasts the transfer; the deposit
/// lifecycle (`DepositRecord.phase`) drives `isCompleted`.
///
/// Per the skip-5s decision there is no "Cancel transaction" button — an L1
/// transfer can't be aborted once signed; the in-progress state is informational
/// (a gold spinner + remaining-time), resolving to a green "Completed".
///
/// Content only — the host (`ReceiveDetailContentView`) draws the scrim + card.
struct ReceiveDetailSheet: View {
    /// "pending" (gold spinner) | "completed" (green) | "failed" (red).
    let status: String
    /// In-progress remaining-time text, e.g. "3 minutes...". Shown only while pending.
    let statusRemaining: String
    /// Formatted amount, e.g. "$100".
    let amount: String
    /// The connected wallet address funds are received from (display-truncated).
    let fromAddress: String
    let dateText: String
    /// Formatted deposit fee, e.g. "$0.25"; "Free" when the fee is unknown.
    var feeText: String = "Free"
    let estimatedTime: String
    let currency: String
    let networkName: String
    var onClose: () -> Void = {}

    var body: some View {
        VStack(spacing: 16) {
            HStack {
                GlassCircleButton(action: onClose, accessibilityLabel: "Back") {
                    BackArrowShape()
                        .fill(Color.white)
                        .frame(width: 13, height: 11.25)
                }
                Spacer()
            }

            VStack(spacing: 12) {
                LiquidGlassPill(
                    label: "Received",
                    icon: "",
                    customIcon: AnyView(
                        ShareForwardFillIconShape()
                            .fill(Color.white)
                            .frame(width: 12, height: 12)
                            .scaleEffect(x: -1, y: 1)
                    )
                )
                Text(amount)
                    .font(.scaledSen(50, weight: .semibold))
                    .foregroundColor(AppTheme.primaryText)
                    .lineLimit(1)
                    .minimumScaleFactor(0.5)
            }

            if !fromAddress.isEmpty {
                receiveFromCard
            }
            detailsCard
            tokenNetworkCard
        }
        .padding(24)
        .frame(maxWidth: .infinity)
        .overlay(alignment: .top) {
            Capsule()
                .fill(Color.white.opacity(0.3))
                .frame(width: 64, height: 4)
                .padding(.top, 8)
        }
        .colorScheme(.dark)
    }

    private var receiveFromCard: some View {
        HStack(spacing: 8) {
            Text("Receive from")
                .font(.scaledSen(14, weight: .bold))
                .foregroundColor(AppTheme.primaryText)
            Spacer(minLength: 8)
            Text(fromAddress)
                .font(.scaledSen(14, weight: .medium))
                .foregroundColor(AppTheme.primaryText)
                .lineLimit(1)
                .truncationMode(.middle)
        }
        .padding(24)
        .frame(maxWidth: .infinity)
        .background(AppTheme.cardSurface)
        .clipShape(RoundedRectangle(cornerRadius: 16))
        .overlay(
            RoundedRectangle(cornerRadius: 16)
                .strokeBorder(AppTheme.purpleCyanGradient, lineWidth: 1.5)
        )
    }

    private var detailsCard: some View {
        VStack(spacing: 20) {
            row(label: "Date") {
                Text(dateText).font(.scaledSen(14, weight: .semibold)).foregroundColor(AppTheme.primaryText)
            }
            row(label: "Fees") {
                Text(feeText).font(.scaledSen(14, weight: .semibold)).foregroundColor(AppTheme.primaryText)
            }
            row(label: "Estimated time") {
                Text(estimatedTime).font(.scaledSen(14, weight: .semibold)).foregroundColor(AppTheme.primaryText)
            }
            Rectangle().fill(Color.white.opacity(0.1)).frame(height: 1)
            row(label: "Status") { statusTrailing }
        }
        .padding(24)
        .frame(maxWidth: .infinity)
        .background(AppTheme.cardSurface)
        .clipShape(RoundedRectangle(cornerRadius: 16))
        .overlay(
            RoundedRectangle(cornerRadius: 16)
                .strokeBorder(Color.white.opacity(0.1), lineWidth: 1)
        )
    }

    @ViewBuilder
    private var statusTrailing: some View {
        HStack(spacing: 6) {
            switch status {
            case "completed":
                Circle().fill(AppTheme.accentGreen).frame(width: 8, height: 8)
                Text("Completed")
                    .font(.scaledSen(14, weight: .semibold))
                    .foregroundColor(AppTheme.accentGreen)
            case "failed":
                Circle().fill(AppTheme.accentPink).frame(width: 8, height: 8)
                Text("Failed")
                    .font(.scaledSen(14, weight: .semibold))
                    .foregroundColor(AppTheme.accentPink)
            default:
                RotatingSpinnerIcon(size: 8, color: AppTheme.accentGold)
                Text(statusRemaining)
                    .font(.scaledSen(14, weight: .semibold))
                    .foregroundColor(AppTheme.accentGold)
            }
        }
    }

    private var tokenNetworkCard: some View {
        VStack(spacing: 20) {
            row(label: "Token") {
                HStack(spacing: 6) {
                    Image("usdc-logo", bundle: NativeUIBundle.bundle).resizable().scaledToFit().frame(width: 16, height: 16)
                    Text(currency).font(.scaledSen(14, weight: .semibold)).foregroundColor(AppTheme.primaryText)
                }
            }
            row(label: "Network") {
                HStack(spacing: 6) {
                    Image("eth-network-icon", bundle: NativeUIBundle.bundle).resizable().scaledToFit().frame(width: 16, height: 16).clipShape(Circle())
                    Text(networkName).font(.scaledSen(14, weight: .semibold)).foregroundColor(AppTheme.primaryText)
                }
            }
        }
        .padding(24)
        .frame(maxWidth: .infinity)
        .background(AppTheme.cardSurface)
        .clipShape(RoundedRectangle(cornerRadius: 16))
        .overlay(
            RoundedRectangle(cornerRadius: 16)
                .strokeBorder(Color.white.opacity(0.1), lineWidth: 1)
        )
    }

    private func row<Trailing: View>(
        label: String,
        @ViewBuilder trailing: () -> Trailing
    ) -> some View {
        HStack(spacing: 8) {
            Text(label)
                .font(.scaledSen(14))
                .foregroundColor(AppTheme.secondaryText)
            Spacer(minLength: 0)
            trailing()
        }
    }
}

// MARK: - Preview

#Preview("In progress") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        VStack {
            Spacer()
            ReceiveDetailSheet(
                status: "pending",
                statusRemaining: "3 minutes...",
                amount: "$100",
                fromAddress: "0x4a88F2(...)0E3d6A9f",
                dateText: "Today, 14:32",
                estimatedTime: "~15 minutes",
                currency: "USDC",
                networkName: "Ethereum (ERC20)"
            )
            .background(AppTheme.sheetSurface)
            .clipShape(RoundedRectangle(cornerRadius: 24, style: .continuous))
            .padding(.horizontal, 12)
            .padding(.bottom, 12)
        }
    }
    .colorScheme(.dark)
}

#Preview("Completed") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        VStack {
            Spacer()
            ReceiveDetailSheet(
                status: "completed",
                statusRemaining: "",
                amount: "$100",
                fromAddress: "0x4a88F2(...)0E3d6A9f",
                dateText: "Today, 14:32",
                estimatedTime: "~15 minutes",
                currency: "USDC",
                networkName: "Ethereum (ERC20)"
            )
            .background(AppTheme.sheetSurface)
            .clipShape(RoundedRectangle(cornerRadius: 24, style: .continuous))
            .padding(.horizontal, 12)
            .padding(.bottom, 12)
        }
    }
    .colorScheme(.dark)
}
