import SwiftUI
import UIKit

/// Send/Request unified amount-entry flow shown after tapping Send or Request
/// on a contact's detail. Renders two stacked `TwoPartyAmountCard`s and a
/// numpad-driven amount field. Step transitions are React-driven; this view
/// just renders the right surface per `step`:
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

    private var displayedAmount: String {
        amountText.isEmpty ? "0.00" : amountText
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
        }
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
        .sheet(isPresented: confirmBinding) {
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
                cancelCountdown: viewModel.cancelCountdown,
                onClose: { onCancelConfirm() },
                onConfirm: { onConfirmTap() },
                onCancel: { onRequestLocalCancel() },
                onRetry: { onRetry() },
                onViewActivity: { onViewActivity() },
                onRetryCancel: { onRetryCancel() }
            )
            // 600pt detent fits the tallest variant (.sending / .failed, which
            // add a spinner row + Cancel button or an error banner + Try-again
            // button). Dismiss is locked during sending so a swipe-down can't
            // tear the modal off mid-prove (the modal-stays-mounted contract).
            .appSheetPresentation(
                detentHeight: 600,
                interactiveDismissDisabled: viewModel.step == "sending"
            )
        }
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
                    // Request (frames 7458-2881/2991): a single glass amount
                    // card. Send keeps the two-party From/To layout (its own
                    // redesign lands later).
                    if mode == .request {
                        requestAmountCard
                    } else {
                        topCard
                        bottomCard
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

    @ViewBuilder
    private var topBar: some View {
        Group {
            if mode == .request {
                // Request (frames 7458-2881/2991): the contact header — stacked
                // "@handle" / ".zk.money" title + trailing contact avatar — like
                // the contact-detail screen. No "Request funds" string title.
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
            } else {
                TopNavBar(
                    title: "Send funds",
                    leading: { backButton },
                    trailing: { EmptyView() }
                )
            }
        }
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

    // MARK: - Cards

    private var topCard: some View {
        let role: TwoPartyAmountChipRole = (mode == .send) ? .youSend : .send
        return TwoPartyAmountCard(
            role: role,
            person: payingPerson,
            balance: payingPerson.ringed ? viewModel.balance : nil,
            cornerStyle: .roundedTop,
            amount: { negativeAmountField }
        )
        .contentShape(Rectangle())
        .onTapGesture {
            if viewModel.step == "amount" { isAmountFocused = true }
        }
    }

    private var bottomCard: some View {
        let role: TwoPartyAmountChipRole = (mode == .send) ? .receive : .youRequest
        let isCurrentUserReceiving = (mode == .request) && canSubmit
        let amountColor: Color = isCurrentUserReceiving
            ? AppTheme.accentGreen
            : AppTheme.primaryText
        return TwoPartyAmountCard(
            role: role,
            person: receivingPerson,
            balance: receivingPerson.ringed ? viewModel.balance : nil,
            cornerStyle: .roundedBottom,
            amount: {
                Text("+$\(displayedAmount)")
                    .font(.appDisplay)
                    .foregroundColor(amountColor)
                    .lineLimit(1)
                    .minimumScaleFactor(0.6)
            }
        )
        .contentShape(Rectangle())
        .onTapGesture {
            if viewModel.step == "amount" { isAmountFocused = true }
        }
    }

    private var currentUserPerson: TwoPartyAmountPerson {
        TwoPartyAmountPerson(
            name: viewModel.currentUserName,
            handle: viewModel.currentUserHandle,
            avatarColors: viewModel.currentUserAvatarColors,
            ringed: true
        )
    }

    private var contactPerson: TwoPartyAmountPerson {
        TwoPartyAmountPerson(
            name: viewModel.contact.name,
            handle: viewModel.contact.tag,
            avatarColors: viewModel.contact.avatarColors
        )
    }

    private var payingPerson: TwoPartyAmountPerson {
        mode == .send ? currentUserPerson : contactPerson
    }

    private var receivingPerson: TwoPartyAmountPerson {
        mode == .send ? contactPerson : currentUserPerson
    }

    private var negativeAmountField: some View {
        HStack(spacing: 0) {
            Text("-$")
            ZStack(alignment: .trailing) {
                // Always-rendered display so the amount stays readable when
                // the decimal-pad has been dismissed via tap-outside.
                // SwiftUI's `TextField` with `.fixedSize(horizontal: true)` +
                // `.multilineTextAlignment(.trailing)` at this display font
                // size occasionally fails to paint its value when unfocused;
                // pairing it with a Text overlay sidesteps that.
                Text(amountText.isEmpty ? "0.00" : amountText)
                    .foregroundColor(
                        amountText.isEmpty ? AppTheme.secondaryText : AppTheme.primaryText
                    )
                    .opacity(isAmountFocused ? 0 : 1)

                TextField("0.00", text: $amountText)
                    .keyboardType(.decimalPad)
                    .multilineTextAlignment(.trailing)
                    .focused($isAmountFocused)
                    .fixedSize(horizontal: true, vertical: false)
                    .opacity(isAmountFocused ? 1 : 0)
                    .disabled(viewModel.step != "amount")
            }
        }
        .font(.appDisplay)
        .foregroundColor(AppTheme.primaryText)
        .tint(AppTheme.purpleAccent)
        .lineLimit(1)
        .minimumScaleFactor(0.6)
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
    /// "$10" white (frame 7458-2991). Mirrors `negativeAmountField`'s
    /// focused/unfocused overlay so the value stays painted when the numpad
    /// is dismissed.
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
        .minimumScaleFactor(0.5)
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
            AmountChipRow(values: [10, 25, 50, 250]) { value in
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
        // Push the chips/CTA well clear of the iPhone home-indicator gesture
        // zone (~34pt safe-area inset that iOS extends into for ~10–15pt).
        // With only 12pt below, the bottom half of the buttons and the entire
        // chip row sit inside that interactive zone and feel unresponsive.
        .padding(.bottom, 40)
        // The bar is an action tray: swallow taps on its dead space (gaps
        // between the chips, paddings) so a near-miss doesn't fall through to
        // the ScrollView's tap-outside gesture and yank the numpad (and the
        // chips with it) out from under the user's thumb. The no-op gesture
        // can fire alongside a chip Button's action; that's harmless.
        .contentShape(Rectangle())
        .onTapGesture {}
        // No solid fill per Figma 3717:19267, but when the numpad lifts the
        // bar mid-screen the form scrolls underneath it and visually collides
        // with the Send/Request CTA and the chips. The masked aurora backdrop
        // fades from clear at the top into the screen background below, so
        // content slips under the bar without a hard surface edge (same
        // treatment as the ContactDetail action bar).
        .background(alignment: .bottom) {
            AuroraBottomBarBackdrop(maskFadeEnd: 0.3)
                // `.container` only: extend under the home indicator, but
                // never stretch down behind the raised keyboard.
                .ignoresSafeArea(.container, edges: .bottom)
                .allowsHitTesting(false)
        }
    }

    private var ctaTitle: String {
        if viewModel.step == "failed" { return "Try again" }
        return mode == .send ? "Send funds" : "Request money"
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
