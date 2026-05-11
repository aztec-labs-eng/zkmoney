import SwiftUI

/// Send/Request unified amount-entry flow shown after tapping Send or Request
/// on a contact's detail. Renders two stacked `TwoPartyAmountCard`s and a
/// numpad-driven amount field. Step transitions are React-driven; this view
/// just renders the right surface per `step`:
///
/// - `amount`  → cards + decimal-pad keyboard
/// - `confirm` → cards + ContactConfirmationSheet (presented as a sheet)
/// - `sending` → cards + proving overlay (stage + elapsed)
/// - `success` → SendSuccessView covering everything
/// - `failed`  → cards + error banner with retry action
struct ContactAmountFlowContentView: View {
    @ObservedObject var viewModel: ContactAmountFlowViewModel

    var onBack: () -> Void = {}
    var onAmountEntered: (Double) -> Void = { _ in }
    var onConfirmTap: () -> Void = {}
    var onCancelConfirm: () -> Void = {}
    var onDone: () -> Void = {}
    var onRetry: () -> Void = {}

    @State private var amountText: String = ""
    @FocusState private var isAmountFocused: Bool

    private var amountValue: Double { Double(amountText) ?? 0 }
    private var canSubmit: Bool { amountValue > 0 }

    private var displayedAmount: String {
        amountText.isEmpty ? "0.00" : amountText
    }

    private var mode: ContactConfirmationSheet.Mode {
        viewModel.modeKey == "request" ? .request : .send
    }

    var body: some View {
        ZStack {
            mainContent
                .opacity(viewModel.step == "success" ? 0 : 1)

            if viewModel.step == "sending" {
                provingOverlay
            }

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
                contact: viewModel.contact,
                amount: amountValue,
                currentUserName: viewModel.currentUserName,
                currentUserHandle: viewModel.currentUserHandle,
                currentUserAvatarColors: viewModel.currentUserAvatarColors,
                onClose: { onCancelConfirm() },
                onConfirm: { onConfirmTap() }
            )
            .modifier(ConfirmSheetPresentationModifier())
        }
    }

    private var confirmBinding: Binding<Bool> {
        Binding(
            get: { viewModel.step == "confirm" },
            set: { newValue in
                if !newValue && viewModel.step == "confirm" {
                    onCancelConfirm()
                }
            }
        )
    }

    // MARK: - Main content (cards + amount entry + bottom CTA)

    private var mainContent: some View {
        ZStack(alignment: .top) {
            AuroraBackground()

            ScrollView(.vertical, showsIndicators: false) {
                VStack(spacing: 4) {
                    topCard
                    bottomCard
                    if viewModel.step == "failed" && !viewModel.errorMessage.isEmpty {
                        errorBanner
                            .padding(.top, 16)
                    }
                }
                .padding(.horizontal, 24)
                .padding(.top, 24)
            }
            .padding(.top, 80)
            .safeAreaInset(edge: .bottom, spacing: 0) {
                bottomBar
            }

            topBar
        }
    }

    // MARK: - Top bar

    private var topBar: some View {
        TopNavBar(
            title: mode == .send ? "Send funds" : "Request funds",
            leading: {
                TopNavIconButton(systemName: "arrow.left", accessibilityLabel: "Back", action: onBack)
            },
            trailing: {
                EmptyView()
            }
        )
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
            TextField("0.00", text: $amountText)
                .keyboardType(.decimalPad)
                .multilineTextAlignment(.trailing)
                .focused($isAmountFocused)
                .fixedSize(horizontal: true, vertical: false)
                .disabled(viewModel.step != "amount")
        }
        .font(.appDisplay)
        .foregroundColor(AppTheme.primaryText)
        .tint(AppTheme.purpleAccent)
        .lineLimit(1)
        .minimumScaleFactor(0.6)
    }

    // MARK: - Bottom bar (CTA + chips)

    private var bottomBar: some View {
        VStack(spacing: 12) {
            PrimaryGradientButton(title: ctaTitle) {
                if viewModel.step == "failed" {
                    onRetry()
                    return
                }
                guard canSubmit else { return }
                isAmountFocused = false
                onAmountEntered(amountValue)
            }
            .opacity(canSubmit || viewModel.step == "failed" ? 1 : 0.3)
            .disabled(!(canSubmit || viewModel.step == "failed"))

            AmountChipRow(values: [10, 25, 50, 250]) { value in
                amountText = String(value)
            }
        }
        .padding(.horizontal, 24)
        .padding(.vertical, 12)
        .background(AppTheme.surfaceDark.opacity(0.95))
    }

    private var ctaTitle: String {
        if viewModel.step == "failed" { return "Try again" }
        return mode == .send ? "Send funds" : "Request funds"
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

    // MARK: - Proving overlay (sending step)

    private var provingOverlay: some View {
        ZStack {
            Color.black.opacity(0.85).ignoresSafeArea()

            VStack(spacing: 24) {
                RotatingSpinnerIcon(size: 32, color: .white)
                    .frame(width: 40, height: 40)

                VStack(spacing: 8) {
                    Text(viewModel.provingStage.isEmpty ? "Sending..." : viewModel.provingStage)
                        .font(.appSectionHead)
                        .foregroundColor(.white)
                    if viewModel.provingElapsed > 0 {
                        Text("\(viewModel.provingElapsed)s elapsed")
                            .font(.appBodySmall)
                            .foregroundColor(AppTheme.secondaryText)
                    }
                }
            }
        }
    }
}

private struct ConfirmSheetPresentationModifier: ViewModifier {
    func body(content: Content) -> some View {
        if #available(iOS 16.4, *) {
            content
                .presentationDetents([.height(500)])
                .presentationDragIndicator(.visible)
                .presentationCornerRadius(24)
                .presentationBackground(AppTheme.background)
        } else if #available(iOS 16.0, *) {
            content
                .presentationDetents([.height(500)])
                .presentationDragIndicator(.visible)
        } else {
            content
        }
    }
}

class ContactAmountFlowViewModel: ObservableObject {
    @Published var visible: Bool = false
    @Published var modeKey: String = "send"  // "send" | "request"
    @Published var step: String = "amount"   // amount | confirm | sending | success | failed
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
    @Published var successTitle: String = "Funds sent!"
    @Published var successSubtitle: String = "Transaction complete, the funds should arrive in seconds"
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
        id: "alice",
        name: "Alice Anderson",
        tag: "@alice",
        address: nil,
        addressKind: "aztec-l2",
        provenance: nil,
        avatarColors: [AppTheme.purpleAccent, AppTheme.cyanAccent]
    )
    vm.currentUserName = "Honk"
    vm.currentUserHandle = "@honktheg00se"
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
