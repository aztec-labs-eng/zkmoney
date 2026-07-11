import SwiftUI
import UIKit

/// Amount-entry screen for the Receive-from-an-Ethereum-address flow (Figma
/// nodes 7585-11042 / 7585-11092). Header = the connected wallet (name +
/// address + a gradient wallet badge); a Balance/MAX row; an amount selector
/// (a small "Receive" pill over a large signless amount); a Token/Network card;
/// and a bottom bar with a "Send money" CTA + quick-amount chips. Amount entry
/// uses the iOS decimal-pad keyboard (the same `TextField` + `@FocusState`
/// pattern as the L2 `ContactAmountFlow` send screen), so the two amount
/// surfaces read identically.
struct ReceiveEthAmountContentView: View {
    @ObservedObject var viewModel: ReceiveEthAmountViewModel
    var onSendMoney: ((String) -> Void)?
    var onBack: (() -> Void)?

    @State private var amountText: String = ""
    @FocusState private var isAmountFocused: Bool
    @State private var showConfirm: Bool = false

    /// Drop the keyboard and broadcast a resign so it reliably dismisses on a tap
    /// outside the amount input (mirrors `ContactAmountFlowContentView`).
    private func dismissKeyboard() {
        isAmountFocused = false
        UIApplication.shared.sendAction(
            #selector(UIResponder.resignFirstResponder),
            to: nil, from: nil, for: nil
        )
    }

    // MARK: - Derived

    private var amountIsZero: Bool { amountText == "0" || amountText.isEmpty }

    private var amountIsValid: Bool {
        guard let value = Double(amountText.replacingOccurrences(of: ",", with: ".")) else { return false }
        return value > 0
    }

    private var isAwaiting: Bool { viewModel.txStatus == "awaiting_signature" }

    private var walletBalanceAmount: Double? {
        let allowed = CharacterSet(charactersIn: "0123456789.,")
        let sanitized = viewModel.balance.unicodeScalars
            .filter { allowed.contains($0) }
            .map(String.init)
            .joined()
            .replacingOccurrences(of: ",", with: ".")
        guard !sanitized.isEmpty else { return nil }
        return Double(sanitized)
    }

    // MARK: - Deposit fee / net

    private var enteredAmount: Double? {
        Double(amountText.replacingOccurrences(of: ",", with: "."))
    }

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

    private var showsFeeBreakdown: Bool { netReceiveAmount != nil }

    private func formatUsd(_ value: Double) -> String {
        String(format: "$%.2f", value)
    }

    private var confirmFeeText: String? {
        guard let fee = depositFeeValue, netReceiveAmount != nil else { return nil }
        return formatUsd(fee)
    }

    private var confirmNetText: String? {
        guard let net = netReceiveAmount else { return nil }
        return formatUsd(net)
    }

    var body: some View {
        ModalContainerView(isVisible: $viewModel.visible) { _ in
            ZStack(alignment: .top) {
                AuroraBackground()

                ScrollView(.vertical, showsIndicators: false) {
                    VStack(alignment: .leading, spacing: 12) {
                        VStack(spacing: 4) {
                            balanceRow
                            amountSelectorCard
                        }
                        if showsFeeBreakdown {
                            feeBreakdownCard
                        }
                        tokenNetworkCard
                    }
                    .padding(.horizontal, 24)
                    .padding(.top, 100)
                    .padding(.bottom, 12)
                }
                // Dragging the form dismisses the keyboard, matching every other
                // text-entry screen. Tap-outside is scoped to the form (attached
                // before `.safeAreaInset`) so the bottom bar isn't a descendant of
                // the gesture and chip taps aren't eaten.
                .scrollDismissesKeyboardCompat(.immediately)
                .contentShape(Rectangle())
                .onTapGesture { dismissKeyboard() }
                .safeAreaInset(edge: .bottom, spacing: 0) {
                    bottomControls
                }
                .disableScrollViewTouchDelay()

                ScreenNavBar(
                    title: viewModel.walletName.isEmpty ? "Connected wallet" : viewModel.walletName,
                    subtitle: viewModel.walletAddress.isEmpty ? nil : viewModel.walletAddress,
                    onLeading: {
                        isAmountFocused = false
                        onBack?()
                    },
                    trailing: { walletBadge }
                )
                .padding(.horizontal, 16)
                .background(alignment: .top) {
                    AuroraTopBarBackdrop(maskFadeStart: 0.5)
                        .ignoresSafeArea(edges: .top)
                        .allowsHitTesting(false)
                }
            }
        }
        .floatingSheet(isPresented: $showConfirm) {
            ReceiveConfirmSheet(
                fromAddress: viewModel.walletAddress,
                amountText: confirmAmountText,
                currency: viewModel.currency,
                networkName: viewModel.networkName,
                feeText: confirmFeeText,
                netText: confirmNetText,
                onBack: {
                    showConfirm = false
                    // Backed out to keep editing — restore the keyboard.
                    isAmountFocused = true
                },
                onConfirm: confirmSend
            )
        }
        .onChange(of: viewModel.visible) { isVisible in
            if isVisible {
                amountText = ""
                isAmountFocused = true
            } else {
                showConfirm = false
                // Force the keyboard down when the screen leaves (advancing to the
                // detail step, or the whole flow closing). The screens stay mounted
                // in the push/pop stack, so a lingering first responder would
                // otherwise keep the keyboard up over the Receive page.
                dismissKeyboard()
            }
        }
    }

