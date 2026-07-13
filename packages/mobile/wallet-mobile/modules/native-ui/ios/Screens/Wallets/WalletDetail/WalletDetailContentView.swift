import SwiftUI

struct WalletDetailContentView: View {
    @ObservedObject var viewModel: WalletDetailViewModel
    var onAddFundsTap: ((String) -> Void)?
    var onAmountChipTap: ((String) -> Void)?
    var onBack: (() -> Void)?

    @State private var amountText: String = "0"
    @State private var showDepositConfirmation: Bool = false

    private var amountIsValid: Bool {
        guard let value = Double(amountText.replacingOccurrences(of: ",", with: ".")) else { return false }
        return value > 0
    }

    private var enteredAmount: Double? {
        Double(amountText.replacingOccurrences(of: ",", with: "."))
    }

    private var walletBalanceAmount: Double? {
        let allowedCharacters = CharacterSet(charactersIn: "0123456789.,")
        let sanitized = viewModel.balance
            .unicodeScalars
            .filter { allowedCharacters.contains($0) }
            .map(String.init)
            .joined()
            .replacingOccurrences(of: ",", with: ".")

        guard !sanitized.isEmpty else { return nil }
        return Double(sanitized)
    }

    private var hasInsufficientBalance: Bool {
        guard amountIsValid,
              !viewModel.balanceLoading,
              let amount = enteredAmount,
              let balance = walletBalanceAmount
        else { return false }
        return balance < amount
    }

    private var isAwaiting: Bool {
        viewModel.txStatus == "awaiting_signature"
    }

    private var displayAmount: String {
        formatDisplayAmount(amountText)
    }

    private var receiveDisplayAmount: String {
        hasInsufficientBalance ? "0.00" : displayAmount
    }

    private var recipientAmountColor: Color {
        amountIsValid && !hasInsufficientBalance ? AppTheme.accentGreen : AppTheme.primaryText
    }

    private var confirmationAmountText: String {
        guard let value = enteredAmount else { return "$0.00" }
        let formatter = NumberFormatter()
        formatter.numberStyle = .currency
        formatter.currencySymbol = "$"
        formatter.minimumFractionDigits = 2
        formatter.maximumFractionDigits = 2
        return formatter.string(from: NSNumber(value: value)) ?? "$0.00"
    }

    // MARK: - Deposit fee / net

    /// The flat fee as a number, once React has read it on-chain. `nil` while
    /// unknown so the breakdown stays hidden rather than showing a fake $0.
    private var depositFeeValue: Double? {
        guard viewModel.feeReady else { return nil }
        return Double(viewModel.depositFee.replacingOccurrences(of: ",", with: "."))
    }

    /// Net credited to the L2 balance = gross − fee, once both are known and the
    /// gross clears the fee. `nil` (breakdown hidden) for empty/partial input or
    /// an amount at/below the fee (that case is blocked downstream anyway).
    private var netReceiveAmount: Double? {
        guard let amount = enteredAmount, let fee = depositFeeValue, amount > fee else { return nil }
        return amount - fee
    }

    private var showsFeeBreakdown: Bool {
        !hasInsufficientBalance && netReceiveAmount != nil
    }

    private func formatUsd(_ value: Double) -> String {
        String(format: "$%.2f", value)
    }

    private var confirmationFeeText: String? {
        guard let fee = depositFeeValue, netReceiveAmount != nil else { return nil }
        return formatUsd(fee)
    }

    private var confirmationNetText: String? {
        guard let net = netReceiveAmount else { return nil }
        return formatUsd(net)
    }

    var body: some View {
        ModalContainerView(isVisible: $viewModel.visible) { animateOut in
            ZStack(alignment: .top) {
                ScrollView(.vertical, showsIndicators: false) {
                    VStack(spacing: 12) {
                        amountCards

                        if showsFeeBreakdown {
                            feeBreakdownCard
                        }

                        if hasInsufficientBalance {
                            insufficientBalanceCard
                        }
                    }
                        .padding(.horizontal, 24)
                        .padding(.top, 100)
                        .padding(.bottom, 12)
                }
                .safeAreaInset(edge: .bottom, spacing: 0) {
                    bottomControls
                }

                ScreenNavBar(
                    title: "Onchain Transfer",
                    onLeading: dismissBack(animateOut: animateOut),
                    trailing: {
                        helpButton
                    }
                )
                .padding(.horizontal, 16)
                .background(alignment: .top) {
                    ModalTopBarBackdrop(maskFadeStart: 0.5)
                        .ignoresSafeArea(edges: .top)
                        .allowsHitTesting(false)
                }
            }
        }
        .floatingSheet(isPresented: $showDepositConfirmation) {
            DepositConfirmationSheet(
                fromPerson: fromPerson,
                toPerson: toPerson,
                amountText: confirmationAmountText,
                currency: viewModel.currency,
                feeText: confirmationFeeText,
                netText: confirmationNetText,
                onClose: { showDepositConfirmation = false },
                onConfirm: submitDeposit
            )
        }
        .onChange(of: viewModel.visible) { isVisible in
            if isVisible {
                amountText = "0"
            } else {
                showDepositConfirmation = false
            }
        }
    }

