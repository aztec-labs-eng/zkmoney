import SwiftUI
import CoreImage.CIFilterBuiltins

// MARK: - Send Funds Link Content View

struct SendFundsLinkContentView: View {
    @ObservedObject var viewModel: SendFundsLinkViewModel
    var onBack: (() -> Void)?
    var onSendTap: ((String, Int, Bool, String, String) -> Void)?
    var onCopyLink: (() -> Void)?
    var onShareLink: (() -> Void)?
    var onCancelPaylink: (() -> Void)?
    var onRefundCancel: (() -> Void)?
    var onConfirmRefund: (() -> Void)?
    var onDone: (() -> Void)?

    // Amount-step state lives in PaymentLinkAmountView. The two below are
    // only consumed by the legacy `shareView` (now unreachable on the happy
    // path; kept for follow-up cleanup per plan
    // 2026-04-25-003-feat-mobile-paylink-create-redesign-plan.md).
    @State private var linkCopied: Bool = false
    @State private var showQRCode: Bool = false

    private let purpleCyanGradient = AppTheme.purpleCyanGradient

    var body: some View {
        // Pattern matching `NewPaymentContentView` / `ContactsView` /
        // `ClaimPaylinkContentView` — gate on `viewModel.visible` with
        // no `ModalContainerView` wrapper so the screen uses the same
        // `AuroraBackground` as the rest of the app instead of the
        // modal's dark + radial-purple stack.
        if !viewModel.visible { return AnyView(EmptyView()) }
        return AnyView(body_)
    }

    private var body_: some View {
        ZStack(alignment: .top) {
            AuroraBackground()

            VStack(spacing: 0) {
                ZStack {
                    switch viewModel.step {
                    // The intro step is no longer hosted here — it lives in
                    // `NativePaymentLinkIntroSheetView`, presented from
                    // `payments.tsx` as a bottom-sheet overlay on the NewPayment
                    // page. The first step shown inside this full-screen modal
                    // is `amount`.
                    case "sending":
                        sendingView
                            .transition(.opacity)
                    case "refunding", "refund-confirm":
                        // refund proving state with an
                        // explicit Cancel button that fires `onRefundCancel`.
                        // Mirrors `sendingView` shell but with refund copy.
                        // `refund-confirm` shows the same backdrop with the
                        // `RefundConfirmSheet` layered on top (presented via
                        // `refundConfirmBinding` below); on Confirm it advances
                        // to `refunding` and the same render keeps proving.
                        refundingView
                            .transition(.opacity)
                    case "success":
                        successView()
                            .transition(.asymmetric(
                                insertion: .move(edge: .trailing).combined(with: .opacity),
                                removal: .opacity
                            ))
                    case "share":
                        // Legacy share screen — unreachable on the happy path
                        // (replaced by `success`). Kept for follow-up cleanup.
                        shareView
                            .transition(.asymmetric(
                                insertion: .move(edge: .trailing).combined(with: .opacity),
                                removal: .move(edge: .leading).combined(with: .opacity)
                            ))
                    // step == "confirm" intentionally falls through to the
                    // default `amountView` so the amount entry stays mounted
                    // *underneath* the confirm sheet (presented as a real
                    // `.sheet()` below). Previously this case rendered
                    // `confirmView()` here, which removed the amount view
                    // and left the user looking at a blank surface behind
                    // the fake-bottom-sheet content.
                    default:
                        amountView
                            .transition(.asymmetric(
                                insertion: .move(edge: .leading).combined(with: .opacity),
                                removal: .move(edge: .trailing).combined(with: .opacity)
                            ))
                    }
                }
                .animation(.spring(response: 0.35, dampingFraction: 0.88), value: viewModel.step)
            }
            .sheet(isPresented: confirmBinding) {
                confirmView()
                    .modifier(PaymentLinkConfirmSheetPresentationModifier())
            }
            .sheet(isPresented: refundConfirmBinding) {
                RefundConfirmSheet(
                    amount: viewModel.amount,
                    onClose: { onBack?() },
                    onConfirm: { onConfirmRefund?() }
                )
                .modifier(RefundConfirmSheetPresentationModifier())
            }
        }
    }

    /// Drives the system `.sheet()` for the from-history refund-confirm step.
    /// A swipe-down dismissal (`false` write) routes through `onBack`, the
    /// shared provider's `cancelConfirm` — same idiom as `confirmBinding`.
    private var refundConfirmBinding: Binding<Bool> {
        Binding(
            get: { viewModel.step == "refund-confirm" },
            set: { newValue in
                if !newValue && viewModel.step == "refund-confirm" {
                    onBack?()
                }
            }
        )
    }

