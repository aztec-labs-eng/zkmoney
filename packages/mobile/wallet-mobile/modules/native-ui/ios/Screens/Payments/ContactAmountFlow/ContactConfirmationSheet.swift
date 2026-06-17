import SwiftUI

/// Bottom sheet shown after the user taps `Send funds` / `Request funds`.
/// Recaps the From / To parties, the signed amount, estimated time, and fees.
/// Stays mounted from Confirm tap through `result.txHash` resolution — the
/// same modal renders the proving-stage + Cancel
/// (sheetState `.sending`) and the failure UI (sheetState `.failed`).
struct ContactConfirmationSheet: View {
    enum Mode: String {
        case send
        case request

        var title: String {
            switch self {
            case .send: return "Send funds"
            case .request: return "Request funds"
            }
        }
    }

    /// Render variant. Selected by the parent based on React's `flowStep`.
    enum SheetState {
        case confirm
        case sending
        case failed
    }

    let mode: Mode
    var sheetState: SheetState = .confirm
    let contact: PaymentContact
    let amount: Double

    var currentUserName: String = "You"
    var currentUserHandle: String = ""
    var currentUserAvatarColors: [Color] = [AppTheme.purpleAccent, AppTheme.cyanAccent]

    /// In-flow proving stage label (e.g., "Generating witnesses…"). Empty
    /// when the wallet hasn't emitted a stage yet — falls back to "Sending…".
    var provingStage: String = ""
    var provingElapsed: Int = 0
    var errorMessage: String = ""
    /// "generic" | "submitted-tracking-failed" | "cancel-failed". Drives the
    /// `.failed` mode's primary CTA copy + behavior.
    var failureKind: String = "generic"
    /// Request-only: seconds left in the "Cancel (Ns)" undo window (frame 10).
    var cancelCountdown: Int = 0

    @State private var dateLabel: String = ""

    var onClose: () -> Void = {}
    var onConfirm: () -> Void = {}
    var onCancel: () -> Void = {}
    var onRetry: () -> Void = {}
    var onViewActivity: () -> Void = {}
    var onRetryCancel: () -> Void = {}

    var body: some View {
        VStack(spacing: 24) {
            // Custom drag handle (system one is hidden via
            // `.presentationDragIndicator(.hidden)` in the parent modifier)
            // so we can control its distance from the sheet's top edge.
            // The system indicator sits at a fixed ~8pt from the top and
            // can't be pushed down — rendering our own with a `.padding(.top, ...)`
            // is the only way to add breathing room above it.
            SheetDragHandle(opacity: 0.35)
                .padding(.top, 16)

            // The X-close button bypasses `interactiveDismissDisabled`
            // (which only gates swipe-to-dismiss). During `.sending`,
            // forcibly dismissing forces React to setFlowStep("amount")
            // while BB native is still draining the prove, and a re-tap
            // of Confirm then throws `LocalProvingInFlight`. So we render
            // the title-only variant (no `onClose`) during proving.
            if mode == .request {
                // Frame 7458-3118: back chevron (top-left) + left-aligned title.
                requestHeader
            } else {
                ConfirmationSheetHeader(
                    title: "Transaction confirmation",
                    onClose: sheetState == .sending ? nil : onClose
                )
            }

            VStack(alignment: .leading, spacing: 24) {
                if mode == .request {
                    requestBody
                } else {
                    fromToBlock
                    Divider().background(Color.white.opacity(0.1))
                    detailsBlock
                }
            }
            .padding(.top, 8)
            .onAppear {
                if dateLabel.isEmpty { dateLabel = Self.formattedNow() }
            }

            primaryActionArea
        }
        .padding(.horizontal, 24)
        .padding(.bottom, 24)
        // Hug the content height, then draw the card surface here (sheetSurface
        // + 28pt corners). Presented as a custom overlay (see
        // `ContactAmountFlowContentView`), NOT a system `.sheet` — on iOS 26 a
        // `.sheet` wraps content in a Liquid-Glass platter that a clear
        // `presentationBackground` can't suppress. As `primaryActionArea` swaps
        // between the shorter `.confirm` CTA and the taller `.sending` /
        // `.failed` variants the card grows upward from a fixed bottom edge,
        // animated by `.animation(value: sheetState)`.
        .frame(maxWidth: .infinity)
        .background(AppTheme.sheetSurface)
        .clipShape(RoundedRectangle(cornerRadius: 28, style: .continuous))
        .colorScheme(.dark)
        .animation(.easeOut(duration: 0.2), value: sheetState)
    }

    // MARK: - Primary action area (varies by sheetState)

    @ViewBuilder
    private var primaryActionArea: some View {
        switch sheetState {
        case .confirm:
            PrimaryGradientButton(
                title: mode == .request ? "Confirm & request" : "Confirm",
                action: onConfirm
            )
        case .sending:
            if mode == .request {
                requestCancelWindowArea
            } else {
                sendingArea
            }
        case .failed:
            failedArea
        }
    }

