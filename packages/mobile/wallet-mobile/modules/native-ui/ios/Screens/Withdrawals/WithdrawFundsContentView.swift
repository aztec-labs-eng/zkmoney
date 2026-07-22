import SwiftUI
import UIKit

// MARK: - Withdraw Funds Content View
//
// L2→L1 withdraw, redesigned onto the send-to-existing-user visual language
// (Figma 7458-5366 / 7585-9149 amount · 7585-9420 confirm · 7585-9570 sending ·
// 7585-9703 detail-pending · 7585-9891 detail-completed). The recipient is an
// L1 address (not a contact) and the cards carry Token (BOLD) + Network
// (Ethereum ERC20) rows.
//
// Step machine (React-driven via useWithdrawFlow):
//   - amount   → recipient header + glass "Send ↗" amount card + Token/Network
//                + chips + system decimal-pad + "Send money" CTA
//   - confirm  → bottom sheet ("Confirm details" + Send-to + details +
//                Token/Network + "Confirm & Send")
//   - sending  → same sheet, CTA morphs to the gradient "Cancel (Ns)" 5s undo
//                window (overlaps proving; cancel aborts off-chain)
//   - detail   → sent-transfer detail sheet (Sent pill + amount + Status row,
//                pending amber spinner → green Completed); "Cancel transaction"
//                while pending
//   - failed   → error + Try again
//
// The amount card / confirm sheet / detail sheet borrow their visual treatments
// from the contact-send sheets (ContactAmountFlowContentView /
// ContactConfirmationSheet / ContactChatDetailSheet) — copied here rather than
// imported so the shared contact flow can't regress.
struct WithdrawFundsContentView: View {
    @ObservedObject var viewModel: WithdrawFundsViewModel
    /// Amount-step back (→ dismiss) AND confirm-sheet back (→ amount). The
    /// integration branches on `viewModel.step`.
    var onBack: (() -> Void)?
    var onAmountEntered: ((String) -> Void)?
    var onConfirmTap: (() -> Void)?
    /// Detail/failed close + back → dismiss the flow.
    var onDone: (() -> Void)?
    var onRetry: (() -> Void)?
    /// Cancel during the 5s window OR "Cancel transaction" on the pending
    /// detail. Routes to React's withdrawFlow.cancel() (off-chain abort if
    /// still pre-submit, else the "view in Activity" pointer).
    var onRequestLocalCancel: (() -> Void)?

    @State private var amountText: String = ""
    @FocusState private var isAmountFocused: Bool
    /// Live downward drag of the confirm/detail overlay (swipe-to-dismiss).
    @State private var dragOffset: CGFloat = 0
    /// Stamped once when the sheet first appears so confirm + detail share one
    /// "Today, HH:mm" Date. Cleared on dismiss.
    @State private var dateLabel: String = ""

    private let networkDisplay = "Ethereum (ERC20)"

    private var amountValue: Double { parseAmount(amountText) ?? 0 }
    private var canSubmit: Bool { amountValue > 0 }

    /// True when the typed amount exceeds the spendable balance. Gated on a
    /// positive balance so a still-loading balance (defaults to 0) doesn't
    /// falsely flag every amount (mirrors ContactAmountFlow.isOverspent).
    private var isOverspent: Bool {
        viewModel.balanceRaw > 0 && amountValue > viewModel.balanceRaw
    }

    private var displayRecipient: String { compactAddress(viewModel.recipientAddress) }
    private var displayLabel: String {
        let alias = viewModel.recipientAlias.trimmingCharacters(in: .whitespaces)
        return alias.isEmpty ? displayRecipient : alias
    }
    private var hasAlias: Bool {
        !viewModel.recipientAlias.trimmingCharacters(in: .whitespaces).isEmpty
    }

    private var sheetVisible: Bool {
        viewModel.step == "confirm" || viewModel.step == "sending"
            || viewModel.step == "detail" || viewModel.step == "failed"
    }