    /// Drives the system `.sheet()` for the confirm step. The setter only
    /// reacts to a `false` write coming from a swipe-down dismissal — taps
    /// on the X-close button route through `onClose` inside the sheet body
    /// and already reset the draft + step there.
    private var confirmBinding: Binding<Bool> {
        Binding(
            get: { viewModel.step == "confirm" },
            set: { newValue in
                if !newValue && viewModel.step == "confirm" {
                    viewModel.pendingDraft = nil
                    viewModel.step = "amount"
                }
            }
        )
    }

    // MARK: - Confirm Step

    @ViewBuilder
    private func confirmView() -> some View {
        if let draft = viewModel.pendingDraft {
            PaymentLinkConfirmSheet(
                draft: draft,
                onClose: {
                    viewModel.pendingDraft = nil
                    viewModel.step = "amount"
                },
                onCreateAndCopy: {
                    onSendTap?(
                        formatDraftAmount(draft.amount),
                        draft.expiration.days,
                        draft.isProtected,
                        draft.bindingType.bridgeString,
                        draft.bindingValue
                    )
                }
            )
        } else {
            // Defensive: should never happen — pendingDraft is set before
            // step = "confirm". Fall back to amount step.
            Color.clear.onAppear { viewModel.step = "amount" }
        }
    }

    private func formatDraftAmount(_ amount: Double) -> String {
        // Bridge expects a parseable decimal string (TS calls
        // createDirectPaylink/createEmailPaylink with this). Strip trailing
        // zeros for whole numbers but always emit a parseable decimal.
        if amount.truncatingRemainder(dividingBy: 1) == 0 {
            return String(Int(amount))
        }
        return String(format: "%.2f", amount)
    }

