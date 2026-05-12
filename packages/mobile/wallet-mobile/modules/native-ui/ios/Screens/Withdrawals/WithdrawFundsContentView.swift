import SwiftUI

// MARK: - Withdraw Funds Content View
//
// Screen that mirrors SendFundsContact's state machine but for the
// L2→L1 withdraw flow. Steps: amount → confirm → sending → failed.
// The React layer treats success as a transient cleanup state and returns to
// the chat-style transaction history once the withdrawal record is persisted.
// The confirm screen shows a destination row with alias + always-visible hex
// + provenance badge, an amount row, a sponsored-fee line, an ETA, and an
// irreversibility callout. The proving pill reuses the same copy shape as
// SendFundsContact so the existing proving-progress emitter wires in cleanly.

struct WithdrawFundsContentView: View {
    @ObservedObject var viewModel: WithdrawFundsViewModel
    var onBack: (() -> Void)?
    var onAmountEntered: ((String) -> Void)?
    var onConfirmTap: (() -> Void)?
    var onDone: (() -> Void)?
    var onRetry: (() -> Void)?
    /// Smoke-feedback round-1: dedicated Cancel-during-proving callback.
    /// Fires React's `withdrawFlow.cancel()` directly without dismissing
    /// the modal, so the SwiftUI side stays mounted while React drives
    /// the step back to `confirm`.
    var onRequestLocalCancel: (() -> Void)?

    @State private var amountText: String = "0"

    // Smoke-feedback round-2 issue B: dropped the local `@State submitInFlight`.
    // It used to leak across re-opens of the modal (the SwiftUI view stays
    // mounted while only `visible` toggles, so @State persists). Now
    // `isSubmitting` is derived purely from `viewModel.step` — a stale value
    // can't strand the Confirm button on "Submitting…" between runs.
    // Synchronous double-tap protection lives in React's
    // `useWithdrawFlow.submit()` (`inFlightRef` + step guard), which is the
    // load-bearing barrier; the SwiftUI button is one render-tick behind
    // React state but the React-side guard catches the second tap regardless.

    private var amountIsValid: Bool {
        guard let value = Double(amountText.replacingOccurrences(of: ",", with: ".")) else { return false }
        if value <= 0 { return false }
        // Prevent over-withdraw at the UI layer (R7). Real validation happens
        // at submit time too; this is a fast gate for Continue button state.
        if viewModel.balanceRaw > 0 && value > viewModel.balanceRaw { return false }
        return true
    }

    private var displayRecipient: String {
        let a = viewModel.recipientAddress
        guard a.count >= 10 else { return a }
        return "\(a.prefix(6))…\(a.suffix(4))"
    }

    private var displayLabel: String {
        let alias = viewModel.recipientAlias.trimmingCharacters(in: .whitespaces)
        return alias.isEmpty ? displayRecipient : alias
    }

    var body: some View {
        ModalContainerView(isVisible: $viewModel.visible) { animateOut in
            VStack(spacing: 0) {
                ZStack {
                    switch viewModel.step {
                    case "confirm", "sending":
                        confirmView(animateOut: animateOut)
                            .transition(.asymmetric(
                                insertion: .move(edge: .trailing).combined(with: .opacity),
                                removal: .move(edge: .leading).combined(with: .opacity)
                            ))
                    case "success":
                        EmptyView()
                    case "failed":
                        failedView
                            .transition(.opacity)
                    default:
                        amountView(animateOut: animateOut)
                            .transition(.asymmetric(
                                insertion: .move(edge: .leading).combined(with: .opacity),
                                removal: .move(edge: .trailing).combined(with: .opacity)
                            ))
                    }
                }
                .animation(.spring(response: 0.35, dampingFraction: 0.88), value: viewModel.step)
            }
        }
        .onChange(of: viewModel.step) { newStep in
            if newStep == "amount" {
                amountText = "0"
            } else if newStep == "confirm" && !viewModel.amount.isEmpty {
                amountText = viewModel.amount
            }
        }
    }

    // MARK: - Amount

