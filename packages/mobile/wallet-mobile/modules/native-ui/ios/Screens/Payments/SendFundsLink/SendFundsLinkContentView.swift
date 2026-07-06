import SwiftUI
import Combine

#if canImport(Lottie)
import Lottie
import UIKit
#endif

// MARK: - Send Funds Link Content View

/// Routing shell for the redesigned "Send money via link" escrow paylink flow.
/// Switches between the create form (`PaymentLinkAmountView`), the proving
/// states (`sending` / `refunding`), and the result (`PaymentLinkSuccessStep`)
/// over a shared `AuroraBackground`. "Create link" on the form fires
/// `onCreateLink`; React flips to `confirm` and this shell presents
/// `PaymentLinkConfirmSheet`, whose "Create & copy" fires `onSendTap` (React
/// then flips to `sending`).
struct SendFundsLinkContentView: View {
    @ObservedObject var viewModel: SendFundsLinkViewModel
    var onBack: (() -> Void)?
    /// (amount, note, expirationDays, protectionEnabled, validationType, validationValue)
    var onSendTap: ((String, String, Int, Bool, String, String) -> Void)?
    var onCopyLink: (() -> Void)?
    var onShareLink: (() -> Void)?
    var onCancelPaylink: (() -> Void)?
    var onRefundCancel: (() -> Void)?
    var onConfirmRefund: (() -> Void)?
    var onDone: (() -> Void)?
    // React owns the amount→confirm step. The "Create link" tap fires
    // `onCreateLink` carrying the draft (analogue of SEND's `onAmountEntered`)
    // so React stores it, arms the speculative create, and pushes `step =
    // "confirm"` back down as a Prop. A confirm-sheet swipe/X dismiss fires
    // `onCancelConfirm` (analogue of SEND's `onCancelConfirm`) so React tears
    // the speculative run down (or routes a confirmed-window dismiss to the
    // post-confirm cancel) and owns the return to `amount`. `onCreateLink`
    // carries the same draft payload as `onSendTap`. Optional (implicit nil)
    // so previews omit them.
    /// (amount, note, expirationDays, protectionEnabled, validationType, validationValue)
    var onCreateLink: ((String, String, Int, Bool, String, String) -> Void)?
    var onCancelConfirm: (() -> Void)?

    /// True while the "Link ready" celebration is playing over the dimmed form,
    /// before the share-link result is revealed. Set on a fresh `sending →
    /// success` transition and cleared when the success Lottie finishes.
    @State private var celebrating = false
    /// Previous `viewModel.step` value, so we only celebrate on a genuine create
    /// (`sending → success`) and not when the refund flow returns to `success`.
    @State private var previousStep = "amount"

    /// Gates the share-link **result** (`PaymentLinkSuccessStep`). Defaults to
    /// hidden and is flipped on ONLY when the result should actually display:
    /// after the "Link ready" celebration finishes, or immediately on a
    /// return-to-`success` that isn't a fresh create (e.g. a refund cancel). It
    /// is an explicit latch rather than a derived value so the result can never
    /// "leak" for a frame at the instant `step` becomes `"success"` (the cause
    /// of the flash-then-reappear): `.onChange(of: step)` runs *after* the body
    /// that first sees `step == "success"`, but because this stays `false`
    /// across that frame the base shows the form, not the result.
    @State private var resultReady = false

    /// Whether the base layer should be the share-link **result** (vs the create
    /// form). True once the celebration has revealed the result, and during the
    /// `refunding` step (the result sits behind the refund sheet). Kept as one
    /// boolean so the base is a single `if/else` — `amount → sending →
    /// celebration` all stay on the `else` (form) branch with stable identity,
    /// so the form never transitions and only the one form→result swap animates.
    private var showResult: Bool {
        (viewModel.step == "success" && resultReady) || viewModel.step == "refunding"
    }

    var body: some View {
        // Pattern matching `NewPaymentContentView` / `ContactsView` /
        // `ClaimPaylinkContentView` — gate on `viewModel.visible` with no
        // `ModalContainerView` wrapper so the screen uses the same
        // `AuroraBackground` as the rest of the app.
        if !viewModel.visible { return AnyView(EmptyView()) }
        return AnyView(body_)
    }

    /// True when the refund flow was entered from history via the shared
    /// `RefundFlowProvider` overlay (vs the in-create "Cancel link" path,
    /// which has a `successDetail` result to sit behind its proving sheet).
    /// History-driven steps render only the floating sheets over the dim —
    /// no Aurora base — so the screen the user was on shows through, matching
    /// the create flow's dim-over-content look.
    private var isHistoryRefund: Bool {
        viewModel.step == "refund-confirm"
            || (viewModel.step == "refunding" && viewModel.successDetail == nil)
    }

