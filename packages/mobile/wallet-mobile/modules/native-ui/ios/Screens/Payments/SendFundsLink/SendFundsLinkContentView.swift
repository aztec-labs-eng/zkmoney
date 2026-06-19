import SwiftUI

// MARK: - Send Funds Link Content View

/// Routing shell for the redesigned "Send money via link" escrow paylink flow.
/// Switches between the create form (`PaymentLinkAmountView`), the proving
/// states (`sending` / `refunding`), and the result (`PaymentLinkSuccessStep`)
/// over a shared `AuroraBackground`. The previous amount → confirm-sheet →
/// success round-trip was dropped in the redesign: "Create link" on the form
/// fires `onSendTap` directly (the React layer flips to `sending`).
struct SendFundsLinkContentView: View {
    @ObservedObject var viewModel: SendFundsLinkViewModel
    var onBack: (() -> Void)?
    /// (amount, note, expirationDays, protectionEnabled, validationType, validationValue)
    var onSendTap: ((String, String, Int, Bool, String, String) -> Void)?
    var onCopyLink: (() -> Void)?
    var onShareLink: (() -> Void)?
    var onCancelPaylink: (() -> Void)?
    var onRefundCancel: (() -> Void)?
    var onDone: (() -> Void)?

    private let purpleCyanGradient = AppTheme.purpleCyanGradient

    var body: some View {
        // Pattern matching `NewPaymentContentView` / `ContactsView` /
        // `ClaimPaylinkContentView` — gate on `viewModel.visible` with no
        // `ModalContainerView` wrapper so the screen uses the same
        // `AuroraBackground` as the rest of the app.
        if !viewModel.visible { return AnyView(EmptyView()) }
        return AnyView(body_)
    }

    private var body_: some View {
        ZStack(alignment: .top) {
            AuroraBackground()

            ZStack {
                switch viewModel.step {
                case "sending":
                    sendingView
                        .transition(.opacity)
                case "refunding":
                    // Refund proving state with an explicit Cancel button that
                    // fires `onRefundCancel`. Mirrors `sendingView` with refund
                    // copy.
                    refundingView
                        .transition(.opacity)
                case "success":
                    successView()
                        .transition(.asymmetric(
                            insertion: .move(edge: .trailing).combined(with: .opacity),
                            removal: .opacity
                        ))
                default:
                    // `amount` (and any legacy `confirm`/`intro`/`share` value,
                    // which are never set in the redesign) → the create form.
                    amountView
                        .transition(.asymmetric(
                            insertion: .move(edge: .leading).combined(with: .opacity),
                            removal: .move(edge: .trailing).combined(with: .opacity)
                        ))
                }
            }
            .animation(.spring(response: 0.35, dampingFraction: 0.88), value: viewModel.step)
        }
    }

    // MARK: - Amount Step (create form)