    private func amountView(animateOut: @escaping () -> Void) -> some View {
        VStack(spacing: 0) {
            ScreenNavBar(title: "Withdraw", onLeading: dismissBack(animateOut: animateOut))
                .padding(.horizontal, 16)

            Spacer().frame(height: 16)

            recipientHeader
                .padding(.horizontal, 24)
                .padding(.bottom, 16)

            amountCard
                .padding(.horizontal, 24)

            Spacer()

            continueButton
                .padding(.horizontal, 24)
                .padding(.bottom, 12)

            NumpadView(amountText: $amountText)
                .padding(.horizontal, 24)
                .padding(.bottom, 24)
        }
    }

    private var recipientHeader: some View {
        VStack(spacing: 4) {
            HStack(spacing: 8) {
                provenanceBadge
                Text(displayLabel)
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundColor(.white)
                    .lineLimit(1)
            }
            if !viewModel.recipientAlias.isEmpty {
                Text(displayRecipient)
                    .font(.system(size: 12, weight: .regular, design: .monospaced))
                    .foregroundColor(AppTheme.secondaryText)
            }
        }
        .frame(maxWidth: .infinity)
    }

    private var amountCard: some View {
        VStack(spacing: 8) {
            Text("\(formatDisplayAmount(amountText)) \(viewModel.tokenSymbol)")
                .font(.system(size: 48, weight: .semibold))
                .foregroundColor(.white)
                .lineLimit(1)
                .minimumScaleFactor(0.5)

            HStack(spacing: 8) {
                Text("Balance: \(viewModel.balanceDisplay)")
                    .font(.appCaption)
                    .foregroundColor(AppTheme.secondaryText)

                if viewModel.balanceRaw > 0 {
                    Button(action: {
                        // Set amount to full balance. Trim trailing zeros for display.
                        let raw = viewModel.balanceRaw
                        if raw == floor(raw) {
                            amountText = String(Int(raw))
                        } else {
                            amountText = String(format: "%g", raw)
                        }
                    }) {
                        Text("Max")
                            .font(.appMicro)
                            .foregroundColor(.white)
                            .padding(.horizontal, 8)
                            .padding(.vertical, 2)
                            .background(Capsule().fill(Color.white.opacity(0.15)))
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Use full balance")
                }
            }
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 24)
        .background(
            LinearGradient(
                colors: [AppTheme.cardGradientStart.opacity(0.15), AppTheme.cardGradientEnd.opacity(0.15)],
                startPoint: .leading,
                endPoint: .trailing
            )
        )
        .clipShape(RoundedRectangle(cornerRadius: 20))
    }

    private var continueButton: some View {
        Button(action: {
            guard amountIsValid else { return }
            onAmountEntered?(amountText)
        }) {
            Text("Continue")
                .font(.appSectionHead)
                .foregroundColor(.white)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 16)
                .background(amountIsValid ? AppTheme.purpleCyanGradient : LinearGradient(
                    colors: [Color.white.opacity(0.12), Color.white.opacity(0.12)],
                    startPoint: .leading, endPoint: .trailing
                ))
                .clipShape(Capsule())
        }
        .disabled(!amountIsValid)
        .opacity(amountIsValid ? 1.0 : 0.5)
        .buttonStyle(ScaleButtonStyle())
    }

    // MARK: - Confirm

    private func confirmView(animateOut: @escaping () -> Void) -> some View {
        ZStack {
            completedFormBackground(animateOut: animateOut)
                .opacity(0.28)

            Color.black
                .opacity(0.72)
                .ignoresSafeArea()

            VStack {
                Spacer()
                withdrawConfirmationSheet(animateOut: animateOut)
            }
            .ignoresSafeArea(edges: .bottom)
        }
    }