    private var body_: some View {
        ZStack(alignment: .top) {
            if !isHistoryRefund {
                AuroraBackground()

                // Base content. The create form is the base for amount / sending /
                // the link-ready celebration (each animation sheet floats over the
                // *dimmed form*, matching Figma 8208-6529 / 8208-6746); the
                // share-link result is the base once revealed and behind the refund
                // sheet. A single if/else (not a per-step switch) keeps the form's
                // identity across amount→sending→celebration so it never transitions
                // — only the one form→result swap does, and that's done instantly
                // (see the celebration's onFinished) so the form is never exposed as
                // the "Link ready" dim lifts.
                ZStack {
                    if showResult {
                        successView()
                            .transition(.opacity)
                    } else {
                        amountView
                            .transition(.opacity)
                    }
                }
            }

            // From-history refund confirmation — floating card over the dim,
            // same chrome as the proving sheets. Close/dim-tap routes to
            // `onBack` (the provider's `cancelConfirm`); Confirm dispatches.
            if viewModel.step == "refund-confirm" {
                RefundConfirmSheet(
                    amount: viewModel.amount,
                    onClose: { onBack?() },
                    onConfirm: { onConfirmRefund?() }
                )
                .transition(.opacity)
            }

            // Proving sheet over the dimmed form while creating the link.
            if viewModel.step == "sending" {
                PaylinkProvingSheet(
                    paused: viewModel.signing,
                    onCancel: { onBack?() }
                )
                .transition(.opacity)
            }

            // Refund proving sheet over the dimmed result while cancelling the
            // link — same chrome/animation as create, fires `onRefundCancel`
            // (routed through the second `useInFlowCancel` mount).
            if viewModel.step == "refunding" {
                PaylinkProvingSheet(
                    title: "Cancelling link...",
                    paused: viewModel.signing,
                    cancelAccessibilityId: "paylink-cancel-during-refunding",
                    onCancel: { onRefundCancel?() }
                )
                .transition(.opacity)
            }

            // Link-ready celebration over the dimmed form on a fresh create;
            // when its checkmark finishes it auto-advances to the result.
            if celebrating {
                PaylinkLinkReadySheet(onFinished: {
                    // Place the result FIRST, with no animation, so it's fully
                    // opaque underneath the still-present celebration. Then, on
                    // the next runloop tick, fade the celebration out over it —
                    // the form is never exposed as the dim lifts (this was the
                    // flash). `resultReady` is intentionally NOT animated (no
                    // `.animation(value:)` for it) so the swap is instant.
                    resultReady = true
                    DispatchQueue.main.async {
                        withAnimation(.easeInOut(duration: 0.3)) { celebrating = false }
                    }
                })
                .transition(.opacity)
            }
        }
        .animation(.spring(response: 0.35, dampingFraction: 0.88), value: viewModel.step)
        .onChange(of: viewModel.step) { newStep in
            switch newStep {
            case "success":
                if previousStep == "sending" {
                    // Fresh create: play the celebration and keep the result
                    // hidden (resultReady stays false) until the checkmark
                    // finishes. The result swap is instant; only the sheet fades.
                    withAnimation(.easeInOut(duration: 0.3)) { celebrating = true }
                    resultReady = false
                } else {
                    // Returning to success (e.g. after a refund cancel): show
                    // the result straight away, no celebration replay.
                    celebrating = false
                    resultReady = true
                }
            case "refunding":
                // The `refunding` case renders the result behind its own sheet;
                // keep `resultReady` so returning to success can't flash the form.
                celebrating = false
            default:
                // amount / sending: neither result nor celebration on screen.
                celebrating = false
                resultReady = false
            }
            previousStep = newStep
        }
        .onAppear {
            // A fresh appearance (modal open) never starts mid-celebration. Sync
            // to the current step so a hide *during* the "Link ready" window
            // can't strand `celebrating`/`previousStep` and replay it on reopen.
            // `resultReady` follows the step: only an open that lands directly on
            // `success` should show the result immediately; a normal open (step
            // `amount`) keeps it hidden until a celebration completes.
            celebrating = false
            resultReady = viewModel.step == "success"
            previousStep = viewModel.step
        }
        // Confirm step: React owns the amount→confirm transition, pushing
        // `step = "confirm"` after `onCreateLink` arms the speculative create.
        // The confirm sheet layers over the amount form; a swipe-down dismissal
        // fires `onCancelConfirm` so React tears the speculative run down.
        .sheet(isPresented: confirmBinding) {
            confirmView()
        }
    }