    var body: some View {
        ZStack {
            mainContent

            // Confirm / sending / detail / failed — a floating custom overlay
            // (not a system `.sheet`: on iOS 26 a `.sheet` keeps a Liquid-Glass
            // platter a clear background can't suppress). Drawn over a dimmed
            // scrim; the amount screen stays visible behind it.
            if sheetVisible {
                Color.black.opacity(0.6 * (1 - min(dragOffset / 500, 0.6)))
                    .ignoresSafeArea()
                    .transition(.opacity)
                    .onTapGesture {
                        if viewModel.step == "confirm" { onBack?() }
                    }

                VStack(spacing: 0) {
                    Spacer(minLength: 0)
                    sheetCard
                        .padding(.horizontal, 12)
                        .padding(.bottom, 12)
                        .offset(y: dragOffset)
                        .gesture(sheetDismissDrag)
                }
                .transition(.move(edge: .bottom).combined(with: .opacity))
            }
        }
        .animation(.easeOut(duration: 0.25), value: sheetVisible)
        .opacity(viewModel.visible ? 1 : 0)
        .allowsHitTesting(viewModel.visible)
        .colorScheme(.dark)
        .disableScrollViewTouchDelay()
        .onChange(of: viewModel.visible) { isVisible in
            if isVisible {
                if viewModel.step == "amount" {
                    amountText = viewModel.amount
                    isAmountFocused = true
                }
            } else {
                isAmountFocused = false
                amountText = ""
                dateLabel = ""
            }
        }
        .onChange(of: viewModel.step) { newStep in
            guard viewModel.visible else { return }
            if newStep == "amount" {
                // Fresh entry (initiate clears amount) or back-from-confirm
                // (amount preserved) — restore from the hook's amount.
                amountText = viewModel.amount
            }
            isAmountFocused = (newStep == "amount")
            if (newStep == "confirm" || newStep == "detail") && dateLabel.isEmpty {
                dateLabel = Self.formattedNow()
            }
        }
        .onChange(of: sheetVisible) { shown in
            if shown { dragOffset = 0 }
        }
    }

    /// Swipe-to-dismiss for the overlay. Only `confirm` (→ back to amount) and
    /// `detail` (→ dismiss) are dismissible; `sending` is locked so a prove
    /// can't be torn off, `failed` flows through its CTAs.
    private var sheetDismissDrag: some Gesture {
        DragGesture()
            .onChanged { value in
                guard viewModel.step == "confirm" || viewModel.step == "detail" else { return }
                dragOffset = max(0, value.translation.height)
            }
            .onEnded { value in
                guard viewModel.step == "confirm" || viewModel.step == "detail" else { return }
                let dismissed = value.translation.height > 140
                    || value.predictedEndTranslation.height > 320
                if dismissed {
                    if viewModel.step == "confirm" { onBack?() } else { onDone?() }
                } else {
                    withAnimation(.spring(response: 0.3, dampingFraction: 0.85)) {
                        dragOffset = 0
                    }
                }
            }
    }

    // MARK: - Main content (amount step)

    private var mainContent: some View {
        ZStack(alignment: .top) {
            AuroraBackground()

            ScrollView(.vertical, showsIndicators: false) {
                VStack(spacing: 12) {
                    balanceMaxRow
                    amountCard
                    if isOverspent {
                        Text("You don't have enough balance.")
                            .font(.appBodySmall)
                            .foregroundColor(AppTheme.accentPink)
                            .frame(maxWidth: .infinity, alignment: .center)
                    }
                    tokenNetworkCard
                }
                .padding(.horizontal, 24)
                .padding(.top, 104)
            }
            .scrollDismissesKeyboardCompat(.immediately)
            .contentShape(Rectangle())
            .onTapGesture { dismissKeyboard() }
            .safeAreaInset(edge: .bottom, spacing: 0) { bottomBar }

            topBar
        }
    }

    // MARK: - Top bar (recipient header)