    private func completedFormBackground(animateOut: @escaping () -> Void) -> some View {
        ZStack {
            AuroraBackground()

            VStack(spacing: 0) {
                ScreenNavBar(
                    title: "Onchain Withdraw",
                    onLeading: dismissBack(animateOut: animateOut),
                    trailing: {
                        GlassCircleButton(action: {}, accessibilityLabel: "Help") {
                            Image(systemName: "questionmark.circle")
                                .font(.system(size: 17, weight: .semibold))
                                .foregroundColor(AppTheme.cyanAccent)
                        }
                    }
                )
                .padding(.horizontal, 16)

                VStack(spacing: 24) {
                    readonlyField(label: "Network", value: "Ethereum(ERC20)", trailingSystemName: "lock.fill")
                    readonlyAddressField
                    readonlyAmountField
                }
                .padding(.horizontal, 24)
                .padding(.top, 44)

                Spacer()

                VStack(spacing: 24) {
                    Divider().background(Color.white.opacity(0.14))
                    VStack(spacing: 8) {
                        confirmationDetailRow(label: "Estimated time", value: etaDisplay)
                        confirmationDetailRow(label: "Fees", value: "0 \(viewModel.tokenSymbol)")
                    }
                }
                .padding(.horizontal, 24)
                .padding(.bottom, 104)
            }
        }
    }

    private var readonlyAddressField: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("Address")
                .font(.appBody)
                .foregroundColor(AppTheme.secondaryText)