    /// Drives the system `.sheet()` for the confirm step. `get` reads the
    /// React-pushed `step` Prop (React owns the amount→confirm transition).
    /// The setter fires `onCancelConfirm` on a swipe-down dismissal so React
    /// tears the speculative run down and returns to `amount`; the guard scopes
    /// it to the confirm step so the React-driven `step = "sending"` transition
    /// (which also flips `get` to false) is not treated as a cancel.
    private var confirmBinding: Binding<Bool> {
        Binding(
            get: { viewModel.step == "confirm" },
            set: { newValue in
                if !newValue && viewModel.step == "confirm" {
                    onCancelConfirm?()
                }
            }
        )
    }

    /// Echo a draft's numeric amount back to the plain string the create path
    /// expects (drops a trailing `.0` for whole dollars). The RN confirm
    /// handler re-uses the amount captured on `onCreateLink`, so this is a
    /// best-effort echo, not the authoritative create input.
    private func formatDraftAmount(_ amount: Double) -> String {
        amount == amount.rounded() ? String(Int(amount)) : String(amount)
    }

    // MARK: - Confirm Step

    @ViewBuilder
    private func confirmView() -> some View {
        if let draft = viewModel.pendingDraft {
            PaymentLinkConfirmSheet(
                draft: draft,
                onClose: {
                    onCancelConfirm?()
                },
                onCreateAndCopy: {
                    onSendTap?(
                        formatDraftAmount(draft.amount),
                        draft.note,
                        draft.expiration.days,
                        draft.isProtected,
                        draft.bindingType.bridgeString,
                        draft.bindingValue
                    )
                }
            )
        } else {
            // Defensive: should never happen — `pendingDraft` is populated
            // before React pushes `step = "confirm"`. Render nothing; React
            // owns the step, so no native self-write back to `amount`.
            Color.clear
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
                showTestExpiryOption: viewModel.showTestExpiryOption,
                onBack: { onBack?() },
                onHelp: {},
                onCreateLink: { amount, note, days, protectionEnabled, validationType, validationValue in
                    // Path B: build the draft the confirm sheet renders from,
                    // stash it, then hand the amount→confirm transition to React
                    // — it stores the draft, arms the speculative create, and
                    // pushes `step = "confirm"` back down via the Prop.
                    viewModel.pendingDraft = PaymentLinkDraft(
                        amount: Double(amount) ?? 0,
                        note: note,
                        senderName: viewModel.senderName,
                        senderHandle: viewModel.senderHandle,
                        isProtected: protectionEnabled,
                        bindingType: PaymentBindingType(bridgeString: validationType),
                        bindingValue: validationValue,
                        expiration: PaymentLinkExpiration(days: days)
                    )
                    onCreateLink?(amount, note, days, protectionEnabled, validationType, validationValue)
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

/// The exact Figma loading glyph (Remix `loader-4-line`, a 270° open ring),
/// spun continuously to read as a spinner. Replaces the system `ProgressView`
/// so the Cancel pill matches the design (Figma 8208-6529). White via template
/// tint; the rotation is keyed on `spinning` so the countdown's per-second
/// re-renders don't restart or cancel the animation. Module-internal (not
/// `private`) so the claim flow's inline "Accept" spinner reuses the same glyph.
struct PaylinkSpinner: View {
    var size: CGFloat = 20
    @State private var spinning = false

    var body: some View {
        Image("icon-loader-4-line", bundle: NativeUIBundle.bundle)
            .resizable()
            .renderingMode(.template)
            .foregroundColor(.white)
            .frame(width: size, height: size)
            .rotationEffect(.degrees(spinning ? 360 : 0))
            .animation(.linear(duration: 0.9).repeatForever(autoreverses: false), value: spinning)
            .onAppear { spinning = true }
    }
}

/// Shared chrome for the two paylink proving sheets: a 75%-dim backdrop and a
/// floating bottom sheet with a gradient title, the Lottie card, and an optional
/// footer (the Cancel button for the proving sheet). Matches Figma 8208-6529 /
/// 8208-6746.
struct PaylinkAnimationSheet<Footer: View>: View {
    let title: String
    let animationName: String
    var loopMode: PaylinkLottieLoop = .loop
    var onFinished: (() -> Void)? = nil
    /// When the Lottie already bakes in its own rounded `white@10%` card and is
    /// canvas-trimmed to it (both the proving and the success animations now do),
    /// it fills the frame on its own — so we drop our redundant card + inset to
    /// avoid a double card and the large transparent margin. Off by default for
    /// any future animation that doesn't fill its own canvas and still needs our
    /// card behind it.
    var contentFillsFrame: Bool = false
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
                    if !contentFillsFrame {
                        RoundedRectangle(cornerRadius: 12, style: .continuous)
                            .fill(Color.white.opacity(0.1))
                    }
                    PaymentLinkLottieView(
                        name: animationName,
                        loopMode: loopMode,
                        onFinished: onFinished
                    )
                    .padding(contentFillsFrame ? 0 : 10)
                }
                .frame(width: 160, height: 164)
                .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))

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

/// Proving sheet shared by link **creation** ("Creating link…") and **refund**
/// ("Cancelling link…"): the looping zk-proof animation + a gradient Cancel
/// button showing the elapsed proving time (count-up). Cancel fires `onCancel`
/// — for create that's the React `handleBack` abort; for refund the second
/// `useInFlowCancel` mount (`kind: "paylink-refund"`).
struct PaylinkProvingSheet: View {
    var title: String = "Creating link..."
    /// Freezes the countdown while a native passkey/WebAuthn modal is up — the
    /// manual signature is user-paced and shouldn't count against the estimate.
    var paused: Bool = false
    var cancelAccessibilityId: String = "paylink-cancel-during-sending"
    var onCancel: () -> Void

    /// Seconds left in the fixed proving estimate (~how long a prove takes).
    /// Counts down to 0, then the label drops the parenthetical and just reads
    /// "Cancel" (proving is taking longer than estimated). `@State` so it
    /// survives parent re-renders; a fresh sheet (new proving) starts at 40.
    @State private var remaining = 40
    /// Held in `@State` so the publisher is created once and the 1s cadence
    /// isn't reset by re-renders (an inline `Timer.publish` would restart the
    /// interval on every render).
    @State private var timer = Timer.publish(every: 1, on: .main, in: .common).autoconnect()

    var body: some View {
        PaylinkAnimationSheet(
            title: title,
            animationName: PaylinkAnimation.proving,
            loopMode: .loop,
            contentFillsFrame: true
        ) {
            Button(action: onCancel) {
                ZStack {
                    Text(remaining > 0 ? "Cancel (\(remaining)s)" : "Cancel")
                        .font(.scaledSen(18, weight: .semibold, relativeTo: .headline))
                        .foregroundColor(.white)
                        .frame(maxWidth: .infinity)
                    HStack {
                        PaylinkSpinner()
                        Spacer()
                    }
                }
                .padding(.horizontal, 24)
                .padding(.vertical, 16)
                .frame(maxWidth: .infinity)
                .background(Capsule().fill(AppTheme.purpleCyanGradient))
            }
            .buttonStyle(ScaleButtonStyle())
            .accessibilityIdentifier(cancelAccessibilityId)
        }
        .onReceive(timer) { _ in
            guard !paused, remaining > 0 else { return }
            remaining -= 1
        }
    }
}

/// One-shot checkmark celebration sheet: plays the success Lottie once, no
/// button, then fires `onFinished`. Shared by link **creation** ("Link ready",
/// auto-advancing to the share result) and the paylink **claim** ("Money
/// received", Figma 8233-8023, closing the modal). A 3.5s fallback covers the
/// case where the Lottie completion never fires (e.g. a missing asset, or the
/// PreviewApp placeholder).
struct PaylinkLinkReadySheet: View {
    /// Sheet caption. Defaults to the send-side "Link ready"; the claim flow
    /// passes "Money received".
    var title: String = "Link ready"
    var onFinished: () -> Void

    /// One-shot guard so `onFinished` fires at most once — the Lottie completion
    /// and the 3.5s fallback below race to call it, and on the claim side
    /// `onFinished` closes the modal, which must not double-fire.
    @State private var didFinish = false

    private func finishOnce() {
        guard !didFinish else { return }
        didFinish = true
        onFinished()
    }

    var body: some View {
        PaylinkAnimationSheet(
            title: title,
            animationName: PaylinkAnimation.success,
            loopMode: .playOnce,
            onFinished: finishOnce,
            // The redesigned success Lottie bakes in its own rounded card and is
            // canvas-trimmed to it, so it fills the frame like the proving one —
            // no extra card/inset behind it.
            contentFillsFrame: true
        ) {
            EmptyView()
        }
        .onAppear {
            DispatchQueue.main.asyncAfter(deadline: .now() + 3.5) { finishOnce() }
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
        PaylinkProvingSheet(onCancel: { print("cancel") })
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
        claimURL: "paylink.zk.money/claim#TqJhPA29zWKU5",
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

#Preview("Refunding sheet") {
    ZStack {
        AppTheme.background.ignoresSafeArea()
        PaylinkProvingSheet(
            title: "Cancelling link...",
            cancelAccessibilityId: "paylink-cancel-during-refunding",
            onCancel: { print("refund-cancel") }
        )
    }
}