    private var topBar: some View {
        ZStack {
            recipientTitle
                .frame(maxWidth: .infinity)
                .padding(.horizontal, 64)

            HStack {
                GlassCircleButton(
                    action: {
                        isAmountFocused = false
                        onBack?()
                    },
                    accessibilityLabel: "Back"
                ) {
                    BackArrowShape()
                        .fill(Color.white)
                        .frame(width: 13, height: 11.25)
                }
                Spacer(minLength: 0)
                recipientWalletIcon
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
        .background(alignment: .top) {
            AuroraTopBarBackdrop(maskFadeStart: 0.5)
                .ignoresSafeArea(edges: .top)
                .allowsHitTesting(false)
        }
    }

    private var recipientTitle: some View {
        VStack(spacing: 2) {
            Text(displayLabel)
                .font(.scaledSen(18, weight: .semibold))
                .foregroundStyle(AppTheme.titleTextGradient)
                .lineLimit(1)
            if hasAlias {
                Text(displayRecipient)
                    .font(.scaledSen(12, weight: .medium))
                    .foregroundColor(AppTheme.secondaryText)
                    .lineLimit(1)
            }
        }
    }

    /// 44pt purple→cyan gradient circle + a white wallet-line glyph (Figma
    /// 7458-5366 trailing icon — generic, not the wallet's brand logo).
    private var recipientWalletIcon: some View {
        ZStack {
            Circle()
                .fill(AppTheme.purpleCyanGradient)
                .frame(width: 44, height: 44)
            Image("icon-wallet-line", bundle: NativeUIBundle.bundle)
                .renderingMode(.template)
                .resizable()
                .scaledToFit()
                .frame(width: 20, height: 20)
                .foregroundColor(.white)
        }
        .shadow(color: .black.opacity(0.1), radius: 11.99)
        .accessibilityHidden(true)
    }

    // MARK: - Amount card + balance + Token/Network

    /// `Balance: $X` (left) + `MAX` (right).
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

    private var formattedBalance: String {
        let formatter = NumberFormatter()
        formatter.numberStyle = .currency
        formatter.currencySymbol = "$"
        formatter.maximumFractionDigits =
            viewModel.balanceRaw.truncatingRemainder(dividingBy: 1) == 0 ? 0 : 2
        return formatter.string(from: NSNumber(value: viewModel.balanceRaw)) ?? "$0"
    }

    private func fillMax() {
        let bal = viewModel.balanceRaw
        guard bal > 0 else { return }
        amountText = bal == bal.rounded() ? String(Int(bal)) : String(bal)
        isAmountFocused = true
    }

    /// Glass card: a "Send ↗" pill over a large signless `$amount`.
    private var amountCard: some View {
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

            amountField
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

    private var amountField: some View {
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
        .foregroundColor(amountColor)
        .tint(AppTheme.purpleAccent)
        .lineLimit(1)
    }

    private var amountColor: Color {
        if amountText.isEmpty { return AppTheme.secondaryText }
        return isOverspent ? AppTheme.accentPink : AppTheme.primaryText
    }

    /// Token (BOLD) + Network (Ethereum ERC20) rows — a separate hairline card
    /// below the amount card (Figma 7585-9132). Reused verbatim on the confirm
    /// + detail sheets.
    private var tokenNetworkCard: some View {
        VStack(spacing: 20) {
            HStack {
                Text("Token")
                    .font(.scaledSen(14, weight: .regular))
                    .foregroundColor(AppTheme.secondaryText)
                Spacer()
                HStack(spacing: 6) {
                    Image("bold-logo", bundle: NativeUIBundle.bundle)
                        .resizable()
                        .scaledToFit()
                        .frame(width: 16, height: 16)
                    Text(viewModel.tokenSymbol)
                        .font(.scaledSen(14, weight: .semibold))
                        .foregroundColor(AppTheme.primaryText)
                }
            }
            HStack {
                Text("Network")
                    .font(.scaledSen(14, weight: .regular))
                    .foregroundColor(AppTheme.secondaryText)
                Spacer()
                HStack(spacing: 6) {
                    Image("eth-network-icon", bundle: NativeUIBundle.bundle)
                        .resizable()
                        .scaledToFit()
                        .frame(width: 16, height: 16)
                    Text(networkDisplay)
                        .font(.scaledSen(14, weight: .semibold))
                        .foregroundColor(AppTheme.primaryText)
                }
            }
        }
        .padding(24)
        .background(hairlineCardBackground)
    }

    // MARK: - Bottom bar (CTA + chips)

    private var bottomBar: some View {
        VStack(spacing: 12) {
            PrimaryGradientButton(title: "Send money", isDisabled: !canSubmit) {
                guard canSubmit else { return }
                // Overspend: the CTA stays an active gradient per Figma but
                // tapping doesn't proceed — the helper above explains why.
                guard !isOverspent else { return }
                isAmountFocused = false
                onAmountEntered?(canonicalAmountText(amountText))
            }

            AmountChipRow(values: [10, 25, 50, 250], glass: true) { value in
                amountText = String(value)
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
        .contentShape(Rectangle())
        .onTapGesture {}
        .background(alignment: .bottom) {
            TopRoundedRectangle(radius: 24)
                .fill(AppTheme.background)
                .opacity(isAmountFocused ? 1 : 0)
                .animation(.easeInOut(duration: 0.2), value: isAmountFocused)
                .ignoresSafeArea(.container, edges: .bottom)
                .allowsHitTesting(false)
        }
    }

    // MARK: - Overlay sheet (confirm / sending / detail / failed)

    @ViewBuilder
    private var sheetCard: some View {
        switch viewModel.step {
        case "detail":
            detailSheet
        case "failed":
            failedSheet
        default:
            confirmSheet
        }
    }

    // Confirm (7585-9420) + sending (7585-9570): one card; the CTA morphs from
    // "Confirm & Send" to the gradient "Cancel (Ns)" countdown.
    private var confirmSheet: some View {
        let sending = viewModel.step == "sending"
        return VStack(spacing: 24) {
            SheetDragHandle(opacity: 0.3)
                .padding(.top, 16)

            sheetHeader(title: "Confirm details", backDisabled: sending) { onBack?() }

            VStack(spacing: 16) {
                sendToCard
                VStack(spacing: 20) {
                    detailRow("Date", dateLabel)
                    detailRow("Fees", "Free")
                    detailRow("Estimated time", etaDisplay)
                    Divider().background(Color.white.opacity(0.1))
                    detailRow("Amount", formattedAmount, emphasized: true)
                }
                .padding(24)
                .background(hairlineCardBackground)
                tokenNetworkCard
            }

            if sending {
                cancelWindowArea
            } else {
                PrimaryGradientButton(title: "Confirm & Send") { onConfirmTap?() }
            }
        }
        .padding(.horizontal, 24)
        .padding(.bottom, 24)
        .frame(maxWidth: .infinity)
        .background(AppTheme.sheetSurface)
        .clipShape(RoundedRectangle(cornerRadius: 24, style: .continuous))
        .colorScheme(.dark)
        .animation(.easeOut(duration: 0.2), value: viewModel.step)
        .onAppear { if dateLabel.isEmpty { dateLabel = Self.formattedNow() } }
    }

    // Sent-transfer detail (7585-9703 pending / 7585-9891 completed).
    private var detailSheet: some View {
        let status = viewModel.txStatus
        return VStack(spacing: 16) {
            SheetDragHandle(opacity: 0.3)
                .padding(.top, 16)

            HStack {
                GlassCircleButton(action: { onDone?() }, accessibilityLabel: "Back") {
                    BackArrowShape()
                        .fill(Color.white)
                        .frame(width: 13, height: 11.25)
                }
                Spacer()
            }

            VStack(spacing: 12) {
                sentPill(status: status)
                Text(formattedAmount)
                    .font(.scaledSen(50, weight: .semibold, relativeTo: .largeTitle))
                    .foregroundColor(.white)
                    .strikethrough(status == "failed", color: .white)
                    .lineLimit(1)
                    .minimumScaleFactor(0.5)
            }

            sendToCard

            VStack(spacing: 20) {
                detailRow("Date", dateLabel)
                detailRow("Fees", "Free")
                detailRow("Estimated time", etaDisplay)
                Divider().background(Color.white.opacity(0.1))
                statusRow(status: status)
            }
            .padding(24)
            .background(hairlineCardBackground)

            tokenNetworkCard

            if status == "pending" {
                destructiveCapsuleButton("Cancel transaction") { onRequestLocalCancel?() }
            }
        }
        .padding(.horizontal, 24)
        .padding(.bottom, 24)
        .frame(maxWidth: .infinity)
        .background(AppTheme.sheetSurface)
        .clipShape(RoundedRectangle(cornerRadius: 24, style: .continuous))
        .colorScheme(.dark)
        .onAppear { if dateLabel.isEmpty { dateLabel = Self.formattedNow() } }
    }

    private var failedSheet: some View {
        VStack(spacing: 20) {
            SheetDragHandle(opacity: 0.3)
                .padding(.top, 16)

            sheetHeader(title: "Withdrawal failed", backDisabled: false) { onDone?() }

            if !viewModel.errorMessage.isEmpty {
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

            VStack(spacing: 10) {
                PrimaryGradientButton(title: "Try again") { onRetry?() }
                Button(action: { onDone?() }) {
                    Text("Close")
                        .font(.appBodyMedium)
                        .foregroundColor(AppTheme.secondaryText)
                }
                .buttonStyle(.plain)
            }
        }
        .padding(.horizontal, 24)
        .padding(.bottom, 24)
        .frame(maxWidth: .infinity)
        .background(AppTheme.sheetSurface)
        .clipShape(RoundedRectangle(cornerRadius: 24, style: .continuous))
        .colorScheme(.dark)
    }

    // MARK: - Sheet building blocks

    /// Circular back/close chevron pinned top-left + centered title.
    private func sheetHeader(
        title: String,
        backDisabled: Bool,
        onLeading: @escaping () -> Void
    ) -> some View {
        ZStack {
            Text(title)
                .font(.appTitleSmall)
                .tracking(0.3)
                .foregroundColor(.white)
                .frame(maxWidth: .infinity)

            HStack {
                GlassCircleButton(
                    action: { if !backDisabled { onLeading() } },
                    accessibilityLabel: "Back"
                ) {
                    BackArrowShape()
                        .fill(Color.white)
                        .frame(width: 13, height: 11.25)
                }
                .opacity(backDisabled ? 0.4 : 1)
                Spacer(minLength: 0)
            }
        }
    }

    /// "Send to" + truncated address — purple→cyan gradient border.
    private var sendToCard: some View {
        HStack(spacing: 8) {
            Text("Send to")
                .font(.scaledSen(14, weight: .bold))
                .foregroundColor(AppTheme.primaryText)
            Spacer(minLength: 8)
            Text(displayRecipient)
                .font(.scaledSen(14, weight: .semibold))
                .foregroundColor(AppTheme.primaryText)
                .lineLimit(1)
                .truncationMode(.middle)
        }
        .padding(24)
        .background(gradientBorderCardBackground)
    }

    /// The in-flight cancel affordance — a gradient button with a spinner + a
    /// fixed 40s "Cancel (Ns)" countdown. The countdown pauses while the passkey
    /// modal is up (`viewModel.signing`) and keeps spinning past 0 until the L2
    /// burn is actually submitted, at which point the modal flips to `detail`.
    /// Mirrors the paylink `PaylinkProvingSheet`. Tapping it aborts the
    /// in-flight prove off-chain via React's withdrawFlow.cancel().
    private var cancelWindowArea: some View {
        WithdrawCancelButton(paused: viewModel.signing) { onRequestLocalCancel?() }
    }

    private func sentPill(status: String) -> some View {
        let pink = status == "failed"
        return LiquidGlassPill(
            label: "Sent",
            icon: "",
            customIcon: AnyView(
                ShareForwardFillIconShape()
                    .fill(pink ? AppTheme.accentPink : Color.white)
                    .frame(width: 12, height: 12)
            ),
            foreground: pink ? AppTheme.accentPink : .white,
            fallbackFill: pink ? AppTheme.accentPink.opacity(0.03) : Color(hex: "#FDFDFD").opacity(0.03)
        )
    }

    @ViewBuilder
    private func statusRow(status: String) -> some View {
        HStack {
            Text("Status")
                .font(.scaledSen(14, weight: .regular))
                .foregroundColor(AppTheme.secondaryText)
            Spacer()
            switch status {
            case "completed":
                HStack(spacing: 6) {
                    Circle().fill(AppTheme.accentGreen).frame(width: 8, height: 8)
                    Text("Completed")
                        .font(.scaledSen(14, weight: .semibold))
                        .foregroundColor(AppTheme.accentGreen)
                }
            case "failed":
                HStack(spacing: 6) {
                    Image(systemName: "xmark")
                        .font(.system(size: 10, weight: .bold))
                        .foregroundColor(AppTheme.accentPink)
                    Text("Failed")
                        .font(.scaledSen(14, weight: .semibold))
                        .foregroundColor(AppTheme.accentPink)
                }
            default:
                // pending — amber spinner + best-effort ETA ("3 minutes...").
                HStack(spacing: 6) {
                    RotatingSpinnerIcon(size: 8, color: AppTheme.accentGold)
                    Text(viewModel.statusRemaining.isEmpty ? "Pending" : viewModel.statusRemaining)
                        .font(.scaledSen(14, weight: .semibold))
                        .foregroundColor(AppTheme.accentGold)
                }
            }
        }
    }

    /// Centered destructive capsule (accent-pink 5% fill, white 10% hairline) —
    /// "Cancel transaction" on the pending detail (Figma 7585-9703).
    private func destructiveCapsuleButton(
        _ label: String,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            Text(label)
                .font(.scaledSen(18, weight: .semibold, relativeTo: .headline))
                .foregroundColor(AppTheme.accentPink)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 16)
                .background(
                    Capsule()
                        .fill(AppTheme.accentPink.opacity(0.05))
                        .overlay(
                            Capsule()
                                .strokeBorder(Color.white.opacity(0.1), lineWidth: 1)
                        )
                )
        }
        .buttonStyle(ScaleButtonStyle())
    }

    private func detailRow(_ label: String, _ value: String, emphasized: Bool = false) -> some View {
        HStack {
            Text(label)
                .font(.scaledSen(emphasized ? 16 : 14, weight: .regular))
                .foregroundColor(AppTheme.secondaryText)
            Spacer()
            Text(value)
                .font(.scaledSen(emphasized ? 16 : 14, weight: .semibold))
                .foregroundColor(AppTheme.primaryText)
        }
    }

    private var hairlineCardBackground: some View {
        RoundedRectangle(cornerRadius: 16)
            .fill(Color.white.opacity(0.05))
            .overlay(
                RoundedRectangle(cornerRadius: 16)
                    .stroke(Color.white.opacity(0.1), lineWidth: 1)
            )
    }

    private var gradientBorderCardBackground: some View {
        RoundedRectangle(cornerRadius: 16)
            .fill(Color.white.opacity(0.05))
            .overlay(
                RoundedRectangle(cornerRadius: 16)
                    .strokeBorder(AppTheme.purpleCyanGradient, lineWidth: 1)
            )
    }

    // MARK: - Helpers

    private var etaDisplay: String {
        viewModel.etaText.isEmpty ? "~15 minutes" : viewModel.etaText
    }

    private var formattedAmount: String {
        let value = parseAmount(viewModel.amount) ?? amountValue
        let formatter = NumberFormatter()
        formatter.numberStyle = .currency
        formatter.currencySymbol = "$"
        formatter.minimumFractionDigits = value.rounded() == value ? 0 : 2
        formatter.maximumFractionDigits = 2
        return formatter.string(from: NSNumber(value: value)) ?? "$0"
    }

    private func dismissKeyboard() {
        isAmountFocused = false
        UIApplication.shared.sendAction(
            #selector(UIResponder.resignFirstResponder),
            to: nil, from: nil, for: nil
        )
    }

    private static func formattedNow() -> String {
        let formatter = DateFormatter()
        formatter.dateFormat = "HH:mm"
        return "Today, \(formatter.string(from: Date()))"
    }
}

// MARK: - Cancel button (fixed proving-estimate countdown)

/// Gradient "Cancel (Ns)" CTA shown during the `sending` step — a fixed 40s
/// proving estimate that counts down, then drops the parenthetical and just
/// reads "Cancel" once proving outlasts the estimate (the spinner keeps
/// spinning until the L2 burn is submitted and the modal flips to `detail`).
/// Modelled on the paylink `PaylinkProvingSheet` so both flows share one cancel
/// model: a SwiftUI-local timer, not a per-second prop pushed across the bridge.
private struct WithdrawCancelButton: View {
    /// Freezes the countdown while a native passkey/WebAuthn modal is up — the
    /// manual signature is user-paced and shouldn't count against the estimate.
    var paused: Bool = false
    var onCancel: () -> Void

    /// Seconds left in the fixed proving estimate. Counts down to 0, then the
    /// label drops the parenthetical. `@State` so it survives parent re-renders;
    /// a fresh `sending` step (new prove) re-mounts this view and starts at 40.
    @State private var remaining = 40
    /// Held in `@State` so the publisher is created once and the 1s cadence
    /// isn't reset by re-renders (an inline `Timer.publish` would restart the
    /// interval on every render).
    @State private var timer = Timer.publish(every: 1, on: .main, in: .common).autoconnect()

    var body: some View {
        Button(action: onCancel) {
            HStack(spacing: 12) {
                RotatingSpinnerIcon(size: 24, color: .white)
                Spacer(minLength: 0)
                Text(remaining > 0 ? "Cancel (\(remaining)s)" : "Cancel")
                    .font(.scaledSen(18, weight: .semibold, relativeTo: .headline))
                    .foregroundColor(.white)
                Spacer(minLength: 0)
                Color.clear.frame(width: 24, height: 24)
            }
            .padding(.horizontal, 24)
            .padding(.vertical, 16)
            .frame(maxWidth: .infinity)
            .background(AppTheme.purpleCyanGradient)
            .clipShape(Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("withdraw-cancel-window")
        .accessibilityLabel(
            remaining > 0
                ? "Cancel withdrawal, \(remaining) seconds remaining"
                : "Cancel withdrawal"
        )
        .onReceive(timer) { _ in
            guard !paused, remaining > 0 else { return }
            remaining -= 1
        }
    }
}

// MARK: - Preview

private func makeWithdrawVM(step: String) -> WithdrawFundsViewModel {
    let vm = WithdrawFundsViewModel()
    vm.visible = true
    vm.step = step
    vm.recipientAddress = "0x4a88F2C9b1E3aBcDeF0123456789C7b0E3d6A9f"
    vm.recipientAlias = "Rainbow"
    vm.recipientProvenance = "saved-recipient"
    vm.amount = "100"
    vm.balanceDisplay = "$200"
    vm.balanceRaw = 200
    vm.tokenSymbol = "BOLD"
    vm.etaText = "~15 minutes"
    return vm
}

#Preview("Amount") {
    WithdrawFundsContentView(
        viewModel: makeWithdrawVM(step: "amount"),
        onBack: {}, onAmountEntered: { _ in }, onConfirmTap: {},
        onDone: {}, onRetry: {}, onRequestLocalCancel: {}
    )
}

#Preview("Confirm") {
    WithdrawFundsContentView(
        viewModel: makeWithdrawVM(step: "confirm"),
        onBack: {}, onAmountEntered: { _ in }, onConfirmTap: {},
        onDone: {}, onRetry: {}, onRequestLocalCancel: {}
    )
}

#Preview("Sending — Cancel window") {
    WithdrawFundsContentView(
        viewModel: makeWithdrawVM(step: "sending"),
        onBack: {}, onAmountEntered: { _ in }, onConfirmTap: {},
        onDone: {}, onRetry: {}, onRequestLocalCancel: {}
    )
}

#Preview("Detail — pending") {
    let vm = makeWithdrawVM(step: "detail")
    vm.txStatus = "pending"
    vm.statusRemaining = "3 minutes..."
    return WithdrawFundsContentView(
        viewModel: vm,
        onBack: {}, onAmountEntered: { _ in }, onConfirmTap: {},
        onDone: {}, onRetry: {}, onRequestLocalCancel: {}
    )
}

#Preview("Detail — completed") {
    let vm = makeWithdrawVM(step: "detail")
    vm.txStatus = "completed"
    return WithdrawFundsContentView(
        viewModel: vm,
        onBack: {}, onAmountEntered: { _ in }, onConfirmTap: {},
        onDone: {}, onRetry: {}, onRequestLocalCancel: {}
    )
}