    // MARK: - Navigation

    private var helpButton: some View {
        Button(action: {}) {
            Image(systemName: "questionmark.circle")
                .font(.appCardTitle)
                .foregroundColor(.white)
                .frame(width: 40, height: 40)
                .background(
                    LinearGradient(
                        colors: [
                            AppTheme.purpleAccent.opacity(0.15),
                            AppTheme.cyanAccent.opacity(0.15),
                        ],
                        startPoint: .leading,
                        endPoint: .trailing
                    )
                )
                .clipShape(Circle())
        }
        .buttonStyle(ScaleButtonStyle())
        .accessibilityLabel("Deposit help")
    }

    private func dismissBack(animateOut: @escaping () -> Void) -> () -> Void {
        return {
            showDepositConfirmation = false
            animateOut()
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) {
                onBack?()
            }
        }
    }

    // MARK: - Amount Cards

    private var amountCards: some View {
        VStack(spacing: 4) {
            TransferAmountCard(
                roleLabel: "From:",
                person: fromPerson,
                balanceText: viewModel.balance,
                balanceLoading: viewModel.balanceLoading,
                showsBalanceTokenIcon: true,
                amountColor: hasInsufficientBalance ? AppTheme.accentPink : AppTheme.primaryText,
                amountCaption: hasInsufficientBalance ? "Not enough funds" : nil,
                cornerStyle: .roundedTop,
                amount: {
                    Text("-\(displayAmount)")
                }
            )

            TransferAmountCard(
                roleLabel: "To:",
                person: toPerson,
                balanceText: "$0",
                amountColor: recipientAmountColor,
                cornerStyle: .roundedBottom,
                amount: {
                    Text("+\(receiveDisplayAmount)")
                }
            )
        }
    }

    /// Subordinate fee/net breakdown below the From/To cards. The cards keep the
    /// gross (the amount actually transferred to the deposit address); this reads
    /// as the deduction that follows it.
    private var feeBreakdownCard: some View {
        VStack(spacing: 4) {
            ConfirmationSheetDetailRow(label: "Deposit fee", value: formatUsd(depositFeeValue ?? 0))
            ConfirmationSheetDetailRow(label: "You'll receive", value: formatUsd(netReceiveAmount ?? 0))
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 8)
        .frame(maxWidth: .infinity)
        .background(Color.white.opacity(0.05))
        .overlay(
            RoundedRectangle(cornerRadius: 12)
                .strokeBorder(Color.white.opacity(0.1), lineWidth: 1)
        )
        .clipShape(RoundedRectangle(cornerRadius: 12))
    }

    private var insufficientBalanceCard: some View {
        HStack(alignment: .top, spacing: 8) {
            Image(systemName: "exclamationmark.triangle.fill")
                .font(.appBodySemibold)
                .foregroundColor(AppTheme.accentPink)
                .padding(.top, 2)

            VStack(alignment: .leading, spacing: 8) {
                Text("You don't have enough balance. Go back and select another wallet, or add funds to your \(fromPerson.name) wallet first to continue.")
                    .font(.appBodyMedium)
                    .foregroundColor(AppTheme.accentPink)
                    .lineSpacing(2)
                    .fixedSize(horizontal: false, vertical: true)

                VStack(alignment: .leading, spacing: 2) {
                    instructionRow(number: 1) {
                        HStack(spacing: 0) {
                            Text("Buy/Deposit ")
                                .font(.appCaption)
                            Text(viewModel.currency)
                                .font(.appCaptionMedium)
                        }
                    }

                    instructionRow(number: 2) {
                        HStack(spacing: 0) {
                            Text("Select ")
                                .font(.appCaption)
                            Text("Ethereum")
                                .font(.appCaptionMedium)
                            Text(" chain")
                                .font(.appCaption)
                        }
                    }

                    instructionRow(number: 3) {
                        Text("Go back to zk.money and add funds")
                            .font(.appCaption)
                    }
                }
                .foregroundColor(AppTheme.accentPink)
            }
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(AppTheme.accentPink.opacity(0.1))
        .overlay(
            RoundedRectangle(cornerRadius: 8, style: .continuous)
                .stroke(AppTheme.accentPink.opacity(0.1), lineWidth: 1)
        )
        .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
    }

    private func instructionRow<Content: View>(
        number: Int,
        @ViewBuilder content: () -> Content
    ) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 4) {
            Text("\(number).")
                .font(.appCaption)
            content()
        }
        .lineLimit(nil)
    }

    private var fromPerson: TransferAmountPerson {
        TransferAmountPerson(
            name: viewModel.walletName.isEmpty ? "Wallet" : viewModel.walletName,
            handle: viewModel.walletAddress.isEmpty ? "Connected wallet" : viewModel.walletAddress,
            imageUrl: viewModel.walletImageUrl,
            avatarColors: [AppTheme.purpleAccent, AppTheme.cyanAccent]
        )
    }

    private var toPerson: TransferAmountPerson {
        TransferAmountPerson(
            name: viewModel.recipientName.isEmpty ? "You" : viewModel.recipientName,
            handle: viewModel.recipientHandle,
            avatarColors: [AppTheme.cyanAccent, AppTheme.purpleAccent]
        )
    }

    // MARK: - Bottom Controls

    private var bottomControls: some View {
        VStack(spacing: 12) {
            PrimaryGradientButton(
                title: isAwaiting ? "Awaiting signature..." : "Deposit funds",
                isLoading: isAwaiting,
                action: openDepositConfirmation
            )
            .opacity(amountIsValid && !isAwaiting && !hasInsufficientBalance ? 1.0 : 0.3)
            .disabled(!amountIsValid || isAwaiting || hasInsufficientBalance)
            .accessibilityIdentifier("deposit-funds-cta")

            AmountChipRow(values: [10, 25, 50, 250]) { amount in
                amountText = String(amount)
                onAmountChipTap?(String(amount))
            }

            NumpadView(amountText: $amountText)
                .padding(.top, 2)
        }
        .padding(.horizontal, 24)
        .padding(.top, 24)
        .padding(.bottom, 24)
        .background(
            UnevenTopRoundedRectangle(cornerRadius: 27)
                .fill(AppTheme.surfaceDark.opacity(0.96))
                .ignoresSafeArea(edges: .bottom)
        )
    }

    private func openDepositConfirmation() {
        guard amountIsValid && !isAwaiting && !hasInsufficientBalance else { return }
        showDepositConfirmation = true
    }

    private func submitDeposit() {
        guard amountIsValid && !isAwaiting && !hasInsufficientBalance else { return }
        showDepositConfirmation = false
        let normalized = amountText.replacingOccurrences(of: ",", with: ".")
        onAddFundsTap?(normalized)
    }
}

