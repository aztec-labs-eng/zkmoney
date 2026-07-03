import SwiftUI
import UIKit

/// Send/Request unified amount-entry flow shown after tapping Send or Request
/// on a contact's detail. Renders a single glass amount card (a "Send"/"Request"
/// pill over a signless amount) and a numpad-driven amount field. Step
/// transitions are React-driven; this view just renders the right surface per
/// `step`:
///
/// - `amount`   → cards + decimal-pad keyboard
/// - `confirm`  → cards + ContactConfirmationSheet (mode: .confirm)
/// - `sending`  → cards + ContactConfirmationSheet (mode: .sending)
/// - `failed`   → cards + ContactConfirmationSheet (mode: .failed)
/// - `success`  → SendSuccessView covering everything
///
/// the modal stays mounted from Confirm tap through
/// `result.txHash` resolution, with `mode`-driven rendering replacing the
/// previous `confirm` modal + full-screen `provingOverlay` flicker.
struct ContactAmountFlowContentView: View {
    @ObservedObject var viewModel: ContactAmountFlowViewModel

    var onBack: () -> Void = {}
    var onAmountEntered: (Double) -> Void = { _ in }
    var onConfirmTap: () -> Void = {}
    var onCancelConfirm: () -> Void = {}
    var onDone: () -> Void = {}
    var onRetry: () -> Void = {}
    /// User tapped Cancel during the in-flow proving step. Calls
    /// `wallet.requestLocalCancel()` (abort, not park).
    var onRequestLocalCancel: () -> Void = {}
    /// User tapped "View in Activity" on the submitted-tracking-failed
    /// failure UI. Dismisses the modal and navigates to activity tab.
    var onViewActivity: () -> Void = {}
    /// User tapped "Retry cancel" on the cancel-failed failure UI. Re-runs
    /// `cancelPreSubmitByQueueId` for the captured queueId.
    var onRetryCancel: () -> Void = {}

    @State private var amountText: String = ""
    @FocusState private var isAmountFocused: Bool
    /// Live downward drag of the confirm overlay card (swipe-to-dismiss). Reset
    /// to 0 whenever the modal (re)appears.
    @State private var dragOffset: CGFloat = 0

    private var amountValue: Double { Double(amountText) ?? 0 }
    private var canSubmit: Bool { amountValue > 0 }

    /// Drop the numpad and broadcast a resign so the keyboard reliably
    /// dismisses on a tap outside the amount input.
    private func dismissKeyboard() {
        isAmountFocused = false
        UIApplication.shared.sendAction(
            #selector(UIResponder.resignFirstResponder),
            to: nil, from: nil, for: nil
        )
    }

    private var mode: ContactConfirmationSheet.Mode {
        viewModel.modeKey == "request" ? .request : .send
    }