            HStack {
                highlightedAddress(viewModel.recipientAddress, size: 14)
                Spacer()
                ScanIconShape()
                    .fill(AppTheme.primaryText)
                    .frame(width: 18, height: 18)
            }
            .withdrawReadonlyChrome()
        }
    }

    private var readonlyAmountField: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text("Amount")
                    .font(.appBody)
                    .foregroundColor(AppTheme.secondaryText)
                Spacer()
                Text("Balance: \(viewModel.balanceDisplay)")
                    .font(.appBody)
                    .foregroundColor(AppTheme.secondaryText)
            }

            HStack {
                Text(viewModel.amount)
                    .font(.appCardTitleMedium)
                    .foregroundColor(AppTheme.primaryText)
                Spacer()
                Text("Max")
                    .font(.appCardTitleMedium)
                    .foregroundColor(AppTheme.primaryText)
            }
            .withdrawReadonlyChrome(isFocused: true)
        }
    }

    private func readonlyField(
        label: String,
        value: String,
        trailingSystemName: String
    ) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(label)
                .font(.appBody)
                .foregroundColor(AppTheme.secondaryText)
            HStack {
                Text(value)
                    .font(.appCardTitleMedium)
                    .foregroundColor(AppTheme.primaryText)
                Spacer()
                Image(systemName: trailingSystemName)
                    .font(.appBody)
                    .foregroundColor(AppTheme.secondaryText)
            }
            .withdrawReadonlyChrome()
        }
    }

    private func withdrawConfirmationSheet(animateOut: @escaping () -> Void) -> some View {
        VStack(spacing: 32) {
            // U2 cancel-refactor: the X (close) button drives the cancel
            // surface during the `sending` step. `dismissBack` fires
            // `onBack`, which the TS layer routes through `handleWithdrawBack`
            // — during `sending`, that calls `withdrawFlow.cancel()` which
            // calls `wallet.requestLocalCancel` (abort, not park). On
            // `aborted-local`, the modal returns to `confirm` immediately
            // with state intact while BB native drains out-of-band.
            ConfirmationSheetHeader(title: "Withdraw confirmation") {
                dismissBack(animateOut: animateOut)()
            }

            VStack(spacing: 24) {
                VStack(alignment: .leading, spacing: 8) {
                    ConfirmationSheetSectionLabel("From")
                    ConfirmationSheetPartyCard(
                        name: viewModel.currentUserName,
                        handle: viewModel.currentUserHandle,
                        trailingText: "-\(currencyAmount)"
                    ) {
                        currentUserAvatar
                    }

                    ConfirmationSheetSectionLabel("To")
                    ConfirmationSheetPartyCard(
                        name: displayLabel.isEmpty ? "External Wallet" : displayLabel,
                        handle: compactAddress(viewModel.recipientAddress),
                        trailingText: "+\(currencyAmount)",
                        trailingSubtitle: viewModel.tokenSymbol,
                        showsTrailingTokenIcon: true
                    ) {
                        WalletFallbackIcon()
                            .frame(width: 44, height: 44)
                    }
                }

                Divider().background(Color.white.opacity(0.14))

                VStack(spacing: 8) {
                    ConfirmationSheetDetailRow(label: "Estimated time", value: etaDisplay)
                    ConfirmationSheetDetailRow(label: "Fees", value: "0 \(viewModel.tokenSymbol)")
                }

                confirmButton

                // Smoke-feedback round-1: explicit Cancel affordance during
                // sending. Fires `onRequestLocalCancel` directly (NOT
                // `dismissBack`) so the modal stays mounted while React's
                // `withdrawFlow.cancel()` aborts the prove and returns the
                // step to `confirm` with inputs intact. The previous wiring
                // called `dismissBack` which animated the modal out and
                // dropped the user back to home.
                //
                // Visibility no longer gates on `provingStage` (the prop is
                // removed). Cancel is reachable for the entire `sending`
                // window from Confirm tap through txHash resolution.
                //
                // 2026-05-12 fix: always render the button (mirror the
                // Confirm-button pattern at line 530) instead of inserting
                // it conditionally. The ancestor
                // `.animation(.spring, value: viewModel.step)` was animating
                // the button's INSERTION over ~350-700ms, and SwiftUI's hit
                // testing during the layout-in-flux window dropped the
                // user's first 1-4 taps before the button settled.
                // `.allowsHitTesting` and `.disabled` decouple tap
                // availability from the opacity transition — taps register
                // the moment `step` flips to "sending", before any fade-in
                // animation. `.frame(maxHeight:)` + `.clipped()` collapse
                // the layout slot so non-sending screens don't show an
                // empty placeholder.
                Button(action: {
                    if viewModel.step != "sending" { return }
                    onRequestLocalCancel?()
                }) {
                    Text("Cancel")
                        .font(.appBodyMedium)
                        .foregroundColor(.white)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 14)
                        .background(
                            Capsule().stroke(Color.white.opacity(0.4), lineWidth: 1)
                        )
                }
                .buttonStyle(ScaleButtonStyle())
                .opacity(viewModel.step == "sending" ? 1.0 : 0.0)
                .disabled(viewModel.step != "sending")
                .allowsHitTesting(viewModel.step == "sending")
                .frame(height: viewModel.step == "sending" ? nil : 0)
                .clipped()
                // Opt this button out of the ancestor's
                // `.animation(.spring, value: viewModel.step)` so the
                // frame collapse / expand is INSTANT — otherwise the
                // height animation 0 → intrinsic during the
                // `confirm → sending` transition would reintroduce the
                // tap-drop window the rest of this fix was meant to close.
                .animation(nil, value: viewModel.step)
                .accessibilityIdentifier("withdraw-cancel-during-sending")
            }
        }
        .padding(.horizontal, 24)
        .padding(.top, 48)
        .padding(.bottom, 48)
        .frame(maxWidth: .infinity)
        .background(AppTheme.background)
        .clipShape(TopRoundedRectangle(radius: 24))
        .shadow(color: .black.opacity(0.3), radius: 20, x: 0, y: -8)
    }

    private var currentUserAvatar: some View {
        ZStack {
            Circle()
                .strokeBorder(Color.white, lineWidth: 1.7)
                .frame(width: 44, height: 44)
            Circle()
                .fill(AppTheme.purpleCyanGradient)
                .frame(width: 40, height: 40)
            Text(String(viewModel.currentUserName.prefix(1)).uppercased())
                .font(.appCardTitle)
                .foregroundColor(.white)
        }
    }

    private var currencyAmount: String {
        guard let value = Double(viewModel.amount), value.isFinite else {
            return "$\(viewModel.amount)"
        }
        return "$\(value.formatted(.number.precision(.fractionLength(2))))"
    }

    private var etaDisplay: String {
        viewModel.etaText.isEmpty ? "~15 minutes" : viewModel.etaText
    }

    private func confirmationDetailRow(label: String, value: String) -> some View {
        HStack {
            Text(label)
                .font(.appBody)
                .foregroundColor(AppTheme.secondaryText)
            Spacer()
            Text(value)
                .font(.appBodyMedium)
                .foregroundColor(.white)
        }
        .padding(.vertical, 4)
    }

    private var irreversibilityCallout: some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: "exclamationmark.triangle.fill")
                .font(.appBody)
                .foregroundColor(Color(hex: "#F59E0B"))

            Text("Once you confirm, your L2 balance is burned. Only the L1 delivery step can be retried if it fails.")
                .font(.appCaptionMedium)
                .foregroundColor(Color.white.opacity(0.85))
                .lineLimit(nil)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(hex: "#F59E0B").opacity(0.10))
        .overlay(
            RoundedRectangle(cornerRadius: 12)
                .strokeBorder(Color(hex: "#F59E0B").opacity(0.35), lineWidth: 1)
        )
        .clipShape(RoundedRectangle(cornerRadius: 12))
        .accessibilityLabel(
            "Warning: once confirmed, your L2 balance is burned. Only the L1 delivery step can be retried if it fails."
        )
    }

    private var confirmButton: some View {
        let isSubmitting = viewModel.step == "sending"
        return Button(action: {
            // Synchronous same-frame guard: only fire onConfirmTap when in
            // confirm state. The React-side `useWithdrawFlow.submit` has its
            // own `inFlightRef` + step early-return that catches double-taps
            // that slip through SwiftUI's render lag.
            if viewModel.step != "confirm" { return }
            onConfirmTap?()
        }) {
            HStack(spacing: 8) {
                if isSubmitting {
                    ProgressView()
                        .progressViewStyle(CircularProgressViewStyle(tint: .white))
                        .scaleEffect(0.8)
                }
                Text(isSubmitting ? "Submitting…" : "Confirm withdrawal")
                    .font(.appSectionHead)
                    .foregroundColor(.white)
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 16)
            .background(
                Group {
                    if isSubmitting {
                        Color.white.opacity(0.1)
                    } else {
                        AppTheme.purpleCyanGradient
                    }
                }
            )
            .clipShape(Capsule())
        }
        .disabled(isSubmitting)
        .opacity(isSubmitting ? 0.6 : 1.0)
        .buttonStyle(ScaleButtonStyle())
    }

    // MARK: - Failed

    private var failedView: some View {
        VStack(spacing: 24) {
            Spacer()
            ZStack {
                Circle()
                    .fill(Color(hex: "#EF4444"))
                    .frame(width: 80, height: 80)
                Image(systemName: "xmark")
                    .font(.system(size: 36, weight: .bold))
                    .foregroundColor(.white)
            }

            VStack(spacing: 8) {
                Text("Withdrawal failed")
                    .font(.appTitleMedium)
                    .foregroundColor(.white)

                if !viewModel.errorMessage.isEmpty {
                    Text(viewModel.errorMessage)
                        .font(.appBody)
                        .foregroundColor(AppTheme.secondaryText)
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.horizontal, 24)
                }
            }

            Spacer()

            VStack(spacing: 10) {
                Button(action: { onRetry?() }) {
                    Text("Try again")
                        .font(.appSectionHead)
                        .foregroundColor(.white)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 16)
                        .background(AppTheme.purpleCyanGradient)
                        .clipShape(Capsule())
                }
                .buttonStyle(ScaleButtonStyle())

                Button(action: { onDone?() }) {
                    Text("Close")
                        .font(.appBodyMedium)
                        .foregroundColor(AppTheme.secondaryText)
                }
                .buttonStyle(.plain)
            }
            .padding(.horizontal, 24)
            .padding(.bottom, 40)
        }
    }

    // MARK: - Shared

    private func dismissBack(animateOut: @escaping () -> Void) -> () -> Void {
        return {
            animateOut()
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) {
                onBack?()
            }
        }
    }

    private var provenanceBadge: some View {
        let isDeposit = viewModel.recipientProvenance == "deposit-attested"
        return HStack(spacing: 3) {
            Image(systemName: isDeposit ? "checkmark.seal.fill" : "pin.fill")
                .font(.system(size: 9, weight: .semibold))
                .foregroundColor(isDeposit ? Color(hex: "#22C55E") : Color(hex: "#F59E0B"))
            Text(isDeposit ? "Linked" : "Saved")
                .font(.system(size: 9, weight: .semibold))
                .foregroundColor(.white.opacity(0.9))
        }
        .padding(.horizontal, 6)
        .padding(.vertical, 3)
        .background(Capsule().fill(Color.white.opacity(0.10)))
        .accessibilityLabel(
            isDeposit
                ? "Linked wallet — previously proven by deposit"
                : "Saved recipient — address you entered manually"
        )
    }

    private func confirmDetailCard<Content: View>(
        label: String,
        @ViewBuilder content: () -> Content
    ) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(label)
                .font(.appCaptionMedium)
                .foregroundColor(AppTheme.secondaryText)

            content()
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(16)
        .cardContainer()
    }
}