    // MARK: - Success Step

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
            // Defensive placeholder while TS populates successDetail. The
            // bridge sets it before step = "success", so this is a frame
            // or two at most.
            Color.clear
        }
    }

    // MARK: - Amount Step

    private var amountView: some View {
        ZStack(alignment: .bottom) {
            PaymentLinkAmountView(
                senderName: viewModel.senderName,
                senderHandle: viewModel.senderHandle,
                balance: viewModel.balance,
                showTestExpiryOption: viewModel.showTestExpiryOption,
                onBack: { onBack?() },
                onHelp: {},
                onLinkCreated: { draft in
                    viewModel.pendingDraft = draft
                    viewModel.step = "confirm"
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

    private var infoTrailingButton: some View {
        GlassCircleButton {
            Image(systemName: "info.circle")
                .font(.appSectionHeadMedium)
                .foregroundColor(.white.opacity(0.6))
        }
    }


    // (Amount-step subviews — amountCard, expirationSection, protectionSection,
    // pillButton, sendButton — were removed when the redesigned amount UI moved
    // into PaymentLinkAmountView. See plan
    // 2026-04-25-003-feat-mobile-paylink-create-redesign-plan.md.)

    // MARK: - Sending Step (Proving)

    private var sendingView: some View {
        VStack(spacing: 0) {
            HStack {
                Spacer()
                Text("Send Funds Via Link")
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

                // explicit Cancel affordance during the
                // proving stage. Fires `onBack` which the React layer's
                // `handleBack` routes through `wallet.requestLocalCancel`
                // (abort, not park). On `aborted-local`, React returns the
                // modal to `amount` immediately with inputs preserved while
                // BB drains out-of-band.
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

    // refund-proving view. Mirrors `sendingView` but
    // with refund-specific copy and a Cancel button that fires
    // `onRefundCancel` (routed through the second `useInFlowCancel` mount
    // in `SendFundsLinkNative.tsx`).
    private var refundingView: some View {
        VStack(spacing: 0) {
            HStack {
                Spacer()
                Text("Cancel Payment Link")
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

                // explicit Cancel affordance during the refund proving
                // window. Fires `onRefundCancel` which the React layer's
                // `handleRefundCancel` routes through the second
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

    // MARK: - Share Step

    private var shareView: some View {
        ZStack {
            VStack(spacing: 0) {
                ScreenNavBar(
                    title: "Send Funds Via Link",
                    leadingIcon: .close,
                    onLeading: { onDone?() }
                ) {
                    infoTrailingButton
                }
                .padding(.horizontal, 16)

                ScrollView(.vertical, showsIndicators: false) {
                    VStack(spacing: 24) {
                        // "You sent" card
                        sentCard
                            .padding(.top, 24)

                        GradientText(
                            text: "zk.money",
                            font: .system(size: 12, weight: .medium)
                        )

                        // Protection info — disabled in the unreachable
                        // legacy share view (state lives in PaymentLinkAmountView now).
                        EmptyView()

                        // Share section
                        shareSection

                        // Divider
                        Rectangle()
                            .fill(AppTheme.divider)
                            .frame(height: 1)

                        // Payment tracking
                        trackingSection

                        // Cancel button
                        cancelButton
                            .padding(.bottom, 40)
                    }
                    .padding(.horizontal, 24)
                }
            }

            if showQRCode {
                qrCodeOverlay
                    .transition(.opacity)
                    .zIndex(10)
            }
        }
        .animation(.easeInOut(duration: 0.25), value: showQRCode)
    }

    // MARK: - Sent Card

    private var sentCard: some View {
        HStack {
            VStack(alignment: .leading, spacing: 4) {
                Text("You sent")
                    .font(.appCaption)
                    .foregroundColor(.white.opacity(0.8))

                Text("$\(viewModel.amount)")
                    .font(.system(size: 40, weight: .semibold))
                    .modifier(GradientTextModifier())

                HStack(spacing: 4) {
                    Image("usdc-logo", bundle: NativeUIBundle.bundle)
                        .resizable()
                        .aspectRatio(contentMode: .fit)
                        .frame(width: 16, height: 16)
                        .clipShape(Circle())

                    Text("USD")
                        .font(.appCaptionMedium)
                        .foregroundColor(.white)
                }
                .padding(.horizontal, 8)
                .padding(.vertical, 4)
                .background(Color.white.opacity(0.15))
                .clipShape(Capsule())
            }

            Spacer()

            // Gem illustration placeholder
            Image("gem-illustration", bundle: NativeUIBundle.bundle)
                .resizable()
                .aspectRatio(contentMode: .fit)
                .frame(width: 120, height: 120)
        }
        .padding(20)
        .background(purpleCyanGradient)
        .clipShape(RoundedRectangle(cornerRadius: 16))
    }

    // MARK: - Protection Info Card

    private var protectionInfoCard: some View {
        // Unreachable in the redesigned flow. Kept as a stub so the legacy
        // share view still compiles for follow-up cleanup.
        EmptyView()
    }

    // MARK: - Share Section

    private var shareSection: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text("Share the QR code or link to get paid")
                .font(.appCaption)
                .foregroundColor(AppTheme.secondaryText)

            HStack(spacing: 10) {
                Text(viewModel.paylinkUrl.isEmpty ? "paylink.zk.money/..." : viewModel.paylinkUrl)
                    .font(.appBodySemibold)
                    .foregroundColor(.white)
                    .lineLimit(1)

                Button(action: { showQRCode = true }) {
                    Image(systemName: "qrcode")
                        .font(.system(size: 16))
                        .foregroundColor(.white.opacity(0.6))
                }
                .accessibilityIdentifier("qr-code-button")
            }

            HStack(spacing: 8) {
                // Copy link button
                Button(action: {
                    let fullUrl = "https://\(viewModel.paylinkUrl)"
                    UIPasteboard.general.string = fullUrl
                    withAnimation(.spring(response: 0.3, dampingFraction: 0.8)) {
                        linkCopied = true
                    }
                    DispatchQueue.main.asyncAfter(deadline: .now() + 2) {
                        withAnimation { linkCopied = false }
                    }
                    onCopyLink?()
                }) {
                    HStack(spacing: 6) {
                        Image(systemName: linkCopied ? "checkmark" : "doc.on.doc")
                            .font(.appBodyMedium)
                        Text(linkCopied ? "Copied!" : "Copy link")
                            .font(.appCardTitle)
                    }
                    .foregroundColor(.white)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 14)
                    .background(linkCopied ? Color.green.opacity(0.2) : Color.white.opacity(0.06))
                    .clipShape(Capsule())
                }
                .buttonStyle(ScaleButtonStyle())

                // Share button
                Button(action: {
                    let fullUrl = "https://\(viewModel.paylinkUrl)"
                    shareURL(fullUrl)
                    onShareLink?()
                }) {
                    HStack(spacing: 6) {
                        Image(systemName: "square.and.arrow.up")
                            .font(.appBodyMedium)
                        Text("Share")
                            .font(.appCardTitle)
                    }
                    .foregroundColor(.white)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 14)
                    .background(purpleCyanGradient)
                    .clipShape(Capsule())
                }
                .buttonStyle(ScaleButtonStyle())
            }
        }
    }

    // MARK: - Tracking Section

    private var trackingSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Payment tracking")
                .font(.appCaptionMedium)
                .foregroundColor(AppTheme.secondaryText)

            VStack(spacing: 0) {
                // Link created
                HStack(spacing: 12) {
                    Circle()
                        .fill(purpleCyanGradient)
                        .frame(width: 8, height: 8)

                    Text("Link created")
                        .font(.appCaptionMedium)
                        .foregroundColor(.white)

                    Spacer()

                    Text(viewModel.createdTimestamp.isEmpty ? formattedNow : viewModel.createdTimestamp)
                        .font(.appCaption)
                        .foregroundColor(AppTheme.secondaryText)
                }
                .padding(.vertical, 12)

                // Payment claimed
                HStack(spacing: 12) {
                    Circle()
                        .strokeBorder(Color.white.opacity(0.2), lineWidth: 1)
                        .frame(width: 8, height: 8)

                    Text("Payment claimed")
                        .font(.appCaptionMedium)
                        .foregroundColor(AppTheme.secondaryText)

                    Spacer()

                    Text("—")
                        .font(.appCaption)
                        .foregroundColor(AppTheme.secondaryText)
                }
                .padding(.vertical, 12)
            }
            .padding(.horizontal, 16)
            .cardContainer()
        }
    }

    private var formattedNow: String {
        let formatter = DateFormatter()
        formatter.dateFormat = "dd-MM-yyyy HH:mm:ss"
        return formatter.string(from: Date())
    }

    // MARK: - Share Helper

    private func shareURL(_ urlString: String) {
        guard let url = URL(string: urlString) else { return }
        let activityVC = UIActivityViewController(activityItems: [url], applicationActivities: nil)
        if let windowScene = UIApplication.shared.connectedScenes.first as? UIWindowScene,
           let rootVC = windowScene.windows.first?.rootViewController {
            var topVC = rootVC
            while let presented = topVC.presentedViewController {
                topVC = presented
            }
            activityVC.popoverPresentationController?.sourceView = topVC.view
            activityVC.popoverPresentationController?.sourceRect = CGRect(x: topVC.view.bounds.midX, y: topVC.view.bounds.midY, width: 0, height: 0)
            topVC.present(activityVC, animated: true)
        }
    }

    // MARK: - QR Code

    private func generateQRCode(from string: String) -> UIImage? {
        guard let data = string.data(using: .utf8),
              let filter = CIFilter(name: "CIQRCodeGenerator") else { return nil }
        filter.setValue(data, forKey: "inputMessage")
        filter.setValue("M", forKey: "inputCorrectionLevel")

        guard let ciImage = filter.outputImage else { return nil }
        let scale = 10.0
        let transformed = ciImage.transformed(by: CGAffineTransform(scaleX: scale, y: scale))
        let context = CIContext()
        guard let cgImage = context.createCGImage(transformed, from: transformed.extent) else { return nil }
        return UIImage(cgImage: cgImage)
    }

    private var qrCodeOverlay: some View {
        ZStack {
            Color.black.opacity(0.85)
                .ignoresSafeArea()
                .onTapGesture { showQRCode = false }

            VStack(spacing: 24) {
                Text("Scan to claim")
                    .font(.appTitleSmall)
                    .foregroundColor(.white)

                if let qrImage = generateQRCode(from: "https://\(viewModel.paylinkUrl)") {
                    Image(uiImage: qrImage)
                        .interpolation(.none)
                        .resizable()
                        .scaledToFit()
                        .frame(width: 240, height: 240)
                        .padding(20)
                        .background(Color.white)
                        .clipShape(RoundedRectangle(cornerRadius: 16))
                }

                Text(viewModel.paylinkUrl)
                    .font(.appBodyMedium)
                    .foregroundColor(.white.opacity(0.7))

                Text("$\(viewModel.amount) USD")
                    .font(.appTitleMedium)
                    .foregroundColor(.white)

                Button(action: { showQRCode = false }) {
                    Text("Close")
                        .font(.appCardTitle)
                        .foregroundColor(.white)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 14)
                        .background(Color.white.opacity(0.1))
                        .clipShape(Capsule())
                }
                .padding(.horizontal, 40)
            }
        }
    }

    // MARK: - Cancel Button

    private var cancelButton: some View {
        Button(action: { onCancelPaylink?() }) {
            HStack {
                Text("Cancel payment link")
                    .font(.appCardTitle)
                    .foregroundColor(AppTheme.accentPink)

                Spacer()

                Image(systemName: "trash")
                    .font(.appCardTitleMedium)
                    .foregroundColor(AppTheme.accentPink)
            }
            .padding(16)
            .background(AppTheme.pinkSurface)
            .clipShape(RoundedRectangle(cornerRadius: 8))
        }
        .buttonStyle(ScaleButtonStyle())
    }
}

// MARK: - Scroll Dismisses Keyboard (iOS 16+)

private struct ScrollDismissesKeyboardModifier: ViewModifier {
    func body(content: Content) -> some View {
        if #available(iOS 16.0, *) {
            content.scrollDismissesKeyboard(.interactively)
        } else {
            content
        }
    }
}

// MARK: - Confirm sheet presentation

/// Drives the system `.sheet()` chrome for `PaymentLinkConfirmSheet`:
/// fixed-height detent, hidden system drag indicator (the sheet renders
/// its own `SheetDragHandle`), dark-theme background. Mirrors
/// `ConfirmSheetPresentationModifier` in `ContactAmountFlowContentView`.
private struct PaymentLinkConfirmSheetPresentationModifier: ViewModifier {
    func body(content: Content) -> some View {
        if #available(iOS 16.4, *) {
            content
                .presentationDetents([.height(560)])
                .presentationDragIndicator(.hidden)
                .presentationCornerRadius(24)
                .presentationBackground(AppTheme.background)
        } else if #available(iOS 16.0, *) {
            content
                .presentationDetents([.height(560)])
                .presentationDragIndicator(.hidden)
        } else {
            content
        }
    }
}