private struct DepositConfirmationSheet: View {
    let fromPerson: TransferAmountPerson
    let toPerson: TransferAmountPerson
    let amountText: String
    let currency: String
    /// Formatted fee + net, present only when the gross clears a known fee.
    var feeText: String? = nil
    var netText: String? = nil
    var onClose: () -> Void = {}
    var onConfirm: () -> Void = {}

    var body: some View {
        VStack(spacing: 32) {
            ConfirmationSheetHeader(title: "Deposit confirmation", onClose: onClose)

            VStack(alignment: .leading, spacing: 24) {
                fromToBlock
                Divider().background(AppTheme.divider)
                detailsBlock
            }

            PrimaryGradientButton(title: "Confirm deposit", action: onConfirm)
                .accessibilityIdentifier("deposit-confirm-cta")
        }
        .padding(.horizontal, 24)
        .padding(.vertical, 48)
        .colorScheme(.dark)
        // Floating drag handle — the `.floatingSheet` presenter draws none of its
        // own, so add the shared SheetSurface handle (64×4, opacity 0.3) as a top
        // overlay (non-intrusive: it doesn't shift the content layout).
        .overlay(alignment: .top) {
            SheetDragHandle(opacity: 0.3)
                .padding(.top, 8)
        }
    }

    private var fromToBlock: some View {
        VStack(alignment: .leading, spacing: 8) {
            ConfirmationSheetSectionLabel("From")
            ConfirmationSheetPartyCard(
                name: fromPerson.name,
                handle: fromPerson.handle,
                trailingText: "-\(amountText)",
                nameBadge: "Linked",
                trailingSubtitle: currency,
                showsTrailingTokenIcon: true
            ) {
                DepositWalletAvatar(person: fromPerson)
            }

            ConfirmationSheetSectionLabel("To")
            ConfirmationSheetPartyCard(
                name: toPerson.name,
                handle: toPerson.handle,
                trailingText: "+\(amountText)",
                trailingColor: AppTheme.accentGreen
            ) {
                GradientInitialAvatar(
                    name: toPerson.name,
                    colors: toPerson.avatarColors,
                    size: 44,
                    ringed: true
                )
            }
        }
    }