    var body: some View {
        ZStack {
            // "handed-off": the React layer has dispatched the
            // wallet send and is about to flip `visible` to false so the user
            // lands on the activity tab. Hide mainContent like "success" so we
            // don't flash back to the amount-entry view between transitions.
            mainContent
                .opacity((viewModel.step == "success" || viewModel.step == "handed-off") ? 0 : 1)

            if viewModel.step == "success" {
                SendSuccessView(
                    title: viewModel.successTitle,
                    subtitle: viewModel.successSubtitle,
                    onDone: onDone
                )
            }

            // Confirm modal — a floating custom overlay rather than a system
            // `.sheet`: on iOS 26 every `.sheet` keeps a Liquid-Glass platter
            // behind it that a clear `presentationBackground` only reveals, so
            // floating sheets are drawn as overlays over a dimmed scrim (the
            // onboarding pattern). Stays mounted across confirm → sending →
            // failed; the scrim only dismisses while on the confirm step.
            if confirmBinding.wrappedValue {
                // Scrim dims a little less as the card is dragged down, for the
                // "pulling it off" feel.
                Color.black.opacity(0.6 * (1 - min(dragOffset / 500, 0.6)))
                    .ignoresSafeArea()
                    .transition(.opacity)
                    .onTapGesture {
                        if viewModel.step == "confirm" { onCancelConfirm() }
                    }

                VStack(spacing: 0) {
                    Spacer(minLength: 0)
                    confirmCard
                        .padding(.horizontal, 12)
                        .padding(.bottom, 12)
                        .offset(y: dragOffset)
                        .gesture(confirmDismissDrag)
                }
                .transition(.move(edge: .bottom).combined(with: .opacity))
            }
        }
        .animation(.easeOut(duration: 0.25), value: confirmBinding.wrappedValue)
        // Without this gate the aurora background covers NewPayment underneath
        // even while React's `pointerEvents` correctly disables touches. Match
        // ContactDetailContentView's pattern.
        .opacity(viewModel.visible ? 1 : 0)
        .allowsHitTesting(viewModel.visible)
        .colorScheme(.dark)
        // Disable UIScrollView's `delaysContentTouches` so the Send/Request
        // CTA and the amount chips respond immediately. Without this the
        // ScrollView behind the bottom bar catches the touch first and adds
        // a ~150ms delay, which presents as "needs multiple taps".
        .disableScrollViewTouchDelay()
        // Focus the amount field only when this surface actually becomes
        // visible. The view is permanently mounted underneath the Payments
        // tab, so onAppear fires once at tab-load time — focusing then would
        // pop the keyboard up over NewPayment.
        .onChange(of: viewModel.visible) { isVisible in
            if isVisible && viewModel.step == "amount" {
                amountText = ""
                isAmountFocused = true
            } else if !isVisible {
                isAmountFocused = false
            }
        }
        .onChange(of: viewModel.step) { newStep in
            guard viewModel.visible else { return }
            isAmountFocused = (newStep == "amount")
        }
        // Reset the swipe offset whenever the modal (re)appears so a fresh
        // present always starts seated. On dismiss the offset is left where the
        // finger released it and the `.move(edge: .bottom)` removal transition
        // carries the card the rest of the way down.
        .onChange(of: confirmBinding.wrappedValue) { isShown in
            if isShown { dragOffset = 0 }
        }
    }

    /// Swipe-to-dismiss for the confirm overlay. Only the confirm step is
    /// dismissible (sending is locked so a prove can't be torn off; failed
    /// flows through its CTAs). Downward only; past a distance/velocity
    /// threshold it dismisses, otherwise it springs back.
    private var confirmDismissDrag: some Gesture {
        DragGesture()
            .onChanged { value in
                guard viewModel.step == "confirm" else { return }
                dragOffset = max(0, value.translation.height)
            }
            .onEnded { value in
                guard viewModel.step == "confirm" else { return }
                if value.translation.height > 140
                    || value.predictedEndTranslation.height > 320 {
                    onCancelConfirm()
                } else {
                    withAnimation(.spring(response: 0.3, dampingFraction: 0.85)) {
                        dragOffset = 0
                    }
                }
            }
    }

    /// The confirm modal card, presented as a custom overlay in `body`. Stays
    /// mounted from Confirm tap through `result.txHash` resolution; `sheetState`
    /// swaps the rendering between confirm / sending / failed. The card draws
    /// its own surface (`ContactConfirmationSheet` → sheetSurface + 28pt
    /// corners); the overlay only adds the scrim, bottom anchoring, and margins.
    private var confirmCard: some View {
        ContactConfirmationSheet(
            mode: mode,
            sheetState: sheetState,
            contact: viewModel.contact,
            amount: amountValue,
            currentUserName: viewModel.currentUserName,
            currentUserHandle: viewModel.currentUserHandle,
            currentUserAvatarColors: viewModel.currentUserAvatarColors,
            provingStage: viewModel.provingStage,
            provingElapsed: viewModel.provingElapsed,
            errorMessage: viewModel.errorMessage,
            failureKind: viewModel.failureKind,
            signing: viewModel.signing,
            cancelCountdown: viewModel.cancelCountdown,
            onClose: { onCancelConfirm() },
            onConfirm: { onConfirmTap() },
            onCancel: { onRequestLocalCancel() },
            onRetry: { onRetry() },
            onViewActivity: { onViewActivity() },
            onRetryCancel: { onRetryCancel() }
        )
    }