// MARK: - Refund-confirm sheet presentation

/// `.sheet()` chrome for `RefundConfirmSheet`. Shorter detent than the create
/// confirm sheet (fewer rows). Same dark theme + hidden system indicator.
private struct RefundConfirmSheetPresentationModifier: ViewModifier {
    func body(content: Content) -> some View {
        if #available(iOS 16.4, *) {
            content
                .presentationDetents([.height(360)])
                .presentationDragIndicator(.hidden)
                .presentationCornerRadius(24)
                .presentationBackground(AppTheme.background)
        } else if #available(iOS 16.0, *) {
            content
                .presentationDetents([.height(360)])
                .presentationDragIndicator(.hidden)
        } else {
            content
        }
    }
}

// MARK: - Gradient Text Modifier

private struct GradientTextModifier: ViewModifier {
    func body(content: Content) -> some View {
        content
            .overlay(
                LinearGradient(
                    colors: [.white, Color(hex: "#CACACA")],
                    startPoint: .top,
                    endPoint: .bottom
                )
                .mask(content)
            )
    }
}

// MARK: - Preview

#Preview("Amount Step") {
    let vm = SendFundsLinkViewModel()
    vm.visible = true
    vm.step = "amount"
    vm.senderName = "Honk"
    vm.senderHandle = "@honktheg00se"
    vm.balance = 1234.56
    return ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        SendFundsLinkContentView(
            viewModel: vm,
            onBack: { print("back") },
            onSendTap: { amount, days, prot, kind, val in
                print("send \(amount) \(days) \(prot) \(kind) \(val)")
            },
            onCopyLink: { print("copy") },
            onShareLink: { print("share") },
            onCancelPaylink: { print("cancel") },
            onDone: { print("done") }
        )
    }
}