private extension View {
    func withdrawReadonlyChrome(isFocused: Bool = false) -> some View {
        self
            .padding(.horizontal, 12)
            .padding(.vertical, 16)
            .frame(maxWidth: .infinity)
            .background(AppTheme.primaryText.opacity(0.05))
            .overlay(
                RoundedRectangle(cornerRadius: 12)
                    .strokeBorder(
                        isFocused ? AppTheme.secondaryText : AppTheme.secondaryText.opacity(0.15),
                        lineWidth: 1
                    )
            )
            .clipShape(RoundedRectangle(cornerRadius: 12))
    }
}

// MARK: - Preview

#Preview("Amount Step") {
    let vm = WithdrawFundsViewModel()
    vm.visible = true
    vm.step = "amount"
    vm.recipientAddress = "0x1234567890abcdef1234567890abcdef12345678"
    vm.recipientAlias = "Trezor"
    vm.recipientProvenance = "deposit-attested"
    vm.balanceDisplay = "500.00 USDC"
    vm.balanceRaw = 500
    vm.tokenSymbol = "USDC"
    vm.etaText = "~15 minutes"
    vm.currentUserName = "Honk"
    vm.currentUserHandle = "@honktheg00se"
    return ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        WithdrawFundsContentView(
            viewModel: vm,
            onBack: { print("back") },
            onAmountEntered: { amt in print("amount_\(amt)") },
            onConfirmTap: { print("confirm") },
            onDone: { print("done") },
            onRetry: { print("retry") }
        )
    }
}