    /// the modal stays mounted across confirm/sending/
    /// failed states. The SET handler only fires `onCancelConfirm` when
    /// step is "confirm" — during the other states a swipe-down is disabled
    /// by `interactiveDismissDisabled` (sending) or flows through the
    /// failed-state CTAs (failed).
    private var confirmBinding: Binding<Bool> {
        Binding(
            get: {
                viewModel.step == "confirm"
                    || viewModel.step == "sending"
                    || viewModel.step == "failed"
            },
            set: { newValue in
                if !newValue && viewModel.step == "confirm" {
                    onCancelConfirm()
                }
            }
        )
    }

    private var sheetState: ContactConfirmationSheet.SheetState {
        switch viewModel.step {
        case "sending": return .sending
        case "failed": return .failed
        default: return .confirm
        }
    }

    // MARK: - Main content (cards + amount entry + bottom CTA)

    private var mainContent: some View {
        ZStack(alignment: .top) {
            AuroraBackground()

            ScrollView(.vertical, showsIndicators: false) {
                VStack(spacing: 4) {
                    // Single glass amount card for both modes — Request
                    // (frames 7458-2881/2991) and Send (frames 7458-5577/5629/5701).
                    if mode == .request {
                        requestAmountCard
                    } else {
                        sendAmountSection
                    }
                    if viewModel.step == "failed" && !viewModel.errorMessage.isEmpty {
                        errorBanner
                            .padding(.top, 16)
                    }
                }
                .padding(.horizontal, 24)
                .padding(.top, 104)
            }
            // Dragging the form dismisses the numpad, matching every other
            // text-entry screen in the app.
            .scrollDismissesKeyboardCompat(.immediately)
            // Tap-outside-to-dismiss, scoped to the FORM ONLY. Attached here —
            // before `.safeAreaInset` — so the bottom bar is not a descendant
            // of the gesture: SwiftUI can fire a parent tap gesture alongside
            // a child Button's action, and when this gesture covered the whole
            // body it raced the amount chips (`dismissKeyboard()` collapsed
            // the row mid-touch, dropping taps and leaving a dead window over
            // the pills while they animated out).
            .contentShape(Rectangle())
            .onTapGesture { dismissKeyboard() }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                bottomBar
            }

            topBar
        }
    }

    // MARK: - Top bar

    private var topBar: some View {
        // Both send (frames 7458-5577/5629/5701) and request (7458-2881/2991)
        // show the contact header — stacked "@handle" / ".zk.money" title +
        // trailing contact avatar — like the contact-detail screen.
        TopNavBar(
            title: {
                TopNavBarStackedTitle(
                    name: viewModel.contact.handleName,
                    handle: viewModel.contact.handleSuffix
                )
            },
            leading: { backButton },
            trailing: {
                GradientInitialAvatar(
                    name: viewModel.contact.name,
                    colors: viewModel.contact.avatarColors,
                    size: 40
                )
            }
        )
        .background(alignment: .top) {
            AuroraTopBarBackdrop(maskFadeStart: 0.5)
                .ignoresSafeArea(edges: .top)
                .allowsHitTesting(false)
        }
    }

    /// Back button. Drops focus *before* navigating so the decimal-pad keyboard
    /// dismisses immediately even if React is slow to flip `visible`.
    private var backButton: some View {
        TopNavIconButton(systemName: "arrow.left", accessibilityLabel: "Back", action: {
            isAmountFocused = false
            onBack()
        })
    }

    // MARK: - Send amount section (frames 7458-5577/5629/5701)

    /// Send mirror of the request layout: a Balance/MAX row, a single glass
    /// "Send ↗" card, and (when the amount exceeds the balance) a pink
    /// "not enough balance" helper (frame 7458-5701).
    private var sendAmountSection: some View {
        VStack(spacing: 12) {
            balanceMaxRow
            sendAmountCard
            if isOverspent {
                Text("You don't have enough balance.")
                    .font(.appBodySmall)
                    .foregroundColor(AppTheme.accentPink)
                    .frame(maxWidth: .infinity, alignment: .center)
            }
        }
    }

    /// `Balance: $X` (left) + `MAX` (right). Mirrors the Receive-from-Eth amount
    /// screen's balance row so the two amount surfaces read identically.
    private var balanceMaxRow: some View {
        HStack(spacing: 0) {
            HStack(spacing: 2) {
                Text("Balance:")
                Text(formattedBalance)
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

    /// `$200` whole-dollar / `$1,234.56` with-cents, matching `TwoPartyAmountCard`.
    private var formattedBalance: String {
        let formatter = NumberFormatter()
        formatter.numberStyle = .currency
        formatter.currencySymbol = "$"
        formatter.maximumFractionDigits =
            viewModel.balance.truncatingRemainder(dividingBy: 1) == 0 ? 0 : 2
        return formatter.string(from: NSNumber(value: viewModel.balance)) ?? "$0"
    }

    /// Fill the amount with the full available balance and re-focus the numpad.
    private func fillMax() {
        let bal = viewModel.balance
        guard bal > 0 else { return }
        amountText = bal == bal.rounded() ? String(Int(bal)) : String(bal)
        isAmountFocused = true
    }

    /// True when the typed amount exceeds the spendable balance (frame 7458-5701).
    /// Gated on a positive balance: a still-loading balance defaults to 0, and
    /// gating on that would falsely flag every amount with a pink "not enough
    /// balance" message + a dead CTA. A genuinely-zero balance is left ungated
    /// too — matching the pre-redesign send, which let the tx attempt and fail
    /// downstream rather than blocking here.
    private var isOverspent: Bool {
        viewModel.balance > 0 && amountValue > viewModel.balance
    }

    /// Single glass card: a "Send" pill (un-mirrored up-right share arrow) over a
    /// large signless amount — "$0" muted when empty, "$23" white once entered,
    /// pink when the amount exceeds the balance.
    private var sendAmountCard: some View {
        VStack(spacing: 12) {
            LiquidGlassPill(
                label: "Send",
                icon: "",
                customIcon: AnyView(
                    ShareForwardFillIconShape()
                        .fill(Color.white)
                        .frame(width: 12, height: 12)
                ),
                foreground: .white,
                fallbackFill: Color(hex: "#FDFDFD").opacity(0.03),
                labelTracking: -0.11,
                shadowRadius: 10.9
            )

            sendAmountField
        }
        .frame(maxWidth: .infinity)
        .padding(16)
        .background(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .fill(Color.white.opacity(0.1))
        )
        .shadow(color: .black.opacity(0.05), radius: 11.2)
        .contentShape(Rectangle())
        .onTapGesture {
            if viewModel.step == "amount" { isAmountFocused = true }
        }
    }

    /// Signless amount for the Send card. Mirrors `requestAmountField`'s
    /// focused/unfocused overlay so the value stays painted when the numpad is
    /// dismissed; turns pink on overspend.
    private var sendAmountField: some View {
        HStack(spacing: 0) {
            Text("$")
            ZStack(alignment: .leading) {
                Text(amountText.isEmpty ? "0" : amountText)
                    .opacity(isAmountFocused ? 0 : 1)

                TextField("0", text: $amountText)
                    .keyboardType(.decimalPad)
                    .multilineTextAlignment(.leading)
                    .focused($isAmountFocused)
                    .fixedSize(horizontal: true, vertical: false)
                    .opacity(isAmountFocused ? 1 : 0)
                    .disabled(viewModel.step != "amount")
            }
        }
        .font(.scaledSen(50, weight: .semibold, relativeTo: .largeTitle))
        .foregroundColor(sendAmountColor)
        .tint(AppTheme.purpleAccent)
        .lineLimit(1)
    }

    private var sendAmountColor: Color {
        if amountText.isEmpty { return AppTheme.secondaryText }
        return isOverspent ? AppTheme.accentPink : AppTheme.primaryText
    }

    // MARK: - Request amount card (frames 7458-2881/2991)

    /// Single glass card: a "Request" pill (mirrored share-forward arrow) over a
    /// large signless amount — "$0" muted when empty, "$10" white once entered.
    private var requestAmountCard: some View {
        VStack(spacing: 12) {
            LiquidGlassPill(
                label: "Request",
                icon: "",
                customIcon: AnyView(
                    ShareForwardFillIconShape()
                        .fill(Color.white)
                        .frame(width: 12, height: 12)
                        .scaleEffect(x: -1, y: 1)
                ),
                foreground: .white,
                fallbackFill: Color(hex: "#FDFDFD").opacity(0.03),
                labelTracking: -0.11,
                shadowRadius: 10.9
            )

            requestAmountField
        }
        .frame(maxWidth: .infinity)
        .padding(16)
        .background(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .fill(Color.white.opacity(0.1))
        )
        .shadow(color: .black.opacity(0.05), radius: 11.2)
        .contentShape(Rectangle())
        .onTapGesture {
            if viewModel.step == "amount" { isAmountFocused = true }
        }
    }

    /// Signless amount for the Request card. "$0" muted (frame 7458-2881),
    /// "$10" white (frame 7458-2991). Uses the same focused/unfocused overlay
    /// as `sendAmountField` so the value stays painted when the numpad is
    /// dismissed.
    private var requestAmountField: some View {
        HStack(spacing: 0) {
            Text("$")
            ZStack(alignment: .leading) {
                Text(amountText.isEmpty ? "0" : amountText)
                    .opacity(isAmountFocused ? 0 : 1)

                TextField("0", text: $amountText)
                    .keyboardType(.decimalPad)
                    .multilineTextAlignment(.leading)
                    .focused($isAmountFocused)
                    .fixedSize(horizontal: true, vertical: false)
                    .opacity(isAmountFocused ? 1 : 0)
                    .disabled(viewModel.step != "amount")
            }
        }
        .font(.scaledSen(50, weight: .semibold, relativeTo: .largeTitle))
        .foregroundColor(amountText.isEmpty ? AppTheme.secondaryText : AppTheme.primaryText)
        .tint(AppTheme.purpleAccent)
        .lineLimit(1)
        // No `minimumScaleFactor`: it maps to `adjustsFontSizeToFitWidth` on the
        // focused `TextField`, which — combined with `.fixedSize(horizontal:)` —
        // shrinks the typed value below the 50pt the unfocused `Text` renders at.
        // Dropping it keeps the amount the same size focused and unfocused.
    }

    // MARK: - Bottom bar (CTA + chips)

    private var bottomBar: some View {
        VStack(spacing: 12) {
            // when the parked-prove hook has surfaced a button state
            // (held / failed), it overrides the standard CTA. Otherwise
            // we render the legacy Send / Try again button.
            if let parkedState = viewModel.parkedSendButtonState {
                if let reason = parkedState.failedReason, !reason.isEmpty {
                    Text("Last attempt failed: \(reason)")
                        .font(.appBodySmall)
                        .foregroundColor(AppTheme.accentPink)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                // `isDisabled` renders the faint state opaquely — a
                // translucent `.opacity` dim would let the form show through
                // the capsule on this transparent bottom bar.
                PrimaryGradientButton(title: parkedState.label, isDisabled: parkedState.disabled) {
                    guard !parkedState.disabled else { return }
                    guard canSubmit else { return }
                    isAmountFocused = false
                    onAmountEntered(amountValue)
                }
                .overlay {
                    if parkedState.spinner {
                        RotatingSpinnerIcon(size: 18, color: .white)
                    }
                }
                .disabled(!canSubmit)
            } else {
                PrimaryGradientButton(
                    title: ctaTitle,
                    isDisabled: !(canSubmit || viewModel.step == "failed")
                ) {
                    if viewModel.step == "failed" {
                        onRetry()
                        return
                    }
                    guard canSubmit else { return }
                    // Overspend (frame 7458-5701): the CTA stays an active
                    // gradient per Figma, but tapping doesn't proceed — the
                    // "You don't have enough balance." helper explains why.
                    guard !(mode == .send && isOverspent) else { return }
                    isAmountFocused = false
                    onAmountEntered(amountValue)
                }
            }

            // The quick-fill chips are a numpad companion — they only make
            // sense while the user is typing an amount, so they show and
            // collapse with the keyboard. IMPORTANT: hide via opacity/height,
            // do NOT remove with an `if` — the body-level tap-outside gesture
            // can fire in the same frame as a chip tap (see comment below),
            // and removing the row mid-touch cancels the chip Button before
            // touch-up, silently dropping the selected amount.
            // Flat pills in both modes: the chips ride the solid action panel
            // (see `.background` below), so the liquid-glass fill has nothing to
            // refract over and reads as muddy. Figma 7458-5629 (send) /
            // 7458-2991 (request) both show flat solid pills.
            AmountChipRow(values: [10, 25, 50, 250], glass: false) { value in
                amountText = String(value)
                // Defer the focus assignment by one runloop tick so it
                // survives the body-level tap-outside gesture, which may
                // fire alongside the chip's `Button` tap in some SwiftUI
                // configurations. Without this, both fire in the same frame
                // and the focus state can end up `false`, leaving the user
                // with a populated amount but no keyboard.
                DispatchQueue.main.async {
                    isAmountFocused = true
                }
            }
            .opacity(isAmountFocused ? 1 : 0)
            .allowsHitTesting(isAmountFocused)
            .frame(height: isAmountFocused ? nil : 0, alignment: .top)
            .clipped()
        }
        .animation(.easeInOut(duration: 0.2), value: isAmountFocused)
        .padding(.horizontal, 24)
        .padding(.top, 12)
        // Focused (keyboard up): a small gap so the chips sit just above the
        // numpad. Unfocused: a modest gap above the home-indicator safe area —
        // the large inset the chip row used to need is gone now that the row is
        // collapsed and the panel is hidden.
        .padding(.bottom, isAmountFocused ? 16 : 12)
        // The bar is an action tray: swallow taps on its dead space (gaps
        // between the chips, paddings) so a near-miss doesn't fall through to
        // the ScrollView's tap-outside gesture and yank the numpad (and the
        // chips with it) out from under the user's thumb. The no-op gesture
        // can fire alongside a chip Button's action; that's harmless.
        .contentShape(Rectangle())
        .onTapGesture {}
        // Both modes (frames 7458-5577/5629 send, 7458-2881/2991 request):
        // while the numpad is up, the CTA + chips ride a rounded-top solid
        // panel that rises from the keyboard; when the field is unfocused the
        // panel fades out so the CTA floats on the screen with no surface behind.
        .background(alignment: .bottom) {
            TopRoundedRectangle(radius: 24)
                .fill(AppTheme.background)
                .opacity(isAmountFocused ? 1 : 0)
                .animation(.easeInOut(duration: 0.2), value: isAmountFocused)
                // `.container` only: extend under the home indicator, but
                // never stretch down behind the raised keyboard.
                .ignoresSafeArea(.container, edges: .bottom)
                .allowsHitTesting(false)
        }
    }

    private var ctaTitle: String {
        if viewModel.step == "failed" { return "Try again" }
        return mode == .send ? "Send money" : "Request money"
    }

    // MARK: - Error banner

    private var errorBanner: some View {
        Text(viewModel.errorMessage)
            .font(.appBodySmall)
            .foregroundColor(AppTheme.accentPink)
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(
                RoundedRectangle(cornerRadius: 10)
                    .fill(AppTheme.pinkSurface)
            )
    }

    // the proving-overlay block is removed. The modal
    // (`ContactConfirmationSheet`) stays mounted across confirm/sending/
    // failed states and renders the proving-stage text + Cancel button +
    // failed-state CTAs inline via its `sheetState` prop.
}

/// matches the hook's `parkedSendButtonState` shape one-for-one.
/// Optional `failedReason` carries the parked-prove failure message that
/// renders above the Send button when a prior attempt failed.
struct ParkedSendButtonState: Equatable {
    let label: String
    let disabled: Bool
    let spinner: Bool
    let failedReason: String?
}

class ContactAmountFlowViewModel: ObservableObject {
    @Published var visible: Bool = false
    @Published var modeKey: String = "send"  // "send" | "request"
    @Published var step: String = "amount"   // amount | confirm | sending | handed-off | success | failed
    @Published var contact: PaymentContact = PaymentContact(
        id: "",
        name: "",
        tag: "",
        address: nil,
        addressKind: "aztec-l2",
        provenance: nil,
        avatarColors: [AppTheme.purpleAccent, AppTheme.cyanAccent]
    )
    @Published var currentUserName: String = "You"
    @Published var currentUserHandle: String = ""
    @Published var currentUserAvatarColors: [Color] = [AppTheme.purpleAccent, AppTheme.cyanAccent]
    @Published var balance: Double = 0
    @Published var errorMessage: String = ""
    @Published var provingStage: String = ""
    @Published var provingElapsed: Int = 0
    /// True while the native passkey modal is up — freezes the send `.sending`
    /// Cancel-button countdown (the manual signature is user-paced). Send-only.
    @Published var signing: Bool = false
    /// Request-only: seconds left in the "Cancel (Ns)" undo window (frame 10).
    @Published var cancelCountdown: Int = 0
    @Published var successTitle: String = "Funds sent!"
    @Published var successSubtitle: String = "Transaction complete, the funds should arrive in seconds"
    /// failure discriminator for the `.failed` mode of
    /// `ContactConfirmationSheet`. "generic" → "Try again"; "submitted-tracking-failed"
    /// → "View in Activity"; "cancel-failed" → "Retry cancel". React drives
    /// this from `usePaymentFlow` based on the catch-classified error.
    @Published var failureKind: String = "generic"
    /// optional override for the Send-button rendering on the
    /// user-input view. Nil → standard CTA; non-nil → parked-prove
    /// rendering (held / failed states). Mirrors the hook surface.
    @Published var parkedSendButtonState: ParkedSendButtonState? = nil
}

// MARK: - Preview

private func makePreviewContactAmountVM(
    mode: String = "send",
    step: String = "amount"
) -> ContactAmountFlowViewModel {
    let vm = ContactAmountFlowViewModel()
    vm.visible = true
    vm.modeKey = mode
    vm.step = step
    vm.contact = PaymentContact(
        id: "cyphergirl",
        name: "cyphergirl",
        tag: "@cyphergirl.zk.money",
        address: nil,
        addressKind: "aztec-l2",
        provenance: nil,
        avatarColors: [AppTheme.purpleAccent, AppTheme.cyanAccent]
    )
    vm.currentUserName = "Honk"
    vm.currentUserHandle = "@honktheg00se.zk.money"
    vm.balance = 1234.56
    return vm
}

#Preview("Send - Amount") {
    ContactAmountFlowContentView(
        viewModel: makePreviewContactAmountVM(),
        onBack: { print("back") },
        onAmountEntered: { _ in print("amount_entered") },
        onConfirmTap: { print("confirm") },
        onCancelConfirm: { print("cancel_confirm") },
        onDone: { print("done") },
        onRetry: { print("retry") }
    )
}

#Preview("Request - Amount") {
    ContactAmountFlowContentView(
        viewModel: makePreviewContactAmountVM(mode: "request"),
        onBack: { print("back") },
        onAmountEntered: { _ in print("amount_entered") },
        onDone: { print("done") }
    )
}

#Preview("Sending") {
    let vm = makePreviewContactAmountVM(step: "sending")
    vm.provingStage = "Generating proof"
    vm.provingElapsed = 12
    return ContactAmountFlowContentView(viewModel: vm)
}

#Preview("Failed") {
    let vm = makePreviewContactAmountVM(step: "failed")
    vm.errorMessage = "Transaction failed. Please try again."
    return ContactAmountFlowContentView(
        viewModel: vm,
        onRetry: { print("retry") }
    )
}

#Preview("Success") {
    let vm = makePreviewContactAmountVM(step: "success")
    return ContactAmountFlowContentView(
        viewModel: vm,
        onDone: { print("done") }
    )
}

#Preview("Request - Confirm") {
    ContactAmountFlowContentView(
        viewModel: makePreviewContactAmountVM(mode: "request", step: "confirm"),
        onConfirmTap: { print("confirm") },
        onCancelConfirm: { print("cancel_confirm") }
    )
}