    private var detailsBlock: some View {
        VStack(spacing: 8) {
            ConfirmationSheetDetailRow(label: "Estimated time", value: "~5 minutes")
            if let feeText, let netText {
                ConfirmationSheetDetailRow(label: "Deposit fee", value: feeText)
                ConfirmationSheetDetailRow(label: "You'll receive", value: netText)
            } else {
                ConfirmationSheetDetailRow(label: "Fees", value: "0 \(currency)")
            }
        }
        .frame(maxWidth: .infinity)
    }
}

private struct DepositWalletAvatar: View {
    let person: TransferAmountPerson

    var body: some View {
        if let url = person.imageUrl, let imageURL = URL(string: url) {
            AsyncImage(url: imageURL) { phase in
                switch phase {
                case .success(let image):
                    image
                        .resizable()
                        .aspectRatio(contentMode: .fill)
                default:
                    fallbackAvatar
                }
            }
            .frame(width: 44, height: 44)
            .clipShape(Circle())
        } else {
            fallbackAvatar
        }
    }

    private var fallbackAvatar: some View {
        GradientInitialAvatar(
            name: person.name,
            colors: person.avatarColors,
            size: 44
        )
    }
}

private struct UnevenTopRoundedRectangle: Shape {
    let cornerRadius: CGFloat

    func path(in rect: CGRect) -> Path {
        var path = Path()
        let radius = min(cornerRadius, rect.width / 2, rect.height / 2)

        path.move(to: CGPoint(x: rect.minX, y: rect.maxY))
        path.addLine(to: CGPoint(x: rect.minX, y: rect.minY + radius))
        path.addQuadCurve(
            to: CGPoint(x: rect.minX + radius, y: rect.minY),
            control: CGPoint(x: rect.minX, y: rect.minY)
        )
        path.addLine(to: CGPoint(x: rect.maxX - radius, y: rect.minY))
        path.addQuadCurve(
            to: CGPoint(x: rect.maxX, y: rect.minY + radius),
            control: CGPoint(x: rect.maxX, y: rect.minY)
        )
        path.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY))
        path.closeSubpath()
        return path
    }
}

// MARK: - Preview

#Preview("Default") {
    let vm = WalletDetailViewModel()
    vm.visible = true
    vm.walletName = "Rainbow"
    vm.walletAddress = "0x1234…abcd"
    vm.recipientName = "You"
    vm.recipientHandle = "@honktheg00se"
    vm.balance = "$1,234.56"
    vm.balanceLoading = false
    vm.currency = "BOLD"
    vm.txStatus = "idle"
    return ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        WalletDetailContentView(
            viewModel: vm,
            onAddFundsTap: { amt in print("add_\(amt)") },
            onAmountChipTap: { amt in print("chip_\(amt)") },
            onBack: { print("back") }
        )
    }
}

#Preview("Awaiting Signature") {
    let vm = WalletDetailViewModel()
    vm.visible = true
    vm.walletName = "MetaMask"
    vm.walletAddress = "0xdead…beef"
    vm.recipientName = "You"
    vm.recipientHandle = "@honktheg00se"
    vm.balance = "$500.00"
    vm.balanceLoading = false
    vm.currency = "BOLD"
    vm.txStatus = "awaiting_signature"
    return ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        WalletDetailContentView(
            viewModel: vm,
            onAddFundsTap: { amt in print("add_\(amt)") },
            onAmountChipTap: { amt in print("chip_\(amt)") },
            onBack: { print("back") }
        )
    }
}
