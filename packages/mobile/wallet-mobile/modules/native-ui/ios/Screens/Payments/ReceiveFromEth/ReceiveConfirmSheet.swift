import SwiftUI

/// "Confirm details" sheet for the Receive-from-an-Ethereum-address flow (Figma
/// node 7585-11142). Presented over the amount screen via `.floatingSheet` when
/// the user taps "Send money".
///
/// "Confirm & Send" hands off to the connected external wallet immediately —
/// there is no 5-second undo window, because an L1 transfer signed in the wallet
/// broadcasts at once and can't be aborted (product decision, 2026-06-18).
///
/// Content only — the host presents it via `.floatingSheet`, which draws the
/// `sheetSurface` card + scrim + swipe-to-dismiss. Hugs its height; draws its own
/// floating drag handle.
struct ReceiveConfirmSheet: View {
    /// The connected wallet address funds are received from (display-truncated).
    let fromAddress: String
    /// Gross amount debited on L1, e.g. "$100.00".
    let amountText: String
    /// Amount that lands on L2 after the protocol fee, e.g. "$99.75".
    let netAmountText: String
    /// Formatted protocol fee, e.g. "$0.25".
    let feeText: String
    let currency: String
    let networkName: String
    var onBack: () -> Void = {}
    var onConfirm: () -> Void = {}

    var body: some View {
        VStack(spacing: 16) {
            header

            VStack(spacing: 16) {
                if !fromAddress.isEmpty {
                    receiveFromCard
                }
                detailsCard
                tokenNetworkCard
            }

            PrimaryGradientButton(title: "Confirm & Send", action: onConfirm)
                .accessibilityIdentifier("receive-confirm-send-cta")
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

    private var header: some View {
        ZStack {
            Text("Confirm details")
                .font(.scaledSen(24, weight: .semibold))
                .tracking(0.3)
                .foregroundStyle(AppTheme.titleTextGradient)

            HStack {
                GlassCircleButton(action: onBack, accessibilityLabel: "Back") {
                    BackArrowShape()
                        .fill(Color.white)
                        .frame(width: 13, height: 11.25)
                }
                Spacer()
            }
        }
        .frame(height: 40)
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
            row("Date", dateText)
            row("Fee", feeText)
            row("Estimated time", "~15 minutes")
            row("Amount", amountText)
            Rectangle().fill(Color.white.opacity(0.1)).frame(height: 1)
            row("You'll receive", netAmountText, emphasized: true)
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

    private var tokenNetworkCard: some View {
        VStack(spacing: 20) {
            HStack(spacing: 8) {
                Text("Token").font(.scaledSen(14)).foregroundColor(AppTheme.secondaryText)
                Spacer(minLength: 0)
                HStack(spacing: 6) {
                    Image("usdc-logo", bundle: NativeUIBundle.bundle).resizable().scaledToFit().frame(width: 16, height: 16)
                    Text(currency).font(.scaledSen(14, weight: .semibold)).foregroundColor(AppTheme.primaryText)
                }
            }
            HStack(spacing: 8) {
                Text("Network").font(.scaledSen(14)).foregroundColor(AppTheme.secondaryText)
                Spacer(minLength: 0)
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

    private func row(_ label: String, _ value: String, emphasized: Bool = false) -> some View {
        HStack(spacing: 8) {
            Text(label)
                .font(.scaledSen(emphasized ? 16 : 14))
                .foregroundColor(AppTheme.secondaryText)
            Spacer(minLength: 0)
            Text(value)
                .font(.scaledSen(emphasized ? 16 : 14, weight: .semibold))
                .foregroundColor(AppTheme.primaryText)
        }
    }

    private var dateText: String {
        let formatter = DateFormatter()
        formatter.dateFormat = "HH:mm"
        return "Today, \(formatter.string(from: Date()))"
    }
}

// MARK: - Preview

#Preview("Confirm details") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        VStack {
            Spacer()
            ReceiveConfirmSheet(
                fromAddress: "0x4a88F2(...)0E3d6A9f",
                amountText: "$100.00",
                netAmountText: "$99.75",
                feeText: "$0.25",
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