    // Frame-10: the request undo window — a gradient button with twin spinners
    // and a live "Cancel (Ns)" countdown. Tapping it aborts the window
    // (onCancel → onRequestLocalCancel → abortRequestWindow on the React side).
    private var requestCancelWindowArea: some View {
        Button(action: onCancel) {
            HStack(spacing: 12) {
                RotatingSpinnerIcon(size: 24, color: .white)
                Spacer(minLength: 0)
                Text("Cancel (\(cancelCountdown)s)")
                    .font(.scaledSen(18, weight: .semibold, relativeTo: .headline))
                    .foregroundColor(.white)
                Spacer(minLength: 0)
                // Balances the leading spinner so the label stays centered
                // (frame 7458-3457 shows a single spinner on the left only).
                Color.clear.frame(width: 24, height: 24)
            }
            .padding(.horizontal, 24)
            .padding(.vertical, 16)
            .frame(maxWidth: .infinity)
            .background(AppTheme.purpleCyanGradient)
            .clipShape(Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("request-cancel-window")
        .accessibilityLabel("Cancel request, \(cancelCountdown) seconds remaining")
    }

    private var sendingArea: some View {
        VStack(spacing: 12) {
            HStack(spacing: 12) {
                RotatingSpinnerIcon(size: 18, color: .white)
                Text(provingStage.isEmpty ? "Sending..." : provingStage)
                    .font(.appBody)
                    .foregroundColor(.white)
                if provingElapsed > 0 {
                    Text("\(provingElapsed)s")
                        .font(.appBodySmall)
                        .foregroundColor(AppTheme.secondaryText)
                }
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 14)
            .background(
                RoundedRectangle(cornerRadius: 12)
                    .fill(AppTheme.divider)
            )

            Button(action: onCancel) {
                Text("Cancel")
                    .font(.appBodyMedium)
                    .foregroundColor(.white)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 14)
                    .background(
                        Capsule().stroke(Color.white.opacity(0.4), lineWidth: 1)
                    )
            }
            .accessibilityIdentifier("send-cancel-during-sending")
        }
    }

    private var failedArea: some View {
        VStack(spacing: 12) {
            if !errorMessage.isEmpty {
                Text(errorMessage)
                    .font(.appBodySmall)
                    .foregroundColor(AppTheme.accentPink)
                    .padding(12)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(
                        RoundedRectangle(cornerRadius: 10)
                            .fill(AppTheme.pinkSurface)
                    )
            }

            switch failureKind {
            case "submitted-tracking-failed":
                PrimaryGradientButton(title: "View in Activity", action: onViewActivity)
            case "cancel-failed":
                PrimaryGradientButton(title: "Retry cancel", action: onRetryCancel)
            default:
                PrimaryGradientButton(title: "Try again", action: onRetry)
            }
        }
    }

    // MARK: - From/To + details (unchanged)

    private var fromToBlock: some View {
        VStack(alignment: .leading, spacing: 8) {
            ConfirmationSheetSectionLabel("From")
            partyCard(party: fromParty, amountText: "-\(formattedAmount)")

            ConfirmationSheetSectionLabel("To")
            partyCard(party: toParty, amountText: "+\(formattedAmount)")
        }
    }

    private func partyCard(party: Party, amountText: String) -> some View {
        ConfirmationSheetPartyCard(
            name: party.name,
            handle: party.handle,
            trailingText: amountText
        ) {
            GradientInitialAvatar(
                name: party.name,
                colors: party.colors,
                size: 44,
                ringed: party.ringed
            )
        }
    }

    private var detailsBlock: some View {
        VStack(spacing: 8) {
            ConfirmationSheetDetailRow(label: "Estimated time", value: "Instant")
            ConfirmationSheetDetailRow(label: "Fees", value: "Free")
        }
        .frame(maxWidth: .infinity)
    }

    // MARK: - Request confirm body (frame 9)

    private var requestBody: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack(spacing: 8) {
                Text("Request from")
                    .font(.scaledSen(14, weight: .bold, relativeTo: .body))
                    .foregroundColor(AppTheme.primaryText)
                Spacer(minLength: 8)
                Text(contact.displayHandle)
                    .font(.scaledSen(14, weight: .semibold, relativeTo: .body))
                    .foregroundColor(AppTheme.primaryText)
                    .lineLimit(1)
                    .minimumScaleFactor(0.7)
            }
            .padding(24)
            .background(requestFromCardBackground)

            VStack(spacing: 20) {
                requestDetailRow("Date", dateLabel)
                requestDetailRow("Fees", "Free")
                requestDetailRow("Estimated time", "Instant")
                Divider().background(Color.white.opacity(0.1))
                requestDetailRow("Amount", formattedAmount, emphasized: true)
            }
            .padding(24)
            .background(requestCardBackground)
        }
    }

    /// Frame 7458-3118: circular back chevron pinned top-left, title centered.
    private var requestHeader: some View {
        ZStack {
            Text("Confirm request")
                .font(.appTitleSmall)
                .tracking(0.3)
                .foregroundColor(.white)
                .frame(maxWidth: .infinity)

            HStack {
                GlassCircleButton(
                    action: { if sheetState != .sending { onClose() } },
                    accessibilityLabel: "Back"
                ) {
                    BackArrowShape()
                        .fill(Color.white)
                        .frame(width: 13, height: 11.25)
                }
                .opacity(sheetState == .sending ? 0.4 : 1)

                Spacer(minLength: 0)
            }
        }
    }

    /// "Request from" card border — purple→cyan gradient (frame 7458-3118).
    private var requestFromCardBackground: some View {
        RoundedRectangle(cornerRadius: 16)
            .fill(Color.white.opacity(0.05))
            .overlay(
                RoundedRectangle(cornerRadius: 16)
                    .strokeBorder(AppTheme.purpleCyanGradient, lineWidth: 1)
            )
    }

    /// Flat hairline card (details block).
    private var requestCardBackground: some View {
        RoundedRectangle(cornerRadius: 16)
            .fill(Color.white.opacity(0.05))
            .overlay(
                RoundedRectangle(cornerRadius: 16)
                    .stroke(Color.white.opacity(0.1), lineWidth: 1)
            )
    }

    private func requestDetailRow(
        _ label: String,
        _ value: String,
        emphasized: Bool = false
    ) -> some View {
        HStack {
            Text(label)
                .font(.scaledSen(emphasized ? 16 : 14, weight: .regular, relativeTo: .body))
                .foregroundColor(AppTheme.secondaryText)
            Spacer()
            Text(value)
                .font(.scaledSen(emphasized ? 16 : 14, weight: .semibold, relativeTo: .body))
                .foregroundColor(AppTheme.primaryText)
        }
    }

    private static func formattedNow() -> String {
        let formatter = DateFormatter()
        formatter.dateFormat = "HH:mm"
        return "Today, \(formatter.string(from: Date()))"
    }

    private struct Party {
        let name: String
        let handle: String
        let colors: [Color]
        let ringed: Bool
    }

    private var currentUserParty: Party {
        Party(
            name: currentUserName,
            handle: currentUserHandle,
            colors: currentUserAvatarColors,
            ringed: true
        )
    }

    private var contactParty: Party {
        Party(
            name: contact.name,
            handle: contact.tag,
            colors: contact.avatarColors,
            ringed: false
        )
    }

    private var fromParty: Party {
        switch mode {
        case .send: return currentUserParty
        case .request: return contactParty
        }
    }

    private var toParty: Party {
        switch mode {
        case .send: return contactParty
        case .request: return currentUserParty
        }
    }

    private var formattedAmount: String {
        let formatter = NumberFormatter()
        formatter.numberStyle = .currency
        formatter.currencySymbol = "$"
        // Figma shows whole amounts without decimals ("$10"), cents only when
        // present ("$10.50").
        formatter.minimumFractionDigits = amount.rounded() == amount ? 0 : 2
        formatter.maximumFractionDigits = 2
        return formatter.string(from: NSNumber(value: amount)) ?? "$0"
    }
}

