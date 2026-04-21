import SwiftUI

// MARK: - Withdraw Funds Content View
//
// Five-step screen that mirrors SendFundsContact's state machine but for the
// L2→L1 withdraw flow. Steps: amount → confirm → sending → success | failed.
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

    @State private var amountText: String = "0"

    // Synchronous guard against rapid double-tap on Confirm. The `viewModel.step`
    // propagation crosses DispatchQueue.main.async, so relying on `step == "sending"`
    // alone leaves a window where two taps both fire onConfirmTap. This local
    // state flips in the tap handler and resets when the view model leaves
    // "sending" (via viewModel.step onChange below).
    @State private var submitInFlight: Bool = false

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
                        successView
                            .transition(.opacity)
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
            navBar(title: "Withdraw", animateOut: animateOut)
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
                    .font(.system(size: 12))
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
                            .font(.system(size: 11, weight: .semibold))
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
                .font(.system(size: 18, weight: .semibold))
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
        VStack(spacing: 0) {
            navBar(title: "Confirm withdrawal", animateOut: animateOut)
                .padding(.horizontal, 16)

            ScrollView(showsIndicators: false) {
                VStack(spacing: 12) {
                    confirmDetailCard(label: "To") {
                        HStack(spacing: 10) {
                            provenanceBadge
                            VStack(alignment: .leading, spacing: 2) {
                                Text(displayLabel)
                                    .font(.system(size: 16, weight: .semibold))
                                    .foregroundColor(.white)
                                Text(displayRecipient)
                                    .font(.system(size: 12, weight: .regular, design: .monospaced))
                                    .foregroundColor(AppTheme.secondaryText)
                            }
                            Spacer()
                        }
                    }

                    confirmDetailCard(label: "Amount") {
                        Text("\(viewModel.amount) \(viewModel.tokenSymbol)")
                            .font(.system(size: 20, weight: .semibold))
                            .foregroundColor(.white)
                    }

                    confirmDetailCard(label: "Network fee") {
                        HStack(spacing: 6) {
                            Image(systemName: "sparkles")
                                .font(.system(size: 11))
                                .foregroundColor(Color(hex: "#22C55E"))
                            Text("No fee (sponsored)")
                                .font(.system(size: 14, weight: .medium))
                                .foregroundColor(.white)
                        }
                    }

                    if !viewModel.etaText.isEmpty {
                        confirmDetailCard(label: "Estimated time") {
                            Text(viewModel.etaText)
                                .font(.system(size: 14))
                                .foregroundColor(.white)
                        }
                    }

                    irreversibilityCallout

                    if viewModel.step == "sending" && !viewModel.provingStage.isEmpty {
                        provingProgressView
                            .padding(.top, 4)
                    }
                }
                .padding(.horizontal, 24)
                .padding(.vertical, 16)
            }

            confirmButton
                .padding(.horizontal, 24)
                .padding(.bottom, 40)
        }
    }

    private var irreversibilityCallout: some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: "exclamationmark.triangle.fill")
                .font(.system(size: 14))
                .foregroundColor(Color(hex: "#F59E0B"))

            Text("Once you confirm, your L2 balance is burned. Only the L1 delivery step can be retried if it fails.")
                .font(.system(size: 12, weight: .medium))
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
        let isSubmitting = submitInFlight || viewModel.step == "sending"
        return Button(action: {
            // Synchronous same-frame guard: flip the local flag before calling
            // onConfirmTap so a duplicated tap on the next touch event short-
            // circuits before reaching React. The TS hook has its own
            // inFlightRef as a second barrier.
            if submitInFlight || viewModel.step != "confirm" { return }
            submitInFlight = true
            onConfirmTap?()
        }) {
            HStack(spacing: 8) {
                if isSubmitting {
                    ProgressView()
                        .progressViewStyle(CircularProgressViewStyle(tint: .white))
                        .scaleEffect(0.8)
                }
                Text(isSubmitting ? "Submitting…" : "Confirm withdrawal")
                    .font(.system(size: 18, weight: .semibold))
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
        .onChange(of: viewModel.step) { newStep in
            // Release the local guard once the hook has settled into a
            // non-in-flight state. Covers both success and failure paths.
            if newStep != "sending" && newStep != "confirm" {
                submitInFlight = false
            } else if newStep == "confirm" {
                // User navigated back into confirm from a failed attempt —
                // ready to accept a new tap.
                submitInFlight = false
            }
        }
    }

    // MARK: - Proving

    private var provingProgressView: some View {
        HStack(spacing: 10) {
            ProgressView()
                .progressViewStyle(CircularProgressViewStyle(tint: Color(hex: "#6366f1")))
                .scaleEffect(0.7)
            Text(provingStageText)
                .font(.system(size: 13, weight: .medium))
                .foregroundColor(.white.opacity(0.85))
        }
        .padding(.vertical, 10)
        .padding(.horizontal, 14)
        .background(Color(hex: "#1c203d"))
        .overlay(
            RoundedRectangle(cornerRadius: 10)
                .strokeBorder(Color(hex: "#2a2f4f"), lineWidth: 1)
        )
        .clipShape(RoundedRectangle(cornerRadius: 10))
    }

    private var provingStageText: String {
        let elapsed = viewModel.provingElapsed
        switch viewModel.provingStage {
        case "simulating":
            return "Simulating transaction… \(elapsed)s"
        case "witness-generation":
            return "Generating witnesses… \(elapsed)s"
        case "proving":
            return "Generating proof… \(elapsed)s"
        case "mining":
            return "Submitting to network…"
        default:
            return ""
        }
    }

    // MARK: - Success

    private var successView: some View {
        VStack(spacing: 24) {
            Spacer()
            ZStack {
                Circle()
                    .fill(AppTheme.purpleCyanGradient)
                    .frame(width: 80, height: 80)
                Image(systemName: "checkmark")
                    .font(.system(size: 36, weight: .bold))
                    .foregroundColor(.white)
            }

            VStack(spacing: 8) {
                Text("Withdrawal submitted")
                    .font(.system(size: 24, weight: .semibold))
                    .foregroundColor(.white)

                Text("Your L2 tokens have been burned. Finalization on L1 will take \(viewModel.etaText.isEmpty ? "a while" : viewModel.etaText). You can close this screen — we'll keep tracking it in Activity.")
                    .font(.system(size: 14))
                    .foregroundColor(AppTheme.secondaryText)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, 24)
            }

            Spacer()

            Button(action: { onDone?() }) {
                Text("Done")
                    .font(.system(size: 18, weight: .semibold))
                    .foregroundColor(.white)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 16)
                    .background(AppTheme.purpleCyanGradient)
                    .clipShape(Capsule())
            }
            .buttonStyle(ScaleButtonStyle())
            .padding(.horizontal, 24)
            .padding(.bottom, 40)
        }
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
                    .font(.system(size: 24, weight: .semibold))
                    .foregroundColor(.white)

                if !viewModel.errorMessage.isEmpty {
                    Text(viewModel.errorMessage)
                        .font(.system(size: 14))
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
                        .font(.system(size: 18, weight: .semibold))
                        .foregroundColor(.white)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 16)
                        .background(AppTheme.purpleCyanGradient)
                        .clipShape(Capsule())
                }
                .buttonStyle(ScaleButtonStyle())

                Button(action: { onDone?() }) {
                    Text("Close")
                        .font(.system(size: 14, weight: .medium))
                        .foregroundColor(AppTheme.secondaryText)
                }
                .buttonStyle(.plain)
            }
            .padding(.horizontal, 24)
            .padding(.bottom, 40)
        }
    }

    // MARK: - Shared

    private func navBar(title: String, animateOut: @escaping () -> Void) -> some View {
        HStack {
            Button(action: {
                animateOut()
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) {
                    onBack?()
                }
            }) {
                Image(systemName: "chevron.left")
                    .font(.system(size: 18, weight: .semibold))
                    .foregroundColor(.white)
                    .frame(width: 40, height: 40)
                    .background(Color.white.opacity(0.08))
                    .clipShape(Circle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Back")

            Spacer()

            Text(title)
                .font(.system(size: 17, weight: .semibold))
                .foregroundColor(.white)

            Spacer()

            // Spacer to balance the back button width.
            Color.clear.frame(width: 40, height: 40)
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
                .font(.system(size: 12, weight: .medium))
                .foregroundColor(AppTheme.secondaryText)

            content()
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(16)
        .background(Color.white.opacity(0.05))
        .clipShape(RoundedRectangle(cornerRadius: 12))
    }
}
