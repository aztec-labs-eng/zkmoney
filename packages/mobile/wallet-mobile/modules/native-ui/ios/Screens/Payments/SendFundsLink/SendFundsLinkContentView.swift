import SwiftUI

#if canImport(Lottie)
import Lottie
import UIKit
#endif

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

    /// True while the "Link ready" celebration is playing over the dimmed form,
    /// before the share-link result is revealed. Set on a fresh `sending →
    /// success` transition and cleared when the success Lottie finishes.
    @State private var celebrating = false
    /// Previous `viewModel.step` value, so we only celebrate on a genuine create
    /// (`sending → success`) and not when the refund flow returns to `success`.
    @State private var previousStep = "amount"

    /// Whether the "Link ready" celebration should be on screen (over the dimmed
    /// form), as opposed to the share-link result.
    ///
    /// This is `celebrating` *plus* a one-render bridge: `.onChange(of: step)`
    /// runs **after** the body that first reads `step == "success"`, so on that
    /// first frame `celebrating` is still false. Without the bridge the base
    /// switch would flash the result screen for one frame before the celebration
    /// starts. On that frame `previousStep` is still `"sending"` (onChange hasn't
    /// run yet), so `(step == "success" && previousStep == "sending")` covers it;
    /// `celebrating` carries the rest of the animation. Both the base case and
    /// the overlay read this, so they can never disagree within a render pass.
    private var showingLinkReady: Bool {
        celebrating || (viewModel.step == "success" && previousStep == "sending")
    }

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

            // Base content. The create form stays mounted as the base layer
            // during proving and the link-ready celebration so both animation
            // sheets float over a *dimmed form* (matching Figma 8208-6529 /
            // 8208-6746); the share-link result then replaces it.
            ZStack {
                switch viewModel.step {
                case "refunding":
                    // Refund proving state with an explicit Cancel button that
                    // fires `onRefundCancel`.
                    refundingView
                        .transition(.opacity)
                case "success":
                    if showingLinkReady {
                        // Keep the form behind the "Link ready" sheet until the
                        // celebration finishes, then reveal the result.
                        amountView
                            .transition(.opacity)
                    } else {
                        successView()
                            .transition(.asymmetric(
                                insertion: .move(edge: .trailing).combined(with: .opacity),
                                removal: .opacity
                            ))
                    }
                default:
                    // `amount` and `sending` both render the create form as the
                    // base; the proving sheet floats over it. (Any legacy
                    // `confirm`/`intro`/`share` value is never set in the
                    // redesign and also falls through to the form.)
                    amountView
                        .transition(.asymmetric(
                            insertion: .move(edge: .leading).combined(with: .opacity),
                            removal: .move(edge: .trailing).combined(with: .opacity)
                        ))
                }
            }

            // Proving sheet over the dimmed form while creating the link.
            if viewModel.step == "sending" {
                PaylinkProvingSheet(
                    elapsed: viewModel.provingElapsed,
                    onCancel: { onBack?() }
                )
                .transition(.opacity)
            }

            // Link-ready celebration over the dimmed form on a fresh create;
            // when its checkmark finishes it auto-advances to the result.
            if showingLinkReady {
                PaylinkLinkReadySheet(onFinished: { celebrating = false })
                    .transition(.opacity)
            }
        }
        .animation(.spring(response: 0.35, dampingFraction: 0.88), value: viewModel.step)
        .animation(.easeInOut(duration: 0.3), value: showingLinkReady)
        .onChange(of: viewModel.step) { newStep in
            // Celebrate only on a genuine create (sending → success); the refund
            // flow also returns to "success" but must not replay the animation.
            if previousStep == "sending" && newStep == "success" {
                celebrating = true
            } else if newStep != "success" {
                celebrating = false
            }
            previousStep = newStep
        }
        .onAppear {
            // A fresh appearance (modal open) never starts mid-celebration. Sync
            // to the current step so a hide *during* the "Link ready" window
            // can't strand `celebrating`/`previousStep` and replay it on reopen.
            // (Fires on first mount too, where step is "amount" → harmless; the
            // genuine celebration happens later while already on screen.)
            celebrating = false
            previousStep = viewModel.step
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

// MARK: - Paylink animation sheets

/// Asset names for the bundled Lottie files (NativeUI.bundle, see NativeUI.podspec).
private enum PaylinkAnimation {
    /// Looping zk-proof generation animation shown while creating the link.
    static let proving = "generating-zk-proof"
    /// One-shot checkmark celebration shown once the link is ready.
    static let success = "transaction-sent"
}

/// Loop behaviour for `PaymentLinkLottieView`, kept Lottie-agnostic so the file
/// compiles in the PreviewApp (which doesn't link Lottie).
enum PaylinkLottieLoop {
    case loop
    case playOnce
}

/// Renders a bundled Lottie animation. In the production NativeUI pod (Lottie
/// linked) this is a live `LottieAnimationView`; in the standalone PreviewApp
/// (no Lottie) it degrades to a static placeholder so the sheet layout still
/// renders in Xcode Previews. `onFinished` fires when a `.playOnce` animation
/// completes.
struct PaymentLinkLottieView: View {
    let name: String
    var loopMode: PaylinkLottieLoop = .loop
    var onFinished: (() -> Void)? = nil

    var body: some View {
        #if canImport(Lottie)
        LottieAnimationRepresentable(name: name, loopMode: loopMode, onFinished: onFinished)
        #else
        // PreviewApp fallback (Lottie not linked): a representative gradient
        // motif. Never ships — the production pod always takes the branch above.
        RoundedRectangle(cornerRadius: 8, style: .continuous)
            .fill(AppTheme.purpleCyanGradient)
            .frame(width: 60, height: 60)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .opacity(0.85)
        #endif
    }
}

#if canImport(Lottie)
/// `UIViewRepresentable` wrapper around `LottieAnimationView`, loading the
/// animation from `NativeUIBundle.bundle`.
private struct LottieAnimationRepresentable: UIViewRepresentable {
    let name: String
    let loopMode: PaylinkLottieLoop
    let onFinished: (() -> Void)?

    func makeUIView(context: Context) -> UIView {
        let container = UIView()
        container.backgroundColor = .clear

        let animationView = LottieAnimationView(name: name, bundle: NativeUIBundle.bundle)
        animationView.contentMode = .scaleAspectFit
        animationView.loopMode = (loopMode == .loop) ? .loop : .playOnce
        animationView.backgroundBehavior = .pauseAndRestore
        animationView.translatesAutoresizingMaskIntoConstraints = false
        container.addSubview(animationView)
        NSLayoutConstraint.activate([
            animationView.leadingAnchor.constraint(equalTo: container.leadingAnchor),
            animationView.trailingAnchor.constraint(equalTo: container.trailingAnchor),
            animationView.topAnchor.constraint(equalTo: container.topAnchor),
            animationView.bottomAnchor.constraint(equalTo: container.bottomAnchor),
        ])

        animationView.play { finished in
            if finished { onFinished?() }
        }
        return container
    }

    func updateUIView(_ uiView: UIView, context: Context) {}
}
#endif

/// Shared chrome for the two paylink proving sheets: a 75%-dim backdrop and a
/// floating bottom sheet with a gradient title, the Lottie card, and an optional
/// footer (the Cancel button for the proving sheet). Matches Figma 8208-6529 /
/// 8208-6746.
struct PaylinkAnimationSheet<Footer: View>: View {
    let title: String
    let animationName: String
    var loopMode: PaylinkLottieLoop = .loop
    var onFinished: (() -> Void)? = nil
    @ViewBuilder var footer: Footer

    var body: some View {
        ZStack(alignment: .bottom) {
            Color(hex: "#030303")
                .opacity(0.75)
                .ignoresSafeArea()

            VStack(spacing: 16) {
                TitleGradientText(
                    text: title,
                    font: .scaledSen(24, weight: .semibold, relativeTo: .title2)
                )
                .frame(height: 40)

                ZStack {
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .fill(Color.white.opacity(0.1))
                    PaymentLinkLottieView(
                        name: animationName,
                        loopMode: loopMode,
                        onFinished: onFinished
                    )
                    .padding(10)
                }
                .frame(width: 160, height: 164)

                footer
            }
            .padding(24)
            .frame(maxWidth: .infinity)
            .overlay(alignment: .top) {
                SheetDragHandle(opacity: 0.3)
                    .padding(.top, 8)
            }
            .background(
                RoundedRectangle(cornerRadius: 24, style: .continuous)
                    .fill(AppTheme.sheetSurface)
            )
            .padding(.horizontal, 24)
            .padding(.bottom, 24)
            .colorScheme(.dark)
            .transition(.move(edge: .bottom))
        }
    }
}

/// "Creating link…" proving sheet: looping zk-proof animation + a gradient
/// Cancel button showing the elapsed proving time (count-up). Cancel aborts the
/// in-flight prove (fires `onCancel` → React `handleBack`).
struct PaylinkProvingSheet: View {
    let elapsed: Int
    var onCancel: () -> Void

    var body: some View {
        PaylinkAnimationSheet(
            title: "Creating link...",
            animationName: PaylinkAnimation.proving,
            loopMode: .loop
        ) {
            Button(action: onCancel) {
                ZStack {
                    Text("Cancel (\(elapsed)s)")
                        .font(.scaledSen(18, weight: .semibold, relativeTo: .headline))
                        .foregroundColor(.white)
                        .frame(maxWidth: .infinity)
                    HStack {
                        ProgressView()
                            .progressViewStyle(CircularProgressViewStyle(tint: .white))
                        Spacer()
                    }
                }
                .padding(.horizontal, 24)
                .padding(.vertical, 16)
                .frame(maxWidth: .infinity)
                .background(Capsule().fill(AppTheme.purpleCyanGradient))
            }
            .buttonStyle(ScaleButtonStyle())
            .accessibilityIdentifier("paylink-cancel-during-sending")
        }
    }
}

/// "Link ready" celebration sheet: one-shot checkmark animation, no button. When
/// the animation finishes it fires `onFinished` to auto-advance to the result.
/// A 3.5s fallback covers the case where the Lottie completion never fires
/// (e.g. a missing asset, or the PreviewApp placeholder).
struct PaylinkLinkReadySheet: View {
    var onFinished: () -> Void

    var body: some View {
        PaylinkAnimationSheet(
            title: "Link ready",
            animationName: PaylinkAnimation.success,
            loopMode: .playOnce,
            onFinished: onFinished
        ) {
            EmptyView()
        }
        .onAppear {
            DispatchQueue.main.asyncAfter(deadline: .now() + 3.5) { onFinished() }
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
    vm.senderName = "Honk"
    vm.senderHandle = "@honktheg00se"
    vm.userAddress = "honktheg00se.zk.money"
    vm.balance = 1234.56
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

#Preview("Proving sheet") {
    ZStack {
        AppTheme.background.ignoresSafeArea()
        PaylinkProvingSheet(elapsed: 5, onCancel: { print("cancel") })
    }
}

#Preview("Link ready sheet") {
    ZStack {
        AppTheme.background.ignoresSafeArea()
        PaylinkLinkReadySheet(onFinished: { print("finished") })
    }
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