#Preview("Confirm Step") {
    let vm = WithdrawFundsViewModel()
    vm.visible = true
    vm.step = "confirm"
    vm.recipientAddress = "0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef"
    vm.recipientAlias = "Cold Storage"
    vm.recipientProvenance = "saved-recipient"
    vm.amount = "25"
    vm.balanceDisplay = "500.00 USDC"
    vm.balanceRaw = 500
    vm.tokenSymbol = "USDC"
    vm.etaText = "~15 minutes"
    vm.currentUserName = "Honk"
    vm.currentUserHandle = "@honktheg00se"
    return ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        WithdrawFundsContentView(
            viewModel: vm,
            onBack: { print("back") },
            onAmountEntered: { _ in },
            onConfirmTap: { print("confirm") },
            onDone: { print("done") },
            onRetry: { print("retry") }
        )
    }
}

#Preview("Failed Step") {
    let vm = WithdrawFundsViewModel()
    vm.visible = true
    vm.step = "failed"
    vm.recipientAddress = "0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef"
    vm.recipientAlias = "Cold Storage"
    vm.amount = "25"
    vm.errorMessage = "Network error: unable to reach the relayer. Please try again."
    vm.tokenSymbol = "USDC"
    return ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        WithdrawFundsContentView(
            viewModel: vm,
            onBack: { print("back") },
            onAmountEntered: { _ in },
            onConfirmTap: {},
            onDone: { print("done") },
            onRetry: { print("retry") }
        )
    }
}