#Preview("Confirm Step") {
    let vm = SendFundsLinkViewModel()
    vm.visible = true
    vm.step = "confirm"
    vm.amount = "25"
    vm.senderName = "Honk"
    vm.senderHandle = "@honktheg00se"
    vm.balance = 1234.56
    vm.pendingDraft = PaymentLinkDraft(
        amount: 25,
        senderName: "Honk",
        senderHandle: "@honktheg00se",
        isProtected: false,
        bindingType: .email,
        bindingValue: "",
        expiration: .sevenDays
    )
    return ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        SendFundsLinkContentView(
            viewModel: vm,
            onBack: { print("back") },
            onSendTap: { _, _, _, _, _ in },
            onCopyLink: {},
            onShareLink: {},
            onCancelPaylink: {},
            onDone: {}
        )
    }
}

#Preview("Sending Step") {
    let vm = SendFundsLinkViewModel()
    vm.visible = true
    vm.step = "sending"
    vm.amount = "25"
    vm.provingStage = "proving"
    vm.provingElapsed = 8
    return ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        SendFundsLinkContentView(
            viewModel: vm,
            onBack: { print("back") },
            onSendTap: { _, _, _, _, _ in },
            onCopyLink: {},
            onShareLink: {},
            onCancelPaylink: {},
            onDone: {}
        )
    }
}