// MARK: - Preview

private let previewContactConfirmation = PaymentContact(
    id: "alice",
    name: "Alice Anderson",
    tag: "@alice",
    address: nil,
    addressKind: "aztec-l2",
    provenance: nil,
    avatarColors: [AppTheme.purpleAccent, AppTheme.cyanAccent]
)

#Preview("Send") {
    ZStack {
        AppTheme.background.ignoresSafeArea()
        ContactConfirmationSheet(
            mode: .send,
            contact: previewContactConfirmation,
            amount: 42.5,
            currentUserName: "Honk",
            currentUserHandle: "@honktheg00se",
            onClose: { print("close") },
            onConfirm: { print("confirm") }
        )
    }
}

#Preview("Request") {
    ZStack {
        AppTheme.background.ignoresSafeArea()
        ContactConfirmationSheet(
            mode: .request,
            contact: previewContactConfirmation,
            amount: 250,
            currentUserName: "Honk",
            currentUserHandle: "@honktheg00se",
            onClose: { print("close") },
            onConfirm: { print("confirm") }
        )
    }
}

#Preview("Request - Cancel window") {
    ZStack {
        AppTheme.background.ignoresSafeArea()
        ContactConfirmationSheet(
            mode: .request,
            sheetState: .sending,
            contact: previewContactConfirmation,
            amount: 10,
            currentUserName: "Honk",
            currentUserHandle: "@honktheg00se",
            cancelCountdown: 5,
            onCancel: { print("cancel-window") }
        )
    }
}