    private var amountView: some View {
        ZStack(alignment: .bottom) {
            PaymentLinkAmountView(
                senderName: viewModel.senderName,
                senderHandle: viewModel.senderHandle,
                userAddress: viewModel.userAddress,
                balance: viewModel.balance,
                onBack: { onBack?() },
                onHelp: {},
                onCreateLink: { amount, note, days, protectionEnabled, validationType, validationValue in
                    onSendTap?(amount, note, days, protectionEnabled, validationType, validationValue)
                }
            )

            if !viewModel.errorMessage.isEmpty {
                Text(viewModel.errorMessage)
                    .font(.appBodySmall)
                    .foregroundColor(Color(hex: "#FF6B6B"))
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 24)
                    .padding(.bottom, 96)
            }
        }
        .onChange(of: viewModel.errorMessage) { newValue in
            if !newValue.isEmpty {
                DispatchQueue.main.asyncAfter(deadline: .now() + 4) {
                    if viewModel.errorMessage == newValue {
                        viewModel.errorMessage = ""
                    }
                }
            }
        }
    }

    // MARK: - Success Step (result)

    @ViewBuilder
    private func successView() -> some View {
        if let detail = viewModel.successDetail {
            PaymentLinkSuccessStep(
                detail: detail,
                onDone: { onDone?() },
                onCopyLink: { onCopyLink?() },
                onShareLink: { onShareLink?() },
                onCancelReclaim: { onCancelPaylink?() }
            )
        } else {
            // Defensive placeholder while TS populates successDetail. The bridge
            // sets it before step = "success", so this is a frame or two at most.
            Color.clear
        }
    }

    // MARK: - Sending Step (Proving)

    private var sendingView: some View {
        VStack(spacing: 0) {
            HStack {
                Spacer()
                Text("Send money via link")
                    .font(.appSectionHead)
                    .foregroundColor(.white)
                    .tracking(0.3)
                Spacer()
            }
            .padding(.vertical, 13)
            .padding(.horizontal, 16)

            Spacer()

            VStack(spacing: 24) {
                ZStack {
                    Circle()
                        .fill(purpleCyanGradient)
                        .frame(width: 80, height: 80)

                    ProgressView()
                        .progressViewStyle(CircularProgressViewStyle(tint: .white))
                        .scaleEffect(1.2)
                }

                VStack(spacing: 8) {
                    Text("Creating payment link...")
                        .font(.system(size: 22, weight: .bold))
                        .foregroundColor(.white)

                    if !viewModel.provingStage.isEmpty {
                        Text(provingStageText)
                            .font(.appBodyMedium)
                            .foregroundColor(AppTheme.secondaryText)
                    }
                }

                // Explicit Cancel affordance during the proving stage. Fires
                // `onBack`, which the React layer's `handleBack` routes through
                // `wallet.requestLocalCancel` (abort, not park). On
                // `aborted-local`, React returns the modal to `amount`
                // immediately with inputs preserved while BB drains out-of-band.
                Button(action: { onBack?() }) {
                    Text("Cancel")
                        .font(.appBodyMedium)
                        .foregroundColor(.white)
                        .padding(.horizontal, 24)
                        .padding(.vertical, 10)
                        .background(
                            Capsule().stroke(Color.white.opacity(0.4), lineWidth: 1)
                        )
                }
                .buttonStyle(ScaleButtonStyle())
                .accessibilityIdentifier("paylink-cancel-during-sending")
                .padding(.top, 8)
            }

            Spacer()
        }
    }

    // MARK: - Refunding Step (Proving)

    private var refundingView: some View {
        VStack(spacing: 0) {
            HStack {
                Spacer()
                Text("Cancel payment link")
                    .font(.appSectionHead)
                    .foregroundColor(.white)
                    .tracking(0.3)
                Spacer()
            }
            .padding(.vertical, 13)
            .padding(.horizontal, 16)

            Spacer()

            VStack(spacing: 24) {
                ZStack {
                    Circle()
                        .fill(purpleCyanGradient)
                        .frame(width: 80, height: 80)

                    ProgressView()
                        .progressViewStyle(CircularProgressViewStyle(tint: .white))
                        .scaleEffect(1.2)
                }

                VStack(spacing: 8) {
                    Text("Processing refund…")
                        .font(.system(size: 22, weight: .bold))
                        .foregroundColor(.white)

                    if !viewModel.provingStage.isEmpty {
                        Text(provingStageText)
                            .font(.appBodyMedium)
                            .foregroundColor(AppTheme.secondaryText)
                    }
                }

                // Explicit Cancel affordance during the refund proving window.
                // Fires `onRefundCancel`, routed through the second
                // `useInFlowCancel` mount (kind: "paylink-refund").
                Button(action: { onRefundCancel?() }) {
                    Text("Cancel")
                        .font(.appBodyMedium)
                        .foregroundColor(.white)
                        .padding(.horizontal, 24)
                        .padding(.vertical, 10)
                        .background(
                            Capsule().stroke(Color.white.opacity(0.4), lineWidth: 1)
                        )
                }
                .buttonStyle(ScaleButtonStyle())
                .accessibilityIdentifier("paylink-cancel-during-refunding")
                .padding(.top, 8)
            }

            Spacer()
        }
    }

    private var provingStageText: String {
        let elapsed = viewModel.provingElapsed
        switch viewModel.provingStage {
        case "simulating":
            return "Simulating transaction... \(elapsed)s"
        case "witgen":
            return "Generating witnesses... \(elapsed)s"
        case "proving":
            return "Generating proof... \(elapsed)s"
        case "mining":
            return "Submitting to network..."
        default:
            return ""
        }
    }
}

// MARK: - Preview

#Preview("Amount Step") {
    let vm = SendFundsLinkViewModel()
    vm.visible = true
    vm.step = "amount"
    vm.senderName = "Honk"
    vm.senderHandle = "@honktheg00se"
    vm.userAddress = "honktheg00se.zk.money"
    vm.balance = 1234.56
    return SendFundsLinkContentView(
        viewModel: vm,
        onBack: { print("back") },
        onSendTap: { amount, note, days, prot, kind, val in
            print("send \(amount) \(note) \(days) \(prot) \(kind) \(val)")
        },
        onCopyLink: { print("copy") },
        onShareLink: { print("share") },
        onCancelPaylink: { print("cancel") },
        onRefundCancel: { print("refund-cancel") },
        onDone: { print("done") }
    )
}

#Preview("Sending Step") {
    let vm = SendFundsLinkViewModel()
    vm.visible = true
    vm.step = "sending"
    vm.amount = "25"
    vm.provingStage = "proving"
    vm.provingElapsed = 8
    return SendFundsLinkContentView(
        viewModel: vm,
        onBack: { print("back") },
        onSendTap: { _, _, _, _, _, _ in },
        onCopyLink: {},
        onShareLink: {},
        onCancelPaylink: {},
        onRefundCancel: {},
        onDone: {}
    )
}

#Preview("Success Step") {
    let vm = SendFundsLinkViewModel()
    vm.visible = true
    vm.step = "success"
    vm.senderName = "Honk"
    vm.senderHandle = "@honktheg00se"
    vm.successDetail = PaylinkSuccessDetail(
        claimURL: "claim.zk.money/TqJhPA29zWKU5",
        claimURLSuffix: "(...)",
        claimMethod: "Email address",
        claimableBy: "maria@zkpassport.id",
        amountFormatted: "$25.00",
        note: "Pizza dinner",
        counterparty: "@honktheg00se",
        createdOn: "25-02-2026 20:54:26",
        expiryDuration: "7 days",
        expirationStatus: "Expires in 7 days"
    )
    return SendFundsLinkContentView(
        viewModel: vm,
        onBack: {},
        onSendTap: { _, _, _, _, _, _ in },
        onCopyLink: { print("copy") },
        onShareLink: { print("share") },
        onCancelPaylink: { print("cancel") },
        onRefundCancel: {},
        onDone: { print("done") }
    )
}