    // MARK: - Header badge (connected-wallet indicator)

    private var walletBadge: some View {
        Image("icon-wallet-line", bundle: NativeUIBundle.bundle)
            .renderingMode(.template)
            .resizable()
            .scaledToFit()
            .frame(width: 20, height: 20)
            .foregroundColor(.white)
            .frame(width: 44, height: 44)
            .background(AppTheme.purpleCyanGradient)
            .clipShape(Circle())
            .accessibilityHidden(true)
    }

    // MARK: - Balance / MAX

    private var balanceRow: some View {
        HStack(spacing: 0) {
            HStack(spacing: 2) {
                Text("Balance:")
                Text(viewModel.balance)
            }
            .font(.scaledSen(12, weight: .medium))
            .foregroundColor(AppTheme.secondaryText)

            Spacer(minLength: 8)

            Button(action: fillMax) {
                Text("MAX")
                    .font(.scaledSen(12, weight: .medium))
                    .foregroundColor(AppTheme.primaryText)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Use maximum balance")
        }
    }

    private func fillMax() {
        guard let bal = walletBalanceAmount, bal > 0 else { return }
        amountText = bal == bal.rounded() ? String(Int(bal)) : String(bal)
        isAmountFocused = true
    }

    // MARK: - Amount selector

    private var amountSelectorCard: some View {
        VStack(spacing: 12) {
            LiquidGlassPill(
                label: "Receive",
                icon: "",
                customIcon: AnyView(
                    ShareForwardFillIconShape()
                        .fill(Color.white)
                        .frame(width: 12, height: 12)
                        .scaleEffect(x: -1, y: 1)
                )
            )

            amountField
        }
        .padding(16)
        .frame(maxWidth: .infinity)
        .background(Color.white.opacity(0.1))
        .clipShape(RoundedRectangle(cornerRadius: 12))
        .shadow(color: .black.opacity(0.05), radius: 22, x: 0, y: 0)
        .contentShape(Rectangle())
        .onTapGesture { isAmountFocused = true }
    }

    /// White "$" + the typed value, with a focused/unfocused overlay (the same
    /// pattern as `ContactAmountFlow`'s amount field) so the value stays painted
    /// at full size whether or not the keyboard is up; digits are muted at zero.
    private var amountField: some View {
        HStack(spacing: 0) {
            Text("$")
                .foregroundColor(AppTheme.primaryText)
            ZStack(alignment: .leading) {
                Text(amountText.isEmpty ? "0" : amountText)
                    .foregroundColor(amountIsZero ? AppTheme.secondaryText : AppTheme.primaryText)
                    .opacity(isAmountFocused ? 0 : 1)

                TextField("0", text: $amountText)
                    .keyboardType(.decimalPad)
                    .multilineTextAlignment(.leading)
                    .focused($isAmountFocused)
                    .fixedSize(horizontal: true, vertical: false)
                    .foregroundColor(AppTheme.primaryText)
                    .opacity(isAmountFocused ? 1 : 0)
            }
        }
        .font(.scaledSen(50, weight: .semibold))
        .tint(AppTheme.purpleAccent)
        .lineLimit(1)
    }

    // MARK: - Token / Network

    private var tokenNetworkCard: some View {
        VStack(spacing: 20) {
            detailRow(label: "Token") {
                HStack(spacing: 6) {
                    Image("usdc-logo", bundle: NativeUIBundle.bundle).resizable().scaledToFit().frame(width: 16, height: 16)
                    Text(viewModel.currency)
                        .font(.scaledSen(14, weight: .semibold))
                        .foregroundColor(AppTheme.primaryText)
                }
            }
            detailRow(label: "Network") {
                HStack(spacing: 6) {
                    Image("eth-network-icon", bundle: NativeUIBundle.bundle).resizable().scaledToFit().frame(width: 16, height: 16).clipShape(Circle())
                    Text(viewModel.networkName)
                        .font(.scaledSen(14, weight: .semibold))
                        .foregroundColor(AppTheme.primaryText)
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

    /// Subordinate fee/net breakdown below the amount selector. The selector keeps
    /// the gross (the amount actually pulled from the connected wallet); this reads
    /// as the deduction that follows it.
    private var feeBreakdownCard: some View {
        VStack(spacing: 20) {
            breakdownRow(label: "Deposit fee", value: formatUsd(depositFeeValue ?? 0))
            breakdownRow(label: "You'll receive", value: formatUsd(netReceiveAmount ?? 0))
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

    private func breakdownRow(label: String, value: String) -> some View {
        HStack(spacing: 8) {
            Text(label)
                .font(.scaledSen(14))
                .foregroundColor(AppTheme.secondaryText)
            Spacer(minLength: 0)
            Text(value)
                .font(.scaledSen(14, weight: .semibold))
                .foregroundColor(AppTheme.primaryText)
        }
    }

    private func detailRow<Trailing: View>(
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

    // MARK: - Bottom controls (CTA + chips)

    private var bottomControls: some View {
        VStack(spacing: 12) {
            PrimaryGradientButton(
                title: isAwaiting ? "Awaiting signature..." : "Send money",
                isLoading: isAwaiting,
                action: openConfirm
            )
            .opacity(amountIsValid && !isAwaiting ? 1.0 : 0.3)
            .disabled(!amountIsValid || isAwaiting)
            .accessibilityIdentifier("receive-send-money-cta")

            // Quick-fill chips are a keyboard companion: they show and collapse
            // with the keyboard. Hide via opacity/height (not an `if`) so a chip
            // tap that races the form's tap-outside gesture isn't cancelled
            // mid-touch.
            AmountChipRow(values: [10, 25, 50, 250], glass: false) { amount in
                amountText = String(amount)
                // Defer the focus by a runloop tick so it survives the
                // tap-outside gesture that can fire alongside the chip tap.
                DispatchQueue.main.async { isAmountFocused = true }
            }
            .opacity(isAmountFocused ? 1 : 0)
            .allowsHitTesting(isAmountFocused)
            .frame(height: isAmountFocused ? nil : 0, alignment: .top)
            .clipped()
        }
        .animation(.easeInOut(duration: 0.2), value: isAmountFocused)
        .padding(.horizontal, 24)
        .padding(.top, 12)
        .padding(.bottom, isAmountFocused ? 16 : 12)
        .frame(maxWidth: .infinity)
        // Swallow taps on the bar's dead space so a near-miss doesn't fall
        // through to the form's tap-outside gesture and yank the keyboard out.
        .contentShape(Rectangle())
        .onTapGesture {}
        // While the keyboard is up the CTA + chips ride a rounded-top panel that
        // rises from the keyboard; when unfocused the panel fades so the CTA
        // floats with no surface behind (mirrors `ContactAmountFlow`).
        .background(alignment: .bottom) {
            TopRoundedRectangle(radius: 24)
                .fill(AppTheme.background)
                .opacity(isAmountFocused ? 1 : 0)
                .animation(.easeInOut(duration: 0.2), value: isAmountFocused)
                .ignoresSafeArea(.container, edges: .bottom)
                .allowsHitTesting(false)
        }
    }

    private var confirmAmountText: String {
        "$\(amountText)"
    }

    private func openConfirm() {
        guard amountIsValid && !isAwaiting else { return }
        // Drop the keyboard so it doesn't sit behind the confirm sheet.
        isAmountFocused = false
        showConfirm = true
    }

    private func confirmSend() {
        // Re-check the guard before firing (mirrors WalletDetail.submitDeposit) so
        // a tap after hand-off has begun can't kick off a second send.
        guard amountIsValid && !isAwaiting else { return }
        showConfirm = false
        // Force focus down before handing off: the flow advances to the detail
        // step and these screens stay mounted, so a lingering first responder
        // would pop the keyboard back up over the Receive page once the sheet and
        // detail close.
        dismissKeyboard()
        onSendMoney?(amountText.replacingOccurrences(of: ",", with: "."))
    }
}

// MARK: - Preview

#Preview("Empty") {
    let vm = ReceiveEthAmountViewModel()
    vm.visible = true
    vm.walletName = "Rainbow"
    vm.walletAddress = "0x4a88F2C9b1E3(...)C7b0E3d6A9f"
    vm.balance = "$200"
    vm.currency = "USDC"
    vm.networkName = "Ethereum (ERC20)"
    return ReceiveEthAmountContentView(viewModel: vm, onSendMoney: { _ in }, onBack: {})
}

#Preview("Amount entered") {
    let vm = ReceiveEthAmountViewModel()
    vm.visible = true
    vm.walletName = "Rainbow"
    vm.walletAddress = "0x4a88F2C9b1E3(...)C7b0E3d6A9f"
    vm.balance = "$200"
    vm.currency = "USDC"
    vm.networkName = "Ethereum (ERC20)"
    let view = ReceiveEthAmountContentView(viewModel: vm, onSendMoney: { _ in }, onBack: {})
    return view
}
