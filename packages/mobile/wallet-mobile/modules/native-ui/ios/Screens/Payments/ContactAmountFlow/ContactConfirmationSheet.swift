import SwiftUI

/// Bottom sheet shown after the user taps `Send money` / `Request money`.
/// Recaps the recipient ("Send to" / "Request from"), the date, fees, estimated
/// time, and amount (frames 7458-5857 send / 7458-3118 request). Stays mounted
/// from Confirm tap through `result.txHash` resolution — the same modal renders
/// the gradient "Cancel (Ns)" countdown (sheetState `.sending`) and the failure
/// UI (sheetState `.failed`).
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
    /// Send-only: true while the native passkey modal is up. Freezes the send
    /// `.sending` Cancel-button countdown (the manual signature is user-paced),
    /// mirroring the paylink proving sheet's `paused`.
    var signing: Bool = false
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
            SheetDragHandle(opacity: 0.3)
                .padding(.top, 16)

            // Circular back chevron pinned top-left + centered title (frames
            // 7458-3118 request / 7458-5857 send). The back button is disabled
            // during `.sending` so the modal can't be torn down while BB native
            // is still draining the prove (a re-tap of Confirm would then throw
            // `LocalProvingInFlight`).
            sheetHeader

            confirmBody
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
        .clipShape(RoundedRectangle(cornerRadius: 24, style: .continuous))
        .colorScheme(.dark)
        .animation(.easeOut(duration: 0.2), value: sheetState)
    }

    // MARK: - Primary action area (varies by sheetState)

    @ViewBuilder
    private var primaryActionArea: some View {
        switch sheetState {
        case .confirm:
            PrimaryGradientButton(
                title: mode == .request ? "Confirm & request" : "Confirm & send",
                action: onConfirm
            )
        case .sending:
            if mode == .request {
                // Request keeps the 5s React-driven undo window (frame 7458-3457):
                // at 0 the request is persisted, so the countdown is meaningful.
                cancelWindowArea
            } else {
                // Send adopts the paylink proving-sheet Cancel button: a mounted
                // gradient Cancel whose countdown pauses while the passkey modal
                // is up and drops to plain "Cancel" past the estimate. It does
                // NOT auto-dismiss — the sheet closes on signature success (React
                // flips `step` to "handed-off"). Tapping aborts the in-flight
                // prove via `onCancel` (→ wallet.requestLocalCancel()).
                SendProvingCancelButton(paused: signing, onCancel: onCancel)
            }
        case .failed:
            failedArea
        }
    }

    // Request-only undo window — a gradient button with a spinner and a live
    // "Cancel (Ns)" countdown (frame 7458-3457). Tapping it aborts the window
    // (onCancel → onRequestLocalCancel → abortRequestWindow on the React side).
    // The send `.sending` action uses `SendProvingCancelButton` instead.
    private var cancelWindowArea: some View {
        Button(action: onCancel) {
            HStack(spacing: 12) {
                RotatingSpinnerIcon(size: 24, color: .white)
                Spacer(minLength: 0)
                Text("Cancel (\(cancelCountdown)s)")
                    .font(.scaledSen(18, weight: .semibold, relativeTo: .headline))
                    .foregroundColor(.white)
                Spacer(minLength: 0)
                // Balances the leading spinner so the label stays centered
                // (a single spinner on the left only).
                Color.clear.frame(width: 24, height: 24)
            }
            .padding(.horizontal, 24)
            .padding(.vertical, 16)
            .frame(maxWidth: .infinity)
            .background(AppTheme.purpleCyanGradient)
            .clipShape(Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("cancel-window")
        .accessibilityLabel("Cancel \(mode == .request ? "request" : "payment"), \(cancelCountdown) seconds remaining")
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

    // MARK: - Confirm body (frames 7458-3118 request / 7458-5857 send)

    private var confirmBody: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack(spacing: 8) {
                Text(mode == .request ? "Request from" : "Send to")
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
            .background(recipientCardBackground)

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

    /// Circular back chevron pinned top-left, centered title (frames 7458-3118
    /// request / 7458-5857 send). Title varies by mode.
    private var sheetHeader: some View {
        ZStack {
            Text(mode == .request ? "Confirm request" : "Confirm details")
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

    /// Recipient card border — purple→cyan gradient ("Send to" / "Request from").
    private var recipientCardBackground: some View {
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

/// Send-mode `.sending` Cancel button. Mirrors the paylink `PaylinkProvingSheet`
/// Cancel affordance: a gradient capsule (spinner + centered label) whose
/// countdown pauses while the native passkey modal is up (`paused`) and drops to
/// a plain "Cancel" once the ~20s estimate elapses. Unlike the request-mode 5s
/// undo window this is NOT React-driven and never auto-dismisses — the sheet
/// closes on signature success (React flips `step` to "handed-off"). Tapping
/// aborts the in-flight prove via `onCancel` (→ wallet.requestLocalCancel()).
private struct SendProvingCancelButton: View {
    var paused: Bool = false
    var onCancel: () -> Void

    /// Seconds left in the fixed proving estimate. `@State` so the publisher is
    /// created once and a fresh sheet (new send) starts at 20 — re-renders from
    /// the parent (e.g. proving-stage updates) don't reset it. Shorter than the
    /// paylink/withdraw 40s because the send sheet leaves at signature success,
    /// so the countdown is only ever briefly visible (and paused under Face ID).
    @State private var remaining = 20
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
                // Balances the leading spinner so the label stays centered.
                Color.clear.frame(width: 24, height: 24)
            }
            .padding(.horizontal, 24)
            .padding(.vertical, 16)
            .frame(maxWidth: .infinity)
            .background(AppTheme.purpleCyanGradient)
            .clipShape(Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("send-cancel-during-sending")
        .accessibilityLabel("Cancel payment")
        .onReceive(timer) { _ in
            guard !paused, remaining > 0 else { return }
            remaining -= 1
        }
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

#Preview("Send - Sending (Cancel)") {
    ZStack {
        AppTheme.background.ignoresSafeArea()
        ContactConfirmationSheet(
            mode: .send,
            sheetState: .sending,
            contact: previewContactConfirmation,
            amount: 23,
            currentUserName: "Honk",
            currentUserHandle: "@honktheg00se",
            onCancel: { print("send-cancel") }
        )
    }
}

#Preview("Send - Sending (passkey up)") {
    ZStack {
        AppTheme.background.ignoresSafeArea()
        ContactConfirmationSheet(
            mode: .send,
            sheetState: .sending,
            contact: previewContactConfirmation,
            amount: 23,
            currentUserName: "Honk",
            currentUserHandle: "@honktheg00se",
            signing: true,
            onCancel: { print("send-cancel") }
        )
    }
}
